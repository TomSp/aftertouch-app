import AsyncStorage from '@react-native-async-storage/async-storage';
import {Stack, useLocalSearchParams, useRouter} from 'expo-router';
import {useEffect, useEffectEvent, useRef, useState} from 'react';
import {ActivityIndicator, Image, Keyboard, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import CoverArtPicker from '../CoverArtPicker';
import {forgetAmazonCoverTarget, rememberAmazonCoverTarget, restoreAmazonCoverTarget, subscribeToAmazonCoverShares, type AmazonCoverShare} from '../amazonCoverShare';
import {cleanCoverSearchText, findFolderCover} from '../coverArt';
import {folderCoverUri, restoreFolderCovers, shouldLookUpFolderCover, storeFolderCover, type FolderCover} from '../libraryCovers';
import {LIBRARY_STATE_KEY_PREFIX} from '../libraryState';

type LibraryItem = {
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
};

type LibraryBreadcrumb = {
    path: string;
    name: string;
    image?: string;
    scrollOffset?: number;
};

type PlaybackTarget = {
    account: string;
    location: string;
    type: string;
    name: string;
};

type FolderContents = 'tracks' | 'empty' | 'other';
type FolderClassification = {contents: FolderContents; checkedAt: number};
type CoverSearch = {path: string; album: string; artist: string; amazonShare?: AmazonCoverShare};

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

const SOURCE_STORAGE_KEY = 'aftertouch.source';
const LIBRARY_ROOT_STORAGE_KEY = 'aftertouch.library.root';
const FOLDER_CONTENTS_KEY_PREFIX = 'aftertouch.library.contents.';
const FOLDER_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FOLDER_CHECK_CONCURRENCY = 2;

function parameter(value: string | string[] | undefined) {
    return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

function cleanNavigatePath(path: string) {
    return path.replace(/^\/v1(?=\/|$)/, '');
}

function xmlAttribute(xml: string, tag: string, attribute: string) {
    const match = xml.match(new RegExp('<' + tag + '\\b[^>]*\\b' + attribute + '=\"([^\"]*)\"'));
    return match?.[1] ?? '';
}

function parseMediaServers(payload: string): LibraryItem[] {
    const servers: LibraryItem[] = [];
    const serverPattern = /<media_server\b[^>]*\/>/g;
    let match = serverPattern.exec(payload);

    while (match) {
        const serverXml = match[0];
        const id = xmlAttribute(serverXml, 'media_server', 'id');
        const name = xmlAttribute(serverXml, 'media_server', 'friendly_name') || xmlAttribute(serverXml, 'media_server', 'model_name') || xmlAttribute(serverXml, 'media_server', 'ip');
        if (id && name) {
            const manufacturer = xmlAttribute(serverXml, 'media_server', 'manufacturer');
            const model = xmlAttribute(serverXml, 'media_server', 'model_name');
            const ip = xmlAttribute(serverXml, 'media_server', 'ip');
            servers.push({
                path: '/browse?account=' + encodeURIComponent(id + '/0'),
                name,
                subtitle: [manufacturer, model, ip].filter(Boolean).join(' - '),
                image: '',
                playable: false,
                isDir: true,
                mediaServerId: id
            });
        }
        match = serverPattern.exec(payload);
    }

    return servers;
}

function parseLibraryItems(payload: string): LibraryItem[] {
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
                albumArtist: typeof entry.albumArtist === 'string' ? entry.albumArtist.trim() : undefined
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

function isPlayableTrack(item: LibraryItem) {
    return !item.isDir && item.type === 'track' && item.playable;
}

function getAlbumSearch(items: LibraryItem[], folderName: string, artistFolder: string) {
    const tracks = items.filter(isPlayableTrack);
    const {album, albumArtist} = tracks[0] ?? {};
    const folderAlbum = cleanCoverSearchText(folderName);
    const folderArtist = cleanCoverSearchText(artistFolder);
    if (album && tracks.every((track) => track.album?.toLowerCase() === album.toLowerCase())) {
        const sameArtist = albumArtist && tracks.every((track) => track.albumArtist?.toLowerCase() === albumArtist.toLowerCase());
        return {
            album: cleanCoverSearchText(album) || folderAlbum,
            artist: folderArtist || (sameArtist ? cleanCoverSearchText(albumArtist) : '')
        };
    }
    return {album: folderAlbum, artist: folderArtist};
}

function getFolderContents(items: LibraryItem[]): FolderContents {
    if (items.some(isPlayableTrack)) return 'tracks';
    return items.length === 0 ? 'empty' : 'other';
}

function isFolderContents(value: unknown): value is FolderContents {
    return value === 'tracks' || value === 'empty' || value === 'other';
}

async function restoreFolderContents(libraryUrl: string): Promise<Record<string, FolderClassification | undefined>> {
    try {
        const stored = await AsyncStorage.getItem(FOLDER_CONTENTS_KEY_PREFIX + libraryUrl);
        const cached: unknown = stored ? JSON.parse(stored) : null;
        if (cached && typeof cached === 'object' && !Array.isArray(cached)) {
            const classifications: Record<string, FolderClassification> = {};
            for (const [path, entry] of Object.entries(cached as Record<string, unknown>)) {
                if (isFolderContents(entry)) {
                    classifications[libraryUrl + path] = {contents: entry, checkedAt: 0};
                } else if (entry && typeof entry === 'object' && 'contents' in entry && isFolderContents(entry.contents)
                    && 'checkedAt' in entry && typeof entry.checkedAt === 'number') {
                    classifications[libraryUrl + path] = {contents: entry.contents, checkedAt: entry.checkedAt};
                }
            }
            return classifications;
        }
    } catch {
        // Browsing can continue without cached classifications.
    }
    return {};
}

function getPlaybackTarget(path: string, name: string): PlaybackTarget | undefined {
    if (!path.startsWith('/browse?')) return;

    const params = new URLSearchParams(path.slice('/browse?'.length));
    const account = params.get('account');
    const location = params.get('location');
    const type = params.get('type');
    if (account && location && type) return {account, location, type, name};
}

async function requestText(uri: string, options?: RequestInit) {
    const response = await fetch(uri, options);
    if (!response.ok) {
        throw new Error('Request failed with status ' + response.status);
    }
    return response.text();
}

export default function LibraryScreen() {
    const insets = useSafeAreaInsets();
    const router = useRouter();
    const {ip_address, name, select_root, shared_cover} = useLocalSearchParams<{
        ip_address?: string | string[];
        name?: string | string[];
        select_root?: string | string[];
        shared_cover?: string | string[];
    }>();
    const ipAddress = parameter(ip_address);
    const sharedCoverId = parameter(shared_cover);
    const selectingRoot = parameter(select_root) === 'true';
    const deviceName = parameter(name) || ipAddress || 'Device';
    const [sourceBaseUri, setSourceBaseUri] = useState('');
    const deviceBaseUri = 'http://' + ipAddress + ':8090';
    const libraryApiPath = '/api/control/devices/' + ipAddress + '/library';
    const libraryUrl = sourceBaseUri + libraryApiPath;
    const [listing, setListing] = useState<{url: string; items: LibraryItem[]; initialScrollOffset?: number}>({url: '', items: []});
    const scrollOffset = useRef(0);
    const {items} = listing;
    const [query, setQuery] = useState('');
    const [submittedQuery, setSubmittedQuery] = useState('');
    const matchingItems = submittedQuery
        ? items.filter((item) => item.name.toLowerCase().includes(submittedQuery) || item.subtitle.toLowerCase().includes(submittedQuery))
        : items;
    const [folderContents, setFolderContents] = useState<Record<string, FolderClassification | undefined>>({});
    const [folderCovers, setFolderCovers] = useState<Record<string, FolderCover>>({});
    const [coverSearch, setCoverSearch] = useState<CoverSearch | null>(null);
    const [coverPreview, setCoverPreview] = useState<{uri: string; name: string} | null>(null);
    const [breadcrumbs, setBreadcrumbs] = useState<LibraryBreadcrumb[]>([]);
    const [browsePath, setBrowsePath] = useState('');
    const [configuredRoot, setConfiguredRoot] = useState<{path: string; name: string; image?: string}>({path: '', name: 'Library'});
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const parentFolder = breadcrumbs.at(-1);
    const providedFolderImage = (parentFolder ?? configuredRoot).image;
    const folderImage = providedFolderImage || folderCoverUri(folderCovers[browsePath]);
    const currentFolderName = parentFolder?.name ?? configuredRoot.name;
    const folderPlayback = !selectingRoot && folderContents[libraryUrl + browsePath]?.contents === 'tracks'
        ? getPlaybackTarget(browsePath, currentFolderName)
        : undefined;
    const previousFolder = breadcrumbs.at(-2);
    const previousPath = parentFolder?.path;
    const currentArtistFolder = previousFolder?.path ? previousFolder.name
        : previousPath && previousPath === configuredRoot.path ? configuredRoot.name : '';

    const receiveAmazonCoverShare = useEffectEvent((share: AmazonCoverShare) => {
        if (share.target.deviceId !== ipAddress || coverSearch?.path !== share.target.path) return false;
        setCoverSearch({...coverSearch, amazonShare: share});
        return true;
    });

    useEffect(() => {
        if (Platform.OS !== 'android' || selectingRoot) return;
        let mounted = true;
        if (sharedCoverId) {
            void restoreAmazonCoverTarget().then((target) => {
                if (!mounted || !target?.pendingLink || target.deviceId !== ipAddress) return;
                const {path, album, artist, pendingLink} = target;
                setCoverSearch({path, album, artist, amazonShare: {target, link: pendingLink}});
            }).catch(() => undefined);
        }
        const unsubscribe = subscribeToAmazonCoverShares((incoming) => receiveAmazonCoverShare(incoming));
        return () => {
            mounted = false;
            unsubscribe();
        };
    }, [ipAddress, selectingRoot, sharedCoverId]);

    useEffect(() => {
        let mounted = true;

        async function restoreLibrary() {
            try {
                const [storedSource, storedState, storedRoot] = await Promise.all([
                    AsyncStorage.getItem(SOURCE_STORAGE_KEY),
                    ipAddress ? AsyncStorage.getItem(LIBRARY_STATE_KEY_PREFIX + ipAddress) : Promise.resolve(null),
                    AsyncStorage.getItem(LIBRARY_ROOT_STORAGE_KEY)
                ]);
                if (!mounted) {
                    return;
                }

                const nextSource = storedSource?.trim().replace(/\/+$/, '') ?? '';
                setSourceBaseUri(nextSource);

                let savedState: {path?: string; breadcrumbs?: LibraryBreadcrumb[]} | null = null;
                try {
                    savedState = storedState ? JSON.parse(storedState) as {path?: string; breadcrumbs?: LibraryBreadcrumb[]} : null;
                } catch {
                    savedState = null;
                }

                if (ipAddress) {
                    let configuredRootPath = '';
                    try {
                        const root = storedRoot ? JSON.parse(storedRoot) as {path?: string; name?: string; image?: string} : null;
                        configuredRootPath = root?.path ?? '';
                        setConfiguredRoot({path: root?.name ? configuredRootPath : '', name: root?.name ?? 'Library', image: root?.image});
                    } catch {
                        configuredRootPath = storedRoot?.trim() ?? '';
                        setConfiguredRoot({path: '', name: 'Library'});
                    }
                    const path = selectingRoot ? '' : savedState?.path ?? configuredRootPath;
                    const savedBreadcrumbs = Array.isArray(savedState?.breadcrumbs) ? savedState.breadcrumbs : undefined;
                    const nextBreadcrumbs = selectingRoot ? [] : savedBreadcrumbs ?? (path === configuredRootPath ? [] : undefined);
                    const url = nextSource + libraryApiPath;
                    const [cached, covers] = await Promise.all([
                        nextSource ? restoreFolderContents(url) : {},
                        nextSource && !selectingRoot ? restoreFolderCovers() : {}
                    ]);
                    if (!mounted) return;
                    setFolderContents(cached);
                    setFolderCovers(covers);
                    setBrowsePath(path);
                    setBreadcrumbs(nextBreadcrumbs ?? []);
                    await browse(path, {name: nextBreadcrumbs?.at(-1)?.name, previousLevels: nextBreadcrumbs, source: nextSource});
                }
            } catch {
                if (mounted && ipAddress) {
                    await browse();
                }
            }
        }

        void restoreLibrary();

        return () => {
            mounted = false;
        };
    }, [ipAddress, selectingRoot]);

    function saveFolderContents(url: string, path: string, entries: LibraryItem[]) {
        const classification = {contents: getFolderContents(entries), checkedAt: Date.now()};
        setFolderContents((previous) => ({...previous, [url + path]: classification}));
        void AsyncStorage.mergeItem(FOLDER_CONTENTS_KEY_PREFIX + url, JSON.stringify({[path]: classification})).catch(() => undefined);
    }

    async function saveFolderCover(path: string, entry: FolderCover, automatic: boolean) {
        const saved = await storeFolderCover(path, entry, automatic);
        setFolderCovers((previous) => ({...previous, [path]: saved}));
    }

    const checkListedFolders = useEffectEvent((signal: AbortSignal) => {
        const now = Date.now();
        const listedArtistFolder = parentFolder?.path || getPlaybackTarget(browsePath, currentFolderName) ? currentFolderName : '';
        let coverQueue = Promise.resolve();

        function needsCover(path: string, image?: string) {
            return !image && shouldLookUpFolderCover(folderCovers[path], now);
        }

        function enqueueCover(path: string, name: string, artistFolder: string, entries: LibraryItem[]) {
            const {album, artist} = getAlbumSearch(entries, name, artistFolder);
            if (!album) return;
            coverQueue = coverQueue.then(async () => {
                if (signal.aborted) return;
                const lookup = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
                const releaseId = await findFolderCover(album, artist, lookup);
                if (!lookup.aborted) await saveFolderCover(path, releaseId ?? {checkedAt: Date.now()}, true);
            }).catch(() => {
                // A failed lookup can be retried on the next visit.
            });
        }

        if (folderPlayback && needsCover(browsePath, providedFolderImage)) {
            enqueueCover(browsePath, currentFolderName, currentArtistFolder, items);
        }

        const folders = new Map<string, {item: LibraryItem; lookupCover: boolean}>();
        for (const item of items) {
            if (!item.isDir || item.mediaServerId || item.path === browsePath) continue;
            const cached = folderContents[libraryUrl + item.path];
            const stale = !cached?.checkedAt || now - cached.checkedAt >= FOLDER_CACHE_MAX_AGE_MS;
            const lookupCover = (stale || cached.contents === 'tracks') && !!getPlaybackTarget(item.path, item.name)
                && needsCover(item.path, item.image);
            if (stale || lookupCover) folders.set(item.path, {item, lookupCover});
        }

        const pending = folders.values();
        async function checkNextFolders() {
            while (!signal.aborted) {
                const next = pending.next();
                if (next.done) return;
                const {item, lookupCover} = next.value;
                try {
                    const result = await requestText(libraryUrl + item.path, {signal});
                    if (signal.aborted) return;
                    const entries = parseLibraryItems(result);
                    saveFolderContents(libraryUrl, item.path, entries);
                    if (lookupCover && entries.some(isPlayableTrack)) {
                        enqueueCover(item.path, item.name, listedArtistFolder, entries);
                    }
                } catch {
                    // A failed probe leaves the last known classification in place.
                }
            }
        }

        for (let worker = 0; worker < Math.min(folders.size, FOLDER_CHECK_CONCURRENCY); worker += 1) {
            void checkNextFolders();
        }
    });

    useEffect(() => {
        if (listing.url !== libraryUrl || selectingRoot || loading || coverSearch || listing.items.length === 0) return;
        const controller = new AbortController();
        checkListedFolders(controller.signal);
        return () => controller.abort();
    }, [listing, libraryUrl, selectingRoot, loading, coverSearch]);

    function search() {
        const searchTerm = query.trim().toLowerCase();
        if (loading || !searchTerm) return;
        setSubmittedQuery(searchTerm);
        Keyboard.dismiss();
    }

    async function browse(path = '', {
        name = 'Library',
        previousLevels,
        source = sourceBaseUri,
        initialScrollOffset = 0
    }: {name?: string; previousLevels?: LibraryBreadcrumb[]; source?: string; initialScrollOffset?: number} = {}) {
        if (!ipAddress || (path && !source)) {
            return;
        }

        const image = items.find((item) => item.path === path)?.image || undefined;
        const nextBreadcrumbs = previousLevels ?? (path
            ? [...breadcrumbs, {path: browsePath, name, image, scrollOffset: scrollOffset.current}]
            : []);
        setLoading(true);
        setError(null);
        try {
            const url = source + libraryApiPath;
            const target = path ? url + path : deviceBaseUri + '/listMediaServers';
            const result = await requestText(target);
            const nextItems = path ? parseLibraryItems(result) : parseMediaServers(result);
            if (path) {
                saveFolderContents(url, path, nextItems);
            }
            setBreadcrumbs(nextBreadcrumbs);
            setBrowsePath(path);
            scrollOffset.current = initialScrollOffset;
            setListing({url: path ? url : '', items: nextItems, initialScrollOffset});
            setQuery('');
            setSubmittedQuery('');
            if (ipAddress) {
                void AsyncStorage.setItem(LIBRARY_STATE_KEY_PREFIX + ipAddress, JSON.stringify({path, breadcrumbs: nextBreadcrumbs}));
            }
        } catch (requestError) {
            setListing({url: '', items: []});
            setError(requestError instanceof Error ? requestError.message : 'Unable to browse library.');
        } finally {
            setLoading(false);
        }
    }

    async function selectItemAsRoot(item: LibraryItem) {
        if (!ipAddress || !item.isDir || !item.path) return;
        await AsyncStorage.setItem(LIBRARY_ROOT_STORAGE_KEY, JSON.stringify({path: item.path, name: item.name, image: item.image || undefined}));
        await AsyncStorage.removeItem(LIBRARY_STATE_KEY_PREFIX + ipAddress);
        router.back();
    }

    async function playItem(target: PlaybackTarget) {
        if (!sourceBaseUri) {
            return;
        }

        setLoading(true);
        setError(null);
        try {
            await requestText(sourceBaseUri + libraryApiPath + '/play', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify(target)
            });
            router.back();
        } catch (requestError) {
            setError(requestError instanceof Error ? requestError.message : 'Unable to play library item.');
        } finally {
            setLoading(false);
        }
    }

    function openCoverSearch(folderName: string) {
        setCoverSearch({path: browsePath, ...getAlbumSearch(items, folderName, currentArtistFolder)});
    }

    async function prepareAmazonSearch(album: string, artist: string) {
        if (Platform.OS === 'android' && coverSearch) {
            await rememberAmazonCoverTarget({deviceId: ipAddress, deviceName, path: coverSearch.path, album, artist});
        }
    }

    function closeCoverSearch() {
        if (Platform.OS === 'android') void forgetAmazonCoverTarget().catch(() => undefined);
        setCoverSearch(null);
    }

    async function saveCover(cover: string) {
        if (!coverSearch) return;
        await saveFolderCover(coverSearch.path, cover, false);
        closeCoverSearch();
    }

    function previewFolderCover() {
        if (folderImage) setCoverPreview({uri: folderImage, name: currentFolderName});
    }

    function closeCoverPreview() {
        setCoverPreview(null);
    }

    return (
        <>
            <Stack.Screen options={{
                title: deviceName + ' Library',
                headerTitle: () => (
                    <Pressable accessibilityLabel={'Back to ' + deviceName} accessibilityRole="button"
                               onPress={() => router.back()} style={styles.headerTitle}>
                        <Text numberOfLines={1} style={styles.headerTitleText}>{deviceName + ' Library'}</Text>
                    </Pressable>
                )
            }}/>
            <View style={StyleSheet.flatten([styles.safe, {paddingBottom: insets.bottom}])}>
                <View style={styles.toolbar}>
                    {parentFolder ? (
                        <Pressable
                            accessibilityRole="button"
                            disabled={loading}
                            onPress={() => void browse(parentFolder.path, {
                                previousLevels: breadcrumbs.slice(0, -1),
                                initialScrollOffset: Number.isFinite(parentFolder.scrollOffset) ? parentFolder.scrollOffset : 0
                            })}
                            style={styles.backButton}
                        >
                            <Text style={styles.backButtonText}>Back</Text>
                        </Pressable>
                    ) : null}
                    <View style={styles.searchRow}>
                        <View style={styles.searchInputSlot}>
                            <TextInput
                                accessibilityLabel="Library search"
                                autoCapitalize="none"
                                autoCorrect={false}
                                onChangeText={(text) => {
                                    setQuery(text);
                                    if (!text.trim()) setSubmittedQuery('');
                                }}
                                onSubmitEditing={search}
                                placeholder="Search this list"
                                placeholderTextColor="#9ca3af"
                                returnKeyType="search"
                                style={styles.searchInput}
                                value={query}
                            />
                        </View>
                        <Pressable accessibilityLabel="Search Library" accessibilityRole="button"
                                   disabled={loading || !query.trim()} onPress={search} style={styles.searchButton}>
                            <Text style={styles.searchButtonText}>⌕</Text>
                        </Pressable>
                    </View>
                </View>
                <ScrollView
                    key={breadcrumbs.length + ':' + browsePath}
                    testID="library-list"
                    contentContainerStyle={styles.container}
                    contentOffset={{x: 0, y: listing.initialScrollOffset ?? 0}}
                    keyboardShouldPersistTaps="handled"
                    onScroll={({nativeEvent}) => { scrollOffset.current = Math.max(0, nativeEvent.contentOffset.y); }}
                    scrollEventThrottle={16}
                >
                    {error ? <Text style={styles.error}>{error}</Text> : null}
                    {!loading && !error && matchingItems.length === 0 ? (
                        <Text style={styles.message}>{submittedQuery ? 'No matching entries.' : browsePath ? 'Empty folder' : 'No media servers found.'}</Text>
                    ) : null}
                    {folderPlayback ? (
                        <View style={styles.folderActions}>
                            {folderImage ? (
                                <Pressable accessibilityRole="button" accessibilityLabel="View folder cover art" disabled={loading}
                                           onPress={previewFolderCover} onLongPress={previewFolderCover}>
                                    <Image accessibilityLabel="Folder cover art" accessibilityIgnoresInvertColors
                                           source={{uri: folderImage}} style={styles.itemImage}/>
                                </Pressable>
                            ) : null}
                            <Pressable accessibilityLabel={'Play folder ' + folderPlayback.name} accessibilityRole="button"
                                       disabled={loading} onPress={() => void playItem(folderPlayback)} style={styles.playFolderButton}>
                                <Text style={styles.playFolderButtonText}>▶ Play folder</Text>
                            </Pressable>
                            {!providedFolderImage ? (
                                <Pressable accessibilityRole="button" disabled={loading} style={styles.playFolderButton}
                                           onPress={() => openCoverSearch(folderPlayback.name)}>
                                    <Text style={styles.playFolderButtonText}>{folderImage ? 'Change cover art' : 'Find cover art'}</Text>
                                </Pressable>
                            ) : null}
                        </View>
                    ) : null}
                    {matchingItems.map((item) => {
                        const contents = item.isDir ? folderContents[libraryUrl + item.path]?.contents : undefined;
                        const classification = contents === 'empty' ? 'Empty folder' : '';
                        const subtitle = classification || item.subtitle;
                        const image = item.image || folderCoverUri(folderCovers[item.path]);
                        const playback = !selectingRoot && (isPlayableTrack(item) || contents === 'tracks')
                            ? getPlaybackTarget(item.path, item.name)
                            : undefined;
                        const previewCover = !selectingRoot && image
                            ? () => setCoverPreview({uri: image, name: item.name})
                            : undefined;
                        const selectRoot = selectingRoot && item.isDir ? () => void selectItemAsRoot(item) : undefined;

                        return (
                            <View key={item.path} style={[styles.item, !item.isDir && styles.itemDisabled]}>
                                <Pressable
                                    accessibilityLabel={'Browse ' + item.name + (classification ? ', ' + classification : '')}
                                    accessibilityHint={selectRoot ? 'Long press to set this folder as the Library root.'
                                        : previewCover ? 'Long press to view cover art.' : undefined}
                                    accessibilityActions={previewCover ? [{name: 'viewCover', label: 'View cover art'}] : undefined}
                                    onAccessibilityAction={({nativeEvent}) => {
                                        if (!loading && nativeEvent.actionName === 'viewCover') previewCover?.();
                                    }}
                                    disabled={loading || (!item.isDir && !previewCover)}
                                    onLongPress={selectRoot ?? previewCover}
                                    onPress={item.isDir ? () => void browse(item.path, {name: item.name}) : undefined}
                                    style={styles.itemBrowse}
                                >
                                    {image ? <Image accessibilityLabel={'Cover art for ' + item.name} accessibilityIgnoresInvertColors
                                                    source={{uri: image}} style={styles.itemImage}/> : null}
                                    {item.isDir && !image ? (
                                        <View accessible={false} importantForAccessibility="no-hide-descendants" style={styles.folderIcon}>
                                            <View style={styles.folderTab}/>
                                            {contents === 'tracks' ? <Text style={styles.folderNote}>♪</Text> : null}
                                        </View>
                                    ) : null}
                                    <View style={styles.itemCopy}>
                                        <Text style={styles.itemName}>{item.name}</Text>
                                        {subtitle ? <Text style={styles.itemSubtitle}>{subtitle}</Text> : null}
                                    </View>
                                </Pressable>
                                {selectingRoot && item.isDir ? (
                                    <Pressable
                                        accessibilityLabel={'Select ' + item.name + ' as Library root'}
                                        disabled={loading}
                                        onPress={() => void selectItemAsRoot(item)}
                                        style={styles.selectRootButton}
                                    >
                                        <Text style={styles.selectRootButtonText}>Select</Text>
                                    </Pressable>
                                ) : null}
                                {playback ? (
                                    <Pressable
                                        accessibilityLabel={'Play ' + item.name}
                                        accessibilityRole="button"
                                        disabled={loading}
                                        onPress={() => void playItem(playback)}
                                        style={styles.playButton}
                                    >
                                        <Text style={styles.playButtonText}>▶</Text>
                                    </Pressable>
                                ) : null}
                            </View>
                        );
                    })}
                </ScrollView>
                {loading ? (
                    <View pointerEvents="auto" style={styles.loadingOverlay}>
                        <ActivityIndicator color="#f87171" size="large"/>
                    </View>
                ) : null}
            </View>
            {coverSearch ? (
                <CoverArtPicker key={coverSearch.path} initialAlbum={coverSearch.album} initialArtist={coverSearch.artist}
                                sharedAmazonLink={coverSearch.amazonShare} onOpenAmazon={prepareAmazonSearch}
                                onClose={closeCoverSearch} onSelect={saveCover}/>
            ) : null}
            {coverPreview ? (
                <Modal testID="cover-preview" animationType="fade" onRequestClose={closeCoverPreview}>
                    <Pressable accessible={false} accessibilityViewIsModal onPress={closeCoverPreview} style={[styles.coverPreview, {
                        paddingTop: Math.max(12, insets.top),
                        paddingBottom: Math.max(12, insets.bottom)
                    }]}>
                        <Pressable accessibilityRole="button" onPress={closeCoverPreview} style={styles.closeCoverPreview}>
                            <Text style={styles.playFolderButtonText}>Close</Text>
                        </Pressable>
                        <Image accessibilityLabel={'Large cover for ' + coverPreview.name} accessibilityIgnoresInvertColors
                               source={{uri: coverPreview.uri}} resizeMode="contain" style={styles.coverPreviewImage}/>
                    </Pressable>
                </Modal>
            ) : null}
        </>
    );
}

const styles = StyleSheet.create({
    safe: {flex: 1, backgroundColor: '#0b0b0b'},
    loadingOverlay: {
        alignItems: 'center',
        backgroundColor: 'rgba(0, 0, 0, 0.55)',
        bottom: 0,
        justifyContent: 'center',
        left: 0,
        position: 'absolute',
        right: 0,
        top: 0
    },
    container: {flexGrow: 1, padding: 24, gap: 12},
    headerTitle: {maxWidth: 220},
    headerTitleText: {color: '#f5f5f5', fontSize: 18, fontWeight: '600'},
    toolbar: {alignItems: 'center', flexDirection: 'row', gap: 12, paddingHorizontal: 24, paddingTop: 12},
    backButton: {justifyContent: 'center', minHeight: 44, paddingHorizontal: 4},
    backButtonText: {color: '#f87171', fontSize: 16, fontWeight: '600'},
    searchRow: {alignItems: 'center', flex: 1, flexDirection: 'row', gap: 8, marginLeft: 'auto', maxWidth: 360, minWidth: 0},
    searchInputSlot: {alignItems: 'flex-end', flex: 1, minWidth: 0},
    searchInput: {borderColor: '#6b7280', borderRadius: 10, borderWidth: 1, color: '#ffffff', fontSize: 16, minHeight: 48, paddingHorizontal: 14, paddingVertical: 12, width: '50%'},
    searchButton: {alignItems: 'center', backgroundColor: '#ffffff', borderRadius: 10, height: 48, justifyContent: 'center', width: 52},
    searchButtonText: {color: '#111111', fontSize: 28, lineHeight: 32},
    item: {alignItems: 'center', backgroundColor: '#1f2937', borderRadius: 12, flexDirection: 'row', gap: 14, minHeight: 72, paddingHorizontal: 12},
    itemBrowse: {alignItems: 'center', alignSelf: 'stretch', flex: 1, flexDirection: 'row', gap: 14, paddingVertical: 12},
    itemDisabled: {opacity: 0.82},
    itemImage: {backgroundColor: '#111827', borderRadius: 8, height: 48, width: 48},
    folderIcon: {alignItems: 'center', backgroundColor: '#9ca3af', borderRadius: 3, height: 18, justifyContent: 'center', width: 26},
    folderTab: {backgroundColor: '#9ca3af', borderTopLeftRadius: 2, borderTopRightRadius: 2, height: 4, left: 0, position: 'absolute', top: -3, width: 11},
    folderNote: {color: '#111827', fontSize: 15, fontWeight: '700', includeFontPadding: false},
    itemCopy: {flex: 1, gap: 4},
    itemName: {color: '#ffffff', fontSize: 17, fontWeight: '600'},
    itemSubtitle: {color: '#9ca3af', fontSize: 14},
    selectRootButton: {alignItems: 'center', backgroundColor: '#f87171', borderRadius: 10, justifyContent: 'center', minHeight: 44, paddingHorizontal: 12},
    selectRootButtonText: {color: '#111111', fontSize: 15, fontWeight: '600'},
    folderActions: {alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 12},
    coverPreview: {backgroundColor: '#0b0b0b', flex: 1, gap: 12, paddingHorizontal: 16},
    closeCoverPreview: {alignSelf: 'flex-end', backgroundColor: '#ffffff', borderRadius: 10, justifyContent: 'center', minHeight: 44, paddingHorizontal: 12},
    coverPreviewImage: {flex: 1, width: '100%'},
    playFolderButton: {alignSelf: 'flex-start', backgroundColor: '#ffffff', borderRadius: 10, justifyContent: 'center', minHeight: 44, paddingHorizontal: 12},
    playFolderButtonText: {color: '#111111', fontSize: 15, fontWeight: '600'},
    playButton: {alignItems: 'center', backgroundColor: '#ffffff', borderRadius: 999, height: 44, justifyContent: 'center', width: 44},
    playButtonText: {color: '#111111', fontSize: 20, fontWeight: '700', lineHeight: 24, marginLeft: 2, textAlign: 'center'},
    message: {color: '#d1d5db', fontSize: 16},
    error: {color: '#f87171', fontSize: 16}
});
