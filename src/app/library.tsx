import AsyncStorage from '@react-native-async-storage/async-storage';
import {Link, Stack, useLocalSearchParams, useRouter} from 'expo-router';
import {useEffect, useEffectEvent, useRef, useState} from 'react';
import {ActivityIndicator, Image, Keyboard, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import CoverArtPicker from '../library/components/CoverArtPicker';
import {FavoriteNotice, FavoriteStar, useFavoriteChanges} from '../library/components/FavoriteControls';
import {forgetAmazonCoverTarget, rememberAmazonCoverTarget, restoreAmazonCoverTarget, subscribeToAmazonCoverShares, type AmazonCoverShare} from '../library/amazonCoverShare';
import {cleanCoverSearchText, findFolderCover} from '../library/coverArt';
import {folderCoverUri, restoreFolderCovers, shouldLookUpFolderCover, storeFolderCover, type FolderCover} from '../library/libraryCovers';
import {getPlaybackTarget, isPlayableTrack, libraryEndpoint, parseLibraryItems, playLibraryItem, requestText, type LibraryItem, type PlaybackTarget} from '../library/libraryApi';
import {loadFavorites, useLibraryFavorites, type LibraryFavorite} from '../library/libraryFavorites';
import {cacheFolderContents, restoreFolderContents, type FolderClassification} from '../library/libraryFolderContents';
import {isLibraryBreadcrumbs, isLibraryBrowsePath, LIBRARY_STATE_KEY_PREFIX, type LibraryBreadcrumb} from '../library/libraryState';

type CoverSearch = {path: string; album: string; artist: string; amazonShare?: AmazonCoverShare};
type SavedLibraryLocation = {path?: string; breadcrumbs?: LibraryBreadcrumb[]};

const SOURCE_STORAGE_KEY = 'aftertouch.source';
const LIBRARY_ROOT_STORAGE_KEY = 'aftertouch.library.root';
const FOLDER_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FOLDER_CHECK_CONCURRENCY = 2;

function parameter(value: string | string[] | undefined) {
    return Array.isArray(value) ? value[0] ?? '' : value ?? '';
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

function favoriteBreadcrumbs(favorite: LibraryFavorite, savedLocation: SavedLibraryLocation | null, rootPath: string): LibraryBreadcrumb[] {
    if (favorite.breadcrumbs) return favorite.breadcrumbs;
    if (isLibraryBreadcrumbs(savedLocation?.breadcrumbs)) {
        const savedLevels = savedLocation.breadcrumbs;
        if (savedLocation.path === favorite.path) return savedLevels;
        const level = savedLevels.findIndex(({path}) => path === favorite.path);
        if (level >= 0) return savedLevels.slice(0, level);
    }

    if (favorite.path === rootPath) return [];
    const level = {path: rootPath, name: favorite.name, image: favorite.image || undefined};
    if (rootPath && isLibraryBrowsePath(rootPath)) return [level];

    const account = favorite.path.startsWith('/browse?')
        ? new URLSearchParams(favorite.path.slice('/browse?'.length)).get('account')
        : null;
    const serverPath = account ? '/browse?account=' + encodeURIComponent(account) : '';
    if (serverPath && serverPath !== favorite.path) {
        return [
            {path: '', name: 'Media server'},
            {...level, path: serverPath}
        ];
    }
    return [{...level, path: ''}];
}

export default function LibraryScreen() {
    const insets = useSafeAreaInsets();
    const router = useRouter();
    const {ip_address, name, select_root, shared_cover, favorite} = useLocalSearchParams<{
        ip_address?: string | string[];
        name?: string | string[];
        select_root?: string | string[];
        shared_cover?: string | string[];
        favorite?: string | string[];
    }>();
    const ipAddress = parameter(ip_address);
    const sharedCoverId = parameter(shared_cover);
    const selectingRoot = parameter(select_root) === 'true';
    const favoritePath = selectingRoot ? '' : parameter(favorite);
    const deviceName = parameter(name) || ipAddress || 'Device';
    const [sourceBaseUri, setSourceBaseUri] = useState('');
    const deviceBaseUri = 'http://' + ipAddress + ':8090';
    const libraryApiPath = libraryEndpoint(ipAddress);
    const libraryUrl = sourceBaseUri + libraryApiPath;
    const favorites = useLibraryFavorites(selectingRoot ? '' : sourceBaseUri);
    const favoritePaths = new Set(favorites?.entries?.map((entry) => entry.path));
    const favoriteChanges = useFavoriteChanges(selectingRoot ? '' : sourceBaseUri);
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

                let savedState: SavedLibraryLocation | null = null;
                try {
                    savedState = storedState ? JSON.parse(storedState) as SavedLibraryLocation : null;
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
                    const shortcut = favoritePath && nextSource
                        ? (await loadFavorites(nextSource)).find((entry) => entry.isDir && entry.path === favoritePath)
                        : undefined;
                    if (!mounted) return;
                    if (favoritePath && !shortcut) {
                        setError('This favorite folder is unavailable.');
                        return;
                    }
                    const sharedTarget = shortcut && sharedCoverId ? await restoreAmazonCoverTarget() : undefined;
                    if (!mounted) return;
                    const sharedFolder = sharedTarget?.deviceId === ipAddress && sharedTarget.favoriteRoot === shortcut?.path
                        ? sharedTarget
                        : undefined;
                    const path = selectingRoot ? '' : sharedFolder?.path ?? shortcut?.path ?? savedState?.path ?? configuredRootPath;
                    const savedBreadcrumbs = Array.isArray(savedState?.breadcrumbs) ? savedState.breadcrumbs : undefined;
                    let nextBreadcrumbs = selectingRoot ? [] : savedBreadcrumbs ?? (path === configuredRootPath ? [] : undefined);
                    if (shortcut) {
                        const originalLevels = favoriteBreadcrumbs(shortcut, savedState, configuredRootPath);
                        nextBreadcrumbs = sharedFolder?.breadcrumbs ?? originalLevels;
                        if (!sharedFolder?.breadcrumbs && path !== shortcut.path) {
                            nextBreadcrumbs = [...originalLevels, {path: shortcut.path, name: sharedFolder?.folderName ?? 'Library'}];
                        }
                        if (nextBreadcrumbs.length === 0 && path === shortcut.path) setConfiguredRoot(shortcut);
                    }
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
                    if (favoritePath) setError('Unable to open the favorite folder.');
                    else await browse();
                }
            }
        }

        void restoreLibrary();

        return () => {
            mounted = false;
        };
    }, [ipAddress, selectingRoot, favoritePath, favoritePath ? sharedCoverId : '']);

    function saveFolderContents(url: string, path: string, entries: LibraryItem[]) {
        const classification = cacheFolderContents(url, path, entries);
        setFolderContents((previous) => ({...previous, [url + path]: classification}));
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

    function childBreadcrumbs(name: string, image?: string) {
        return [...breadcrumbs, {path: browsePath, name, image: image || undefined, scrollOffset: scrollOffset.current}];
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

        const image = items.find((item) => item.path === path)?.image;
        const nextBreadcrumbs = previousLevels ?? (path ? childBreadcrumbs(name, image) : []);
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
            if (!favoritePath) {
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
            await playLibraryItem(libraryUrl, target);
            if (favoritePath) router.dismissTo({pathname: '/device', params: {ip_address: ipAddress, name: deviceName}});
            else router.back();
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
            await rememberAmazonCoverTarget({
                deviceId: ipAddress, deviceName, path: coverSearch.path, album, artist,
                ...(favoritePath ? {favoriteRoot: favoritePath, folderName: currentFolderName,
                    breadcrumbs: isLibraryBreadcrumbs(breadcrumbs) ? breadcrumbs : undefined} : {})
            });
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

    function favoriteButton(entry: LibraryFavorite) {
        return (
            <FavoriteStar name={entry.name} saved={favoritePaths.has(entry.path)}
                          disabled={loading || favoriteChanges.saving || !favorites?.entries}
                          onPress={() => {
                              const levels = entry.isDir ? childBreadcrumbs(entry.name, entry.image) : undefined;
                              favoriteChanges.toggle({...entry, breadcrumbs: isLibraryBreadcrumbs(levels) ? levels : undefined});
                          }}/>
        );
    }

    return (
        <>
            <Stack.Screen options={{
                title: deviceName + ' Library',
                headerTitle: () => (
                    <Pressable accessibilityLabel={'Back to ' + (favoritePath ? 'Favorites' : deviceName)} accessibilityRole="button"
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
                    {folderPlayback || (!selectingRoot && browsePath && folderImage) ? (
                        <View style={styles.folderActions}>
                            {folderImage ? (
                                <Pressable accessibilityRole="button" accessibilityLabel="View folder cover art" disabled={loading}
                                           onPress={previewFolderCover} onLongPress={previewFolderCover}>
                                    <Image accessibilityLabel="Folder cover art" accessibilityIgnoresInvertColors
                                           source={{uri: folderImage}} style={styles.itemImage}/>
                                </Pressable>
                            ) : null}
                            {folderPlayback ? (
                                <Pressable accessibilityLabel={'Play folder ' + folderPlayback.name} accessibilityRole="button"
                                           disabled={loading} onPress={() => void playItem(folderPlayback)} style={styles.playFolderButton}>
                                    <Text style={styles.playFolderButtonText}>▶ Play folder</Text>
                                </Pressable>
                            ) : null}
                            {folderPlayback && !providedFolderImage ? (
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
                                {!selectingRoot && (item.isDir || (playback && isPlayableTrack(item))) && isLibraryBrowsePath(item.path)
                                    ? favoriteButton({
                                        path: item.path,
                                        name: item.name,
                                        image: item.image,
                                        isDir: item.isDir,
                                        parentFolderName: item.isDir && browsePath ? currentFolderName : undefined,
                                        details: item.isDir ? item.subtitle
                                            : [...new Set([item.artist || item.albumArtist, item.album, currentFolderName].filter(Boolean))].join(' · ')
                                    })
                                    : null}
                            </View>
                        );
                    })}
                </ScrollView>
                <FavoriteNotice message={favoriteChanges.added ? (
                    <>
                        {'Added to '}
                        <Link href={('/favorites?ip_address=' + encodeURIComponent(ipAddress) + '&name=' + encodeURIComponent(deviceName)) as never}
                              dismissTo style={styles.favoritesLink}>Favorites</Link>
                    </>
                ) : favoriteChanges.message ?? favorites?.error} bottomInset={insets.bottom}
                                disabled={favoriteChanges.saving} onUndo={favoriteChanges.undo}/>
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
    favoritesLink: {color: '#f87171', textDecorationLine: 'underline'},
    message: {color: '#d1d5db', fontSize: 16},
    error: {color: '#f87171', fontSize: 16}
});
