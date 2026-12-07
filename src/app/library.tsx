import AsyncStorage from '@react-native-async-storage/async-storage';
import {Stack, useLocalSearchParams, useRouter} from 'expo-router';
import {useEffect, useEffectEvent, useState} from 'react';
import {ActivityIndicator, Image, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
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
};

type LibraryBreadcrumb = {
    path: string;
    name: string;
};

type PlaybackTarget = {
    account: string;
    location: string;
    type: string;
    name: string;
};

type FolderContents = 'tracks' | 'empty' | 'other';
type FolderClassification = {contents: FolderContents; checkedAt: number};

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
            if (!account || !location || !name) {
                return [];
            }

            return [{
                path: '/browse?account=' + encodeURIComponent(account) + '&location=' + encodeURIComponent(location) + '&type=' + encodeURIComponent(entry.type ?? ''),
                name,
                subtitle: entry.isDir ? '' : entry.type ?? '',
                image: '',
                playable: entry.playable === true,
                isDir: entry.isDir === true,
                type: entry.type ?? ''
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
    const {ip_address, name, select_root} = useLocalSearchParams<{ip_address?: string | string[]; name?: string | string[]; select_root?: string | string[]}>();
    const ipAddress = parameter(ip_address);
    const selectingRoot = parameter(select_root) === 'true';
    const deviceName = parameter(name) || ipAddress || 'Device';
    const [sourceBaseUri, setSourceBaseUri] = useState('');
    const deviceBaseUri = 'http://' + ipAddress + ':8090';
    const libraryApiPath = '/api/control/devices/' + ipAddress + '/library';
    const libraryUrl = sourceBaseUri + libraryApiPath;
    const [listing, setListing] = useState<{url: string; items: LibraryItem[]}>({url: '', items: []});
    const {items} = listing;
    const [query, setQuery] = useState('');
    const [submittedQuery, setSubmittedQuery] = useState('');
    const matchingItems = submittedQuery
        ? items.filter((item) => item.name.toLowerCase().includes(submittedQuery) || item.subtitle.toLowerCase().includes(submittedQuery))
        : items;
    const [folderContents, setFolderContents] = useState<Record<string, FolderClassification | undefined>>({});
    const [breadcrumbs, setBreadcrumbs] = useState<LibraryBreadcrumb[]>([]);
    const [browsePath, setBrowsePath] = useState('');
    const [configuredRootName, setConfiguredRootName] = useState('Library');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const parentFolder = breadcrumbs.at(-1);
    const folderPlayback = !selectingRoot && folderContents[libraryUrl + browsePath]?.contents === 'tracks'
        ? getPlaybackTarget(browsePath, parentFolder?.name ?? configuredRootName)
        : undefined;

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
                    let configuredRoot = '';
                    try {
                        const root = storedRoot ? JSON.parse(storedRoot) as {path?: string; name?: string} : null;
                        configuredRoot = root?.path ?? '';
                        setConfiguredRootName(root?.name ?? 'Library');
                    } catch {
                        configuredRoot = storedRoot?.trim() ?? '';
                        setConfiguredRootName('Library');
                    }
                    const path = selectingRoot ? '' : savedState?.path ?? configuredRoot;
                    const savedBreadcrumbs = Array.isArray(savedState?.breadcrumbs) ? savedState.breadcrumbs : undefined;
                    const cached = nextSource
                        ? await restoreFolderContents(nextSource + libraryApiPath)
                        : {};
                    if (!mounted) return;
                    setFolderContents(cached);
                    setBrowsePath(path);
                    setBreadcrumbs(savedBreadcrumbs ?? []);
                    await browse(path, savedBreadcrumbs?.at(-1)?.name ?? 'Library', savedBreadcrumbs, nextSource);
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

    const checkListedFolders = useEffectEvent((signal: AbortSignal) => {
        const now = Date.now();
        const paths = new Set<string>();
        for (const item of items) {
            const checkedAt = folderContents[libraryUrl + item.path]?.checkedAt ?? 0;
            if (item.isDir && !item.mediaServerId && (checkedAt === 0 || now - checkedAt >= FOLDER_CACHE_MAX_AGE_MS)) {
                paths.add(item.path);
            }
        }

        const pending = paths.values();
        async function checkNextFolders() {
            while (!signal.aborted) {
                const next = pending.next();
                if (next.done) return;
                const path = next.value;
                try {
                    const result = await requestText(libraryUrl + path, {signal});
                    if (!signal.aborted) saveFolderContents(libraryUrl, path, parseLibraryItems(result));
                } catch {
                    // A failed probe leaves the last known classification in place.
                }
            }
        }

        for (let worker = 0; worker < Math.min(paths.size, FOLDER_CHECK_CONCURRENCY); worker += 1) {
            void checkNextFolders();
        }
    });

    useEffect(() => {
        if (listing.url !== libraryUrl || selectingRoot || loading || listing.items.length === 0) return;
        const controller = new AbortController();
        checkListedFolders(controller.signal);
        return () => controller.abort();
    }, [listing, libraryUrl, selectingRoot, loading]);

    function search() {
        const searchTerm = query.trim().toLowerCase();
        if (loading || !searchTerm) return;
        setSubmittedQuery(searchTerm);
        Keyboard.dismiss();
    }

    async function browse(path = '', itemName = 'Library', breadcrumbOverride?: LibraryBreadcrumb[], sourceOverride = sourceBaseUri) {
        if (!ipAddress || (path && !sourceOverride)) {
            return;
        }

        const nextBreadcrumbs = breadcrumbOverride ?? (path ? [...breadcrumbs, {path: browsePath, name: itemName}] : []);
        setLoading(true);
        setError(null);
        try {
            const url = sourceOverride + libraryApiPath;
            const target = path ? url + path : deviceBaseUri + '/listMediaServers';
            const result = await requestText(target);
            const nextItems = path ? parseLibraryItems(result) : parseMediaServers(result);
            if (path) {
                saveFolderContents(url, path, nextItems);
            }
            setBreadcrumbs(nextBreadcrumbs);
            setBrowsePath(path);
            setListing({url: path ? url : '', items: nextItems});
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
        await AsyncStorage.setItem(LIBRARY_ROOT_STORAGE_KEY, JSON.stringify({path: item.path, name: item.name}));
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
                            onPress={() => void browse(parentFolder.path, 'Library', breadcrumbs.slice(0, -1))}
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
                <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
                    {error ? <Text style={styles.error}>{error}</Text> : null}
                    {!loading && !error && matchingItems.length === 0 ? (
                        <Text style={styles.message}>{submittedQuery ? 'No matching entries.' : browsePath ? 'Empty folder' : 'No media servers found.'}</Text>
                    ) : null}
                    {folderPlayback ? (
                        <Pressable
                            accessibilityLabel={'Play folder ' + folderPlayback.name}
                            accessibilityRole="button"
                            disabled={loading}
                            onPress={() => void playItem(folderPlayback)}
                            style={styles.playFolderButton}
                        >
                            <Text style={styles.playFolderButtonText}>▶ Play folder</Text>
                        </Pressable>
                    ) : null}
                    {matchingItems.map((item) => {
                        const contents = item.isDir ? folderContents[libraryUrl + item.path]?.contents : undefined;
                        const classification = contents === 'empty' ? 'Empty folder' : '';
                        const subtitle = classification || item.subtitle;
                        const playback = !selectingRoot && (isPlayableTrack(item) || contents === 'tracks')
                            ? getPlaybackTarget(item.path, item.name)
                            : undefined;

                        return (
                            <View key={item.path} style={[styles.item, !item.isDir && styles.itemDisabled]}>
                                <Pressable
                                    accessibilityLabel={'Browse ' + item.name + (classification ? ', ' + classification : '')}
                                    accessibilityHint={selectingRoot && item.isDir ? 'Long press to set this folder as the Library root.' : undefined}
                                    disabled={loading || !item.isDir}
                                    onLongPress={() => selectingRoot && item.isDir ? void selectItemAsRoot(item) : undefined}
                                    onPress={() => item.isDir ? void browse(item.path, item.name) : undefined}
                                    style={styles.itemBrowse}
                                >
                                    {item.image ? <Image accessibilityIgnoresInvertColors source={{uri: item.image}} style={styles.itemImage}/> : null}
                                    {item.isDir ? (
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
    playFolderButton: {alignSelf: 'flex-start', backgroundColor: '#ffffff', borderRadius: 10, justifyContent: 'center', minHeight: 44, paddingHorizontal: 12},
    playFolderButtonText: {color: '#111111', fontSize: 15, fontWeight: '600'},
    playButton: {alignItems: 'center', backgroundColor: '#ffffff', borderRadius: 999, height: 44, justifyContent: 'center', width: 44},
    playButtonText: {color: '#111111', fontSize: 20, fontWeight: '700', lineHeight: 24, marginLeft: 2, textAlign: 'center'},
    message: {color: '#d1d5db', fontSize: 16},
    error: {color: '#f87171', fontSize: 16}
});
