import Constants from 'expo-constants';
import {fetch as fetchWithoutRedirect} from 'expo/fetch';

export type CoverRelease = {id: string; title: string; image: string};

type MusicBrainzRelease = {
    id?: string;
    title?: string;
    'cover-art-archive'?: {front?: boolean};
};
type MusicBrainzSearchResponse = {releases?: MusicBrainzRelease[]};

const MUSICBRAINZ_RELEASE_SEARCH = 'https://musicbrainz.org/ws/2/release/';
const USER_AGENT = 'Aftertouch/' + (Constants.expoConfig?.version ?? 'dev') + ' (https://github.com/TomSp/aftertouch-app)';
const MAX_LOG_BODY_LENGTH = 8000;
let searchCooldown: Promise<void> | undefined;
let nextSearchId = 0;

export function cleanCoverSearchText(value: string) {
    return value.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

export function coverArtUrl(releaseId: unknown) {
    if (typeof releaseId === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(releaseId)) {
        return 'https://coverartarchive.org/release/' + releaseId + '/front-250';
    }
    return '';
}

export async function searchCoverReleases(album: string, artist: string, signal: AbortSignal): Promise<CoverRelease[]> {
    const albumTitle = cleanCoverSearchText(album);
    const albumArtist = cleanCoverSearchText(artist);
    const release = /\d$/.test(albumArtist) && /^\d/.test(albumTitle)
        ? 'release:("' + albumTitle + '" OR "' + albumArtist + albumTitle + '")'
        : 'release:"' + albumTitle + '"';
    const terms = [release, 'format:CD'];
    if (albumArtist) terms.unshift('artist:"' + albumArtist + '"');
    return searchMusicBrainz(terms.join(' AND '), signal);
}

function parseHttpsUrl(value: string, base?: URL) {
    try {
        const url = new URL(value, base);
        if (url.protocol === 'https:' && !url.username && !url.password && !url.port) return url;
    } catch {
        // A shared message can contain non-URL text.
    }
}

function amazonProductId(url: URL) {
    if (!['amazon.de', 'www.amazon.de', 'm.amazon.de'].includes(url.hostname.toLowerCase())) return;
    return /\/(?:dp|gp\/product|gp\/aw\/d)\/([a-z0-9]{10})(?:\/|$)/i.exec(url.pathname)?.[1]?.toUpperCase();
}

const AMAZON_COVER_PREFIX = 'amazon:';

function amazonImageUrl(value: string) {
    const url = parseHttpsUrl(value.trim());
    if (url && ['m.media-amazon.com', 'images-eu.ssl-images-amazon.com', 'images-na.ssl-images-amazon.com'].includes(url.hostname)
        && /^\/images\/I\/[a-z0-9._%+!-]+\.(?:jpe?g|png|webp)$/i.test(url.pathname)) {
        return url.origin + url.pathname;
    }
    return '';
}

export function amazonCoverUrl(entry: unknown) {
    return typeof entry === 'string' && entry.startsWith(AMAZON_COVER_PREFIX)
        ? amazonImageUrl(entry.slice(AMAZON_COVER_PREFIX.length))
        : '';
}

export function extractAmazonProductLink(sharedLink: string) {
    for (const candidate of sharedLink.match(/https:\/\/[^\s<>"]+/gi) ?? []) {
        const url = parseHttpsUrl(candidate.replace(/[).,]+$/, ''));
        if (!url) continue;

        if (amazonProductId(url)) return url;

        const host = url.hostname.toLowerCase();
        const shortPath = host === 'amzn.eu' ? /^\/d\/[a-z0-9_-]+\/?$/i : /^\/[a-z0-9_-]+\/?$/i;
        if ((host === 'amzn.eu' || host === 'amzn.to') && shortPath.test(url.pathname)) {
            return new URL('https://' + host + url.pathname);
        }
    }
}

async function amazonProductFromLink(sharedLink: string, signal: AbortSignal) {
    const url = extractAmazonProductLink(sharedLink);
    if (!url) throw new Error('Paste a product link from Amazon.de.');

    const id = amazonProductId(url);
    if (id) return id;

    try {
        const response = await fetchWithoutRedirect(url.href, {
            method: 'GET', redirect: 'manual', credentials: 'omit', signal
        });
        const location = response.headers.get('location');
        const product = response.status >= 300 && response.status < 400 && location ? parseHttpsUrl(location) : undefined;
        const shortId = product && amazonProductId(product);
        if (shortId) return shortId;
    } catch (error) {
        if (signal.aborted) throw error;
    }
    throw new Error('Unable to open the short link. Paste the full Amazon.de product link.');
}

function amazonProductImage(html: string) {
    let sharingImage = '';
    for (const [tag, name] of html.matchAll(/<(img|meta)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
        const attributes = new Map(Array.from(tag.matchAll(/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g),
            ([, key, doubleQuoted, singleQuoted, unquoted]) => [key.toLowerCase(), doubleQuoted ?? singleQuoted ?? unquoted]));
        if (name.toLowerCase() === 'img' && ['landingImage', 'imgBlkFront'].includes(attributes.get('id') ?? '')) {
            const image = amazonImageUrl(attributes.get('data-old-hires') ?? '') || amazonImageUrl(attributes.get('src') ?? '');
            if (image) return image;
        }
        if (name.toLowerCase() === 'meta' && ['og:image', 'og:image:secure_url'].includes(attributes.get('property') ?? '')) {
            sharingImage ||= amazonImageUrl(attributes.get('content') ?? '');
        }
    }
    return sharingImage;
}

export async function searchAmazonCover(sharedLink: string, album: string, signal: AbortSignal): Promise<CoverRelease[]> {
    const id = await amazonProductFromLink(sharedLink, signal);
    let url = new URL('https://www.amazon.de/dp/' + id);
    let redirects = 0;
    let retried = false;
    while (!signal.aborted) {
        const response = await fetchWithoutRedirect(url.href, {
            method: 'GET', redirect: 'manual', credentials: 'omit', signal
        });
        console.info('[Aftertouch] Amazon product cover lookup HTTP ' + response.status);
        if ([301, 302, 303, 307, 308].includes(response.status)) {
            const location = response.headers.get('location');
            const next = location && parseHttpsUrl(location, url);
            if (!next || amazonProductId(next) !== id || next.href === url.href || redirects >= 3) {
                throw new Error('Unable to follow the Amazon.de product page redirect.');
            }
            url = next;
            redirects++;
            continue;
        }

        const image = response.ok ? amazonProductImage(await response.text()) : '';
        if (image) return [{id: AMAZON_COVER_PREFIX + image, title: album.trim() || 'Amazon cover', image}];

        const retryable = response.ok || [502, 503, 504].includes(response.status);
        if (retried || !retryable || response.headers.has('retry-after')) {
            throw new Error(response.ok
                ? 'No cover image found on this Amazon.de product page.'
                : 'Unable to open the Amazon.de product page (HTTP ' + response.status + ').');
        }
        retried = true;
        await new Promise<void>((resolve) => setTimeout(resolve, 300));
    }
    return [];
}

async function searchMusicBrainz(query: string, signal: AbortSignal): Promise<CoverRelease[]> {
    while (searchCooldown && !signal.aborted) {
        await searchCooldown;
    }
    if (signal.aborted) return [];
    searchCooldown = new Promise((resolve) => {
        setTimeout(() => {
            searchCooldown = undefined;
            resolve();
        }, 1000);
    });

    const params = new URLSearchParams({query, fmt: 'json', limit: '12'});
    const logPrefix = '[Aftertouch] MusicBrainz #' + ++nextSearchId;
    const startedAt = Date.now();
    console.info(logPrefix + ' GET ' + MUSICBRAINZ_RELEASE_SEARCH);
    let response: Response;
    try {
        response = await fetch(MUSICBRAINZ_RELEASE_SEARCH + '?' + params, {
            headers: {'User-Agent': USER_AGENT},
            signal
        });
    } catch (error) {
        console.info(logPrefix + (signal.aborted ? ' cancelled' : ' failed before receiving an HTTP response'));
        throw error;
    }

    console.info(logPrefix + ' HTTP ' + response.status + ' (' + (Date.now() - startedAt) + ' ms)', {
        contentType: response.headers.get('content-type'),
        retryAfter: response.headers.get('retry-after')
    });
    const body = response.ok || __DEV__ ? await response.text().catch(() => '') : '';
    if (__DEV__ && body) {
        const preview = response.status === 200
            ? Array.from(body).slice(0, 80).join('')
            : body.slice(0, MAX_LOG_BODY_LENGTH);
        console.info(logPrefix + ' response body', preview);
    }
    if (!response.ok) {
        throw new Error('MusicBrainz search failed (HTTP ' + response.status + '). Try again in a moment.');
    }

    let result: MusicBrainzSearchResponse | null = null;
    try {
        result = JSON.parse(body) as MusicBrainzSearchResponse | null;
    } catch {
        // The response preview above captures invalid JSON for diagnosis.
    }
    if (!Array.isArray(result?.releases)) {
        throw new Error('Unable to read the MusicBrainz search results (HTTP ' + response.status + ').');
    }
    return result.releases.flatMap((release) => {
        if (typeof release?.id !== 'string' || typeof release.title !== 'string' || release['cover-art-archive']?.front === false) return [];
        const image = coverArtUrl(release.id);
        return image ? [{id: release.id, title: release.title, image}] : [];
    });
}

export async function findFolderCover(album: string, artist: string, signal: AbortSignal): Promise<string | null> {
    const releases = await searchCoverReleases(album, artist, signal);
    for (const release of releases) {
        if (signal.aborted) break;
        const response = await fetch(release.image, {method: 'HEAD', signal});
        console.info('[Aftertouch] Cover Art Archive HEAD ' + release.image + ' returned HTTP ' + response.status);
        if (response.status === 404 || response.status === 410) continue;
        if (response.ok && response.headers.get('content-type')?.startsWith('image/')) return release.id;
        throw new Error('Unable to verify the front cover.');
    }
    return null;
}
