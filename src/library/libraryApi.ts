import {resetRepeat} from '../device/deviceKeys';

export type LibraryItem = {
    path: string;
    name: string;
    subtitle: string;
    image: string;
    playable: boolean;
    isDir: boolean;
    type?: string;
    mediaServerId?: string;
    album?: string;
    albumArtist?: string;
    artist?: string;
};

export type PlaybackTarget = {
    account: string;
    location: string;
    type: string;
    name: string;
};

type LibraryResponse = {
    success?: boolean;
    data?: {
        bmx_sections?: Array<{
            items?: LibraryResponseItem[];
        }>;
        entries?: LibraryEntry[];
    };
    items?: LibraryResponseItem[];
};

type LibraryEntry = {
    name?: string;
    type?: string;
    location?: string;
    sourceAccount?: string;
    playable?: boolean;
    isDir?: boolean;
    album?: string;
    albumArtist?: string;
    artist?: string;
    imageUrl?: string;
    image?: string;
};

type LibraryResponseItem = {
    name?: string;
    title?: string;
    subtitle?: string;
    description?: string;
    imageUrl?: string;
    image?: string;
    path?: string;
    _links?: {
        bmx_navigate?: { href?: string };
        navigate?: { href?: string };
    };
};

function cleanNavigatePath(path: string) {
    return path.replace(/^\/v1(?=\/|$)/, '');
}

export function parseLibraryItems(payload: string): LibraryItem[] {
    const response = JSON.parse(payload) as LibraryResponse | null;
    if (!response || response.success === false || !(
        Array.isArray(response.data?.entries) || Array.isArray(response.data?.bmx_sections) || Array.isArray(response.items)
    )) {
        throw new Error('Unable to read library contents.');
    }

    const entries = response.data?.entries ?? [];
    if (entries.length > 0) {
        return entries.flatMap((entry) => {
            const account = entry.sourceAccount ?? '';
            const location = entry.location ?? '';
            const name = entry.name?.trim() ?? '';
            const image = entry.imageUrl ?? entry.image;
            if (!account || !location || !name) {
                return [];
            }

            return [{
                path: '/browse?account=' + encodeURIComponent(account) + '&location=' + encodeURIComponent(location) + '&type=' + encodeURIComponent(entry.type ?? ''),
                name,
                subtitle: entry.isDir ? '' : entry.type ?? '',
                image: typeof image === 'string' ? image : '',
                playable: entry.playable === true,
                isDir: entry.isDir === true,
                type: entry.type ?? '',
                album: typeof entry.album === 'string' ? entry.album.trim() : undefined,
                albumArtist: typeof entry.albumArtist === 'string' ? entry.albumArtist.trim() : undefined,
                artist: typeof entry.artist === 'string' ? entry.artist.trim() : undefined
            }];
        });
    }

    const sections = response.data?.bmx_sections ?? [];
    const items = sections.length > 0
        ? sections.flatMap((section) => section.items ?? [])
        : response.items ?? [];

    return items.flatMap((item) => {
        const path = cleanNavigatePath(item._links?.bmx_navigate?.href ?? item._links?.navigate?.href ?? item.path ?? '');
        const name = (item.name ?? item.title ?? '').trim();
        if (!path || !name) {
            return [];
        }

        return [{
            path,
            name,
            subtitle: (item.subtitle ?? item.description ?? '').trim(),
            image: item.imageUrl ?? item.image ?? '',
            playable: false,
            isDir: true
        }];
    });
}

export function isPlayableTrack(item: LibraryItem) {
    return !item.isDir && item.type === 'track' && item.playable;
}

export function getPlaybackTarget(path: string, name: string): PlaybackTarget | undefined {
    if (!path.startsWith('/browse?')) return;

    const params = new URLSearchParams(path.slice('/browse?'.length));
    const account = params.get('account');
    const location = params.get('location');
    const type = params.get('type');
    if (account && location && type) return {account, location, type, name};
}

export async function requestText(uri: string, options?: RequestInit) {
    const response = await fetch(uri, options);
    if (!response.ok) {
        throw new LibraryRequestError(response.status);
    }
    return response.text();
}

export class LibraryRequestError extends Error {
    constructor(readonly status: number) {
        super('Request failed with status ' + status);
    }
}

export function isMissingLibraryItem(error: unknown) {
    return error instanceof LibraryRequestError && (error.status === 404 || error.status === 410);
}

export function libraryEndpoint(deviceIp: string) {
    return '/api/control/devices/' + encodeURIComponent(deviceIp) + '/library';
}

type PlaybackListener = (ip: string, target: PlaybackTarget) => void;
const playbackListeners = new Set<PlaybackListener>();

export function subscribeToLibraryPlayback(deviceIp: string, onPlay: (target: PlaybackTarget) => void) {
    const listener: PlaybackListener = (ip, target) => {
        if (ip === deviceIp) onPlay(target);
    };
    playbackListeners.add(listener);
    return () => { playbackListeners.delete(listener); };
}

export async function playLibraryItem(source: string, ip: string, target: PlaybackTarget) {
    const libraryUrl = source + libraryEndpoint(ip);
    await resetRepeat(ip);
    await requestText(libraryUrl + '/play', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(target)
    });
    playbackListeners.forEach((listener) => listener(ip, target));
}
