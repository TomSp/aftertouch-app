import Constants from 'expo-constants';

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

    const albumTitle = cleanCoverSearchText(album);
    const albumArtist = cleanCoverSearchText(artist);
    const release = /\d$/.test(albumArtist) && /^\d/.test(albumTitle)
        ? 'release:("' + albumTitle + '" OR "' + albumArtist + albumTitle + '")'
        : 'release:"' + albumTitle + '"';
    const terms = [release, 'format:CD'];
    if (albumArtist) terms.unshift('artist:"' + albumArtist + '"');
    const params = new URLSearchParams({query: terms.join(' AND '), fmt: 'json', limit: '12'});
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
