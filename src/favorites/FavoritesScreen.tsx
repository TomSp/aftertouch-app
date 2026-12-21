import AsyncStorage from '@react-native-async-storage/async-storage';
import {Stack, useFocusEffect, useLocalSearchParams, useRouter} from 'expo-router';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ActivityIndicator, Image, PanResponder, Pressable, ScrollView, StyleSheet, Text, View, type LayoutRectangle} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {FavoriteNotice, FavoriteStar, useFavoriteChanges} from '../library/components/FavoriteControls';
import {getPlaybackTarget, isMissingLibraryItem, libraryEndpoint, parseLibraryItems, playLibraryItem, requestText} from '../library/libraryApi';
import {folderCoverUri, restoreFolderCovers, type FolderCover} from '../library/libraryCovers';
import {updateFavorites, useLibraryFavorites, type LibraryFavorite} from '../library/libraryFavorites';
import {cacheFolderContents, restoreFolderContents} from '../library/libraryFolderContents';

type Availability = 'playable' | 'browsable' | 'unavailable';
type Drag = {path: string; distance: number};

function ReorderHandle({entry, disabled, onDrag, onDrop, moveUp, moveDown}: {
    entry: LibraryFavorite;
    disabled: boolean;
    onDrag: (drag: Drag | undefined) => void;
    onDrop: (path: string, distance: number) => void;
    moveUp?: () => void;
    moveDown?: () => void;
}) {
    const {path, name} = entry;
    const responder = useMemo(() => PanResponder.create({
        onStartShouldSetPanResponder: () => !disabled,
        onPanResponderGrant: () => onDrag({path, distance: 0}),
        onPanResponderMove: (_event, {dy}) => onDrag({path, distance: dy}),
        onPanResponderRelease: (_event, {dy}) => {
            onDrag(undefined);
            onDrop(path, dy);
        },
        onPanResponderTerminate: () => onDrag(undefined)
    }), [disabled, path, onDrag, onDrop]);

    return (
        <View {...responder.panHandlers} accessible accessibilityRole="adjustable" accessibilityLabel={'Reorder ' + name}
              accessibilityHint="Drag to change position." accessibilityState={{disabled}}
              accessibilityActions={[
                  ...(moveUp ? [{name: 'decrement', label: 'Move up'}] : []),
                  ...(moveDown ? [{name: 'increment', label: 'Move down'}] : [])
              ]}
              onAccessibilityAction={({nativeEvent}) => {
                  if (disabled) return;
                  if (nativeEvent.actionName === 'decrement') moveUp?.();
                  if (nativeEvent.actionName === 'increment') moveDown?.();
              }} style={styles.iconButton}>
            <Text style={styles.dragIcon}>⋮</Text>
        </View>
    );
}

export default function FavoritesScreen() {
    const {bottom} = useSafeAreaInsets();
    const router = useRouter();
    const {ip_address, name} = useLocalSearchParams<{ip_address?: string; name?: string}>();
    const [source, setSource] = useState<string>();
    const favorites = useLibraryFavorites(source ?? '');
    const favoriteChanges = useFavoriteChanges(source ?? '');
    const entries = favorites?.entries;
    const libraryUrl = ip_address && source ? source + libraryEndpoint(ip_address) : '';
    const [covers, setCovers] = useState<Record<string, FolderCover>>({});
    const [availability, setAvailability] = useState<Partial<Record<string, Availability>>>({});
    const [playing, setPlaying] = useState<string>();
    const [error, setError] = useState<string>();
    const [drag, setDrag] = useState<Drag>();
    const rowLayouts = useRef(new Map<string, LayoutRectangle>());

    useEffect(() => {
        setAvailability({});
    }, [libraryUrl]);

    useFocusEffect(useCallback(() => {
        let active = true;
        void AsyncStorage.getItem('aftertouch.source').then((value) => {
            if (active) setSource(value?.trim().replace(/\/+$/, '') ?? '');
        }).catch(() => {
            if (active) {
                setSource('');
                setError('Unable to load the Aftertouch source.');
            }
        });
        void restoreFolderCovers().then((savedCovers) => {
            if (active) setCovers(savedCovers);
        });
        return () => { active = false; };
    }, []));

    useFocusEffect(useCallback(() => {
        if (!libraryUrl || !entries?.length) return;
        const savedFolders = entries.filter((entry) => entry.isDir);
        if (!savedFolders.length) return;
        const controller = new AbortController();
        const folders = savedFolders.values();

        async function checkFolders() {
            for (const {path} of folders) {
                if (controller.signal.aborted) return;
                try {
                    const result = await requestText(libraryUrl + path, {signal: controller.signal});
                    if (controller.signal.aborted) return;
                    const {contents} = cacheFolderContents(libraryUrl, path, parseLibraryItems(result));
                    setAvailability((previous) => ({...previous, [path]: contents === 'tracks' ? 'playable' : 'browsable'}));
                } catch (requestError) {
                    if (!controller.signal.aborted && isMissingLibraryItem(requestError)) {
                        setAvailability((previous) => ({...previous, [path]: 'unavailable'}));
                    }
                }
            }
        }

        void restoreFolderContents(libraryUrl).then((cached) => {
            if (controller.signal.aborted) return;
            setAvailability((previous) => {
                const next = {...previous};
                for (const {path} of savedFolders) {
                    const classification = cached[libraryUrl + path];
                    if (!classification || next[path] === 'unavailable') continue;
                    next[path] = classification.contents === 'tracks' ? 'playable' : 'browsable';
                }
                return next;
            });
            void checkFolders();
            void checkFolders();
        });
        return () => controller.abort();
    }, [entries, libraryUrl]));

    const move = useCallback((path: string, targetPath: string) => {
        if (!source || path === targetPath) return;
        setError(undefined);
        void updateFavorites(source, (current) => {
            const from = current.findIndex((entry) => entry.path === path);
            const to = current.findIndex((entry) => entry.path === targetPath);
            if (from >= 0 && to >= 0) {
                const [entry] = current.splice(from, 1);
                current.splice(to, 0, entry);
            }
        }).catch(() => setError('Unable to reorder favorites.'));
    }, [source]);

    const drop = useCallback((path: string, distance: number) => {
        const layout = rowLayouts.current.get(path);
        if (!layout || !entries || Math.abs(distance) < 8) return;
        const center = layout.y + layout.height / 2 + distance;
        let target = path;
        let nearest = Infinity;
        for (const entry of entries) {
            const row = rowLayouts.current.get(entry.path);
            if (!row) continue;
            const delta = Math.abs(center - row.y - row.height / 2);
            if (delta < nearest) {
                target = entry.path;
                nearest = delta;
            }
        }
        move(path, target);
    }, [entries, move]);

    function rememberMissingTrack(entry: LibraryFavorite, missing: boolean) {
        if (!source || !ip_address || entry.isDir) return;
        const previouslyMissing = entry.unavailableOn?.includes(ip_address) ?? false;
        if (previouslyMissing === missing) return;
        void updateFavorites(source, (current) => {
            const track = current.find(({path}) => path === entry.path);
            if (!track) return;
            const devices = new Set(track.unavailableOn);
            if (missing) devices.add(ip_address);
            else devices.delete(ip_address);
            if (devices.size > 0) track.unavailableOn = [...devices];
            else delete track.unavailableOn;
        }).catch(() => undefined);
    }

    async function play(entry: LibraryFavorite) {
        const target = getPlaybackTarget(entry.path, entry.name);
        if (!target || !source || !ip_address || playing) return;

        setError(undefined);
        setPlaying(entry.path);
        try {
            await playLibraryItem(source, ip_address, target);
            rememberMissingTrack(entry, false);
            router.back();
        } catch (requestError) {
            if (isMissingLibraryItem(requestError)) {
                setAvailability((previous) => ({...previous, [entry.path]: 'unavailable'}));
                rememberMissingTrack(entry, true);
            } else {
                setError('Unable to play ' + entry.name + '. Please try again.');
            }
        } finally {
            setPlaying(undefined);
        }
    }

    const busy = source === undefined || (!!source && !favorites);
    const deviceName = name || ip_address || 'Device';

    return (
        <View style={[styles.screen, {paddingBottom: bottom}]}>
            <Stack.Screen options={{title: 'Favorites'}}/>
            <Pressable accessibilityRole="button" accessibilityLabel={ip_address ? 'Back to ' + deviceName : 'Back to Home'}
                       onPress={() => router.dismissTo(ip_address ? {pathname: '/device', params: {ip_address, name: deviceName}} : '/')}
                       style={styles.backButton}>
                <Text style={styles.backButtonText}>Back</Text>
            </Pressable>
            <ScrollView contentContainerStyle={styles.list} scrollEnabled={!drag}>
                {busy ? <ActivityIndicator accessibilityLabel="Loading favorites" color="#f87171"/> : null}
                {error || favorites?.error
                    ? <Text style={styles.error} accessibilityLiveRegion="polite">{error || favorites?.error}</Text>
                    : null}
                {!busy && !source && !error ? <Text style={styles.message}>Set an Aftertouch source in Settings.</Text> : null}
                {entries?.length === 0 ? <Text style={styles.message}>No favorites yet. Tap a star in the Library to save a folder or song.</Text> : null}
                {entries?.map((entry, index) => {
                    const status = availability[entry.path]
                        ?? (ip_address && entry.unavailableOn?.includes(ip_address) ? 'unavailable' : undefined);
                    const image = entry.image || folderCoverUri(covers[entry.path]);
                    const canPlay = (!entry.isDir || status === 'playable') && !!getPlaybackTarget(entry.path, entry.name);
                    const details = canPlay && entry.parentFolderName && entry.parentFolderName !== entry.details
                        ? [entry.details, entry.parentFolderName].filter(Boolean).join(' · ')
                        : entry.details;
                    const moving = drag?.path === entry.path;
                    const above = entries[index - 1];
                    const below = entries[index + 1];
                    const canReorder = !!(above || below);

                    return (
                        <View key={entry.path} onLayout={({nativeEvent}) => { rowLayouts.current.set(entry.path, nativeEvent.layout); }}
                              style={[styles.row, canReorder && styles.rowWithReorder,
                                  moving && {transform: [{translateY: drag.distance}], zIndex: 1}]}>
                            <Pressable accessible={entry.isDir} style={styles.entry}
                                       disabled={!!drag || !!playing || !entry.isDir || !libraryUrl}
                                       accessibilityRole={entry.isDir ? 'button' : undefined}
                                       accessibilityLabel={entry.isDir ? 'Browse ' + entry.name : undefined}
                                       onPress={entry.isDir ? () => router.push({
                                           pathname: '/library',
                                           // Expo Router decodes search params again when reading them.
                                           params: {ip_address: ip_address ?? '', name: deviceName, favorite: encodeURIComponent(entry.path)}
                                       }) : undefined}>
                                {image ? <Image accessibilityIgnoresInvertColors source={{uri: image}} style={styles.cover}/> : null}
                                <View style={styles.copy}>
                                    <Text style={styles.name}>{entry.name}</Text>
                                    <Text style={styles.message}>{details || (entry.isDir ? 'Folder' : 'Song')}</Text>
                                    {status === 'unavailable' ? (
                                        <Text accessibilityLiveRegion="polite" style={styles.error}>Unavailable</Text>
                                    ) : null}
                                </View>
                            </Pressable>
                            {canPlay ? (
                                <Pressable accessibilityRole="button" accessibilityLabel={'Play ' + entry.name}
                                           disabled={!!drag || !!playing || !libraryUrl} onPress={() => void play(entry)} style={styles.button}>
                                    {playing === entry.path ? <ActivityIndicator color="#111111"/> : <Text style={styles.buttonText}>▶</Text>}
                                </Pressable>
                            ) : null}
                            <View style={styles.favoriteActions}>
                                <FavoriteStar name={entry.name} saved disabled={!!drag || !!playing || favoriteChanges.saving}
                                              onPress={() => favoriteChanges.toggle(entry)}/>
                                {canReorder ? (
                                    <ReorderHandle entry={entry} disabled={!!playing || favoriteChanges.saving} onDrag={setDrag} onDrop={drop}
                                                   moveUp={above ? () => move(entry.path, above.path) : undefined}
                                                   moveDown={below ? () => move(entry.path, below.path) : undefined}/>
                                ) : null}
                            </View>
                        </View>
                    );
                })}
            </ScrollView>
            <FavoriteNotice message={favoriteChanges.message} bottomInset={bottom}
                            disabled={favoriteChanges.saving || !!drag || !!playing} onUndo={favoriteChanges.undo}/>
        </View>
    );
}

const styles = StyleSheet.create({
    screen: {backgroundColor: '#0b0b0b', flex: 1},
    backButton: {alignSelf: 'flex-start', justifyContent: 'center', marginStart: 12, minHeight: 44, paddingHorizontal: 4},
    backButtonText: {color: '#f87171', fontSize: 16, fontWeight: '600'},
    list: {gap: 12, padding: 16},
    row: {alignItems: 'center', backgroundColor: '#1f2937', borderRadius: 12, flexDirection: 'row', gap: 8, minHeight: 72, paddingStart: 12, paddingEnd: 12},
    rowWithReorder: {paddingEnd: 4},
    favoriteActions: {alignItems: 'center', flexDirection: 'row'},
    entry: {alignItems: 'center', flex: 1, flexDirection: 'row', gap: 12, minHeight: 72, paddingVertical: 8},
    cover: {backgroundColor: '#111827', borderRadius: 8, height: 48, width: 48},
    copy: {flex: 1, gap: 4},
    name: {color: '#f5f5f5', fontSize: 17, fontWeight: '600'},
    message: {color: '#d1d5db', fontSize: 14},
    error: {color: '#f87171', fontSize: 14},
    button: {alignItems: 'center', backgroundColor: '#ffffff', borderRadius: 10, justifyContent: 'center', minHeight: 44, minWidth: 44, paddingHorizontal: 10},
    buttonText: {color: '#111111', fontSize: 14, fontWeight: '600'},
    iconButton: {alignItems: 'center', height: 44, justifyContent: 'center', width: 44},
    dragIcon: {color: '#f5f5f5', fontSize: 16}
});
