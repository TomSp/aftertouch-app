import {recordRepeatSetting, resetRepeat, sendDeviceKey} from './deviceKeys';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';
import Slider from '@react-native-community/slider';
import {VolumeManager} from 'react-native-volume-manager';
import {Link, Stack, useLocalSearchParams} from 'expo-router';
import {useEffect, useRef, useState} from 'react';
import {Image, Platform, Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {vibrateBypass} from '../native/forcedVibration';
import {subscribeToLibraryPlayback, type PlaybackTarget} from '../library/libraryApi';
import {clearLibraryState} from '../library/libraryState';

type DeviceStatus = {
    source: string;
    playStatus: string;
    repeatSetting: string;
    track: string;
    artist: string;
};

type VolumeStatus = {
    target: number;
    actual: number;
    muted: boolean;
};

type Preset = {
    id: string;
    name: string;
    containerArt: string;
};

const HAPTICS_STORAGE_KEY = 'aftertouch.haptics.enabled';
const PAGE_HORIZONTAL_PADDING = 16;
const PAGE_TOP_PADDING = 8;
const PAGE_BOTTOM_PADDING = 12;
const BOX_GAP = 10;
const CARD_HORIZONTAL_PADDING = 14;
const CARD_VERTICAL_PADDING = 12;
const CARD_GAP = 6;
const PRESET_GAP = 8;
const PRESET_COLUMNS = 3;
const MIN_PRESET_SIZE = 48;
const DEFAULT_PRESET_SIZE = 86;

type MeasuredSection = 'status' | 'play-title' | 'sources' | 'volume' | 'controls' | 'error';

function parameter(value: string | string[] | undefined) {
    return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

const xmlEntities: Record<string, string> = {apos: "'", quot: '"', amp: '&', lt: '<', gt: '>'};

function decodeXmlText(value: string) {
    return value.replace(/&(apos|quot|amp|lt|gt|#\d+|#x[0-9a-fA-F]+);/g, (entity, name: string) => {
        if (!name.startsWith('#')) {
            return xmlEntities[name];
        }
        const code = name.startsWith('#x') ? parseInt(name.slice(2), 16) : Number(name.slice(1));
        return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
            ? String.fromCodePoint(code) : entity;
    });
}

function xmlTag(xml: string, tag: string) {
    const match = xml.match(new RegExp('<' + tag + '[^>]*>([^<]*)</' + tag + '>'));
    return match?.[1]?.trim() ?? '';
}

function xmlAttribute(xml: string, tag: string, attribute: string) {
    const match = xml.match(new RegExp('<' + tag + '\\b[^>]*\\b' + attribute + '="([^"]*)"'));
    return match?.[1] ?? '';
}

function parsePresets(xml: string): Preset[] {
    const presets: Preset[] = [];
    const presetPattern = /<preset\b[^>]*\bid="([^"]+)"[\s\S]*?<itemName>([^<]*)<\/itemName>[\s\S]*?<\/preset>/g;
    let match = presetPattern.exec(xml);

    while (match) {
        presets.push({
            id: match[1],
            name: match[2].trim() || 'Unnamed preset',
            containerArt: xmlTag(match[0], 'containerArt')
        });
        match = presetPattern.exec(xml);
    }

    return presets;
}

async function requestText(uri: string, options?: RequestInit) {
    const response = await fetch(uri, options);
    if (!response.ok) {
        throw new Error('Request failed with status ' + response.status);
    }
    return response.text();
}

function wait(milliseconds: number) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function storedMusicDisplay(track: string, artist: string) {
    if (artist || !track.includes('-')) {
        return {track, artist};
    }

    const separator = track.indexOf('-');
    const derivedArtist = track.slice(0, separator).trim();
    const derivedTrack = track.slice(separator + 1).trim();

    if (!derivedArtist || !derivedTrack) {
        return {track, artist};
    }

    return {track: derivedTrack, artist: derivedArtist};
}

function statusChanged(previous: DeviceStatus | null, next: DeviceStatus | null) {
    if (!previous || !next) {
        return Boolean(next);
    }

    return previous.source !== next.source ||
        previous.playStatus !== next.playStatus ||
        previous.track !== next.track ||
        previous.artist !== next.artist;
}

export default function DeviceScreen() {
    const insets = useSafeAreaInsets();
    const {ip_address, name} = useLocalSearchParams<{ip_address?: string | string[]; name?: string | string[]}>();
    const ipAddress = parameter(ip_address);
    const deviceName = parameter(name) || ipAddress || 'Device';
    const baseUri = 'http://' + ipAddress + ':8090';
    const [status, setStatus] = useState<DeviceStatus | null>(null);
    const [selection, setSelection] = useState<PlaybackTarget>();
    const [volume, setVolume] = useState<VolumeStatus | null>(null);
    const [presets, setPresets] = useState<Preset[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [hapticsEnabled, setHapticsEnabled] = useState(false);
    const [viewport, setViewport] = useState<{width: number; height: number}>();
    const [sectionHeights, setSectionHeights] = useState<Partial<Record<MeasuredSection, number>>>({});
    const volumeRef = useRef<VolumeStatus | null>(null);
    const nativeVolumeRef = useRef<number | null>(null);

    async function loadStatus(): Promise<DeviceStatus | null> {
        if (!ipAddress) {
            setError('No device IP address was provided.');
            return null;
        }

        setError(null);
        try {
            const [nowPlayingXml, volumeXml, presetsXml] = await Promise.all([
                requestText(baseUri + '/now_playing'),
                requestText(baseUri + '/volume'),
                requestText(baseUri + '/presets')
            ]);
            const nextStatus = {
                source: xmlAttribute(nowPlayingXml, 'nowPlaying', 'source') || 'Unknown',
                repeatSetting: xmlTag(nowPlayingXml, 'repeatSetting').toUpperCase(),
                playStatus: xmlTag(nowPlayingXml, 'playStatus') || '',
                track: decodeXmlText(xmlTag(nowPlayingXml, 'track') || xmlTag(nowPlayingXml, 'trackTitle') || 'Not playing'),
                artist: decodeXmlText(xmlTag(nowPlayingXml, 'artist') || xmlTag(nowPlayingXml, 'artistName') || '')
            };
            recordRepeatSetting(ipAddress, nextStatus.repeatSetting);
            setStatus(nextStatus);
            const nextVolume = {
                target: Number(xmlTag(volumeXml, 'targetvolume')) || 0,
                actual: Number(xmlTag(volumeXml, 'actualvolume')) || 0,
                muted: xmlTag(volumeXml, 'muteenabled').toLowerCase() === 'true'
            };
            volumeRef.current = nextVolume;
            setVolume(nextVolume);
            setPresets(parsePresets(presetsXml));
            return nextStatus;
        } catch (requestError) {
            setError(requestError instanceof Error ? requestError.message : 'Unable to load device status.');
            return null;
        }
    }

    useEffect(() => {
        AsyncStorage.getItem(HAPTICS_STORAGE_KEY).then((storedHaptics) => {
            setHapticsEnabled(storedHaptics === 'true');
        }).catch(() => undefined);

        void loadStatus();
        const refreshTimer = setInterval(() => {
            void loadStatus();
        }, 15000);

        return () => clearInterval(refreshTimer);
    }, [ipAddress]);

    useEffect(() => {
        setSelection(undefined);
        return subscribeToLibraryPlayback(ipAddress, (target) => {
            setSelection(target);
            void loadStatus();
        });
    }, [ipAddress]);

    useEffect(() => {
        void VolumeManager.showNativeVolumeUI({enabled: false});
        const volumeListener = VolumeManager.addVolumeListener((result) => {
            if (result.type && result.type !== 'music') {
                return;
            }

            const previousVolume = nativeVolumeRef.current;
            nativeVolumeRef.current = result.volume;
            if (previousVolume === null || previousVolume === result.volume) {
                return;
            }

            const currentTarget = volumeRef.current?.target ?? 0;
            const delta = result.volume > previousVolume ? 1 : -1;
            void setVolumeValue(Math.max(0, Math.min(100, currentTarget + delta)));
        });

        return () => {
            volumeListener.remove();
            void VolumeManager.showNativeVolumeUI({enabled: true});
        };
    }, []);

    function triggerHapticFeedback() {
        if (Platform.OS === 'android') {
            vibrateBypass(120);
            void Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Virtual_Key).catch(() => undefined);
            return;
        }

        void Haptics.selectionAsync().catch(() => undefined);
    }

    function provideHapticFeedback() {
        void AsyncStorage.getItem(HAPTICS_STORAGE_KEY).then((storedHaptics) => {
            const enabled = storedHaptics === 'true';
            setHapticsEnabled(enabled);
            if (enabled) {
                triggerHapticFeedback();
            }
        }).catch(() => {
            if (hapticsEnabled) {
                triggerHapticFeedback();
            }
        });
    }

    async function reloadUntilStatusChanges(previousStatus: DeviceStatus | null) {
        for (let attempt = 0; attempt < 10; attempt += 1) {
            await wait(1000);
            const nextStatus = await loadStatus();
            if (statusChanged(previousStatus, nextStatus)) {
                return;
            }
        }
    }

    async function sendKey(key: string) {
        const previousStatus = status;
        provideHapticFeedback();
        setBusy(true);
        setError(null);
        try {
            if (key === 'POWER' || key.startsWith('PRESET_')) {
                await clearLibraryState(ipAddress);
            }
            if (key === 'POWER' || key.startsWith('PRESET_') || key === 'NEXT_TRACK' || key === 'PREV_TRACK') {
                await resetRepeat(ipAddress);
            }
            await sendDeviceKey(ipAddress, key);
            if (key.startsWith('REPEAT_')) {
                for (let attempt = 0; attempt < 4; attempt++) {
                    if (attempt) await wait(500);
                    const next = await loadStatus();
                    if (!next || next.repeatSetting === key) return;
                }
                setError('The speaker did not confirm the repeat setting.');
                return;
            }
            await reloadUntilStatusChanges(previousStatus);
        } catch (requestError) {
            setError(requestError instanceof Error ? requestError.message : 'Unable to control device.');
        } finally {
            setBusy(false);
        }
    }

    async function selectBluetooth() {
        const previousStatus = status;
        provideHapticFeedback();
        setBusy(true);
        setError(null);
        try {
            await clearLibraryState(ipAddress);
            await resetRepeat(ipAddress);
            await requestText(baseUri + '/select', {
                method: 'POST',
                headers: {'Content-Type': 'application/xml'},
                body: '<ContentItem source="BLUETOOTH"></ContentItem>'
            });
            await reloadUntilStatusChanges(previousStatus);
        } catch (requestError) {
            setError(requestError instanceof Error ? requestError.message : 'Unable to select Bluetooth.');
        } finally {
            setBusy(false);
        }
    }

    async function setVolumeValue(nextVolume: number, reloadStatus = false) {
        provideHapticFeedback();
        setVolume((current) => {
            const next = current ? {...current, target: nextVolume} : current;
            volumeRef.current = next;
            return next;
        });
        setBusy(true);
        setError(null);
        try {
            await requestText(baseUri + '/volume', {
                method: 'POST',
                headers: {'Content-Type': 'application/xml'},
                body: '<volume>' + nextVolume + '</volume>'
            });
            if (reloadStatus) {
                await loadStatus();
            }
        } catch (requestError) {
            setError(requestError instanceof Error ? requestError.message : 'Unable to change volume.');
        } finally {
            setBusy(false);
        }
    }

    async function changeVolume(delta: number) {
        if (!volume) {
            return;
        }

        await setVolumeValue(Math.max(0, Math.min(100, volume.target + delta)), true);
    }

    const sourceKey = status?.source.toLowerCase();
    const isStandby = sourceKey === 'standby';
    const isIntune = sourceKey === 'intune' || sourceKey === 'tunein';
    const isStoredMusic = sourceKey === 'stored_music';
    useEffect(() => {
        if (!isStoredMusic) setSelection(undefined);
    }, [isStoredMusic]);

    const repeatKey = selection?.type === 'track' ? 'REPEAT_ONE' : 'REPEAT_ALL';
    const repeating = status?.repeatSetting === 'REPEAT_ONE' || status?.repeatSetting === 'REPEAT_ALL';
    const repeatScope = (repeating ? status?.repeatSetting : repeatKey) === 'REPEAT_ONE' ? 'track' : 'folder';
    const displayStatus = status && isStoredMusic ? storedMusicDisplay(status.track, status.artist) : status;
    const isPlaying = status?.playStatus === 'PLAY_STATE';
    const secondaryLabel = isIntune ? 'Station' : 'Track';
    const secondaryValue = isStandby ? '' : displayStatus?.track ?? '';
    const secondaryText = secondaryValue ? secondaryLabel + ': ' + secondaryValue : '';
    const tertiaryValue = isStandby || isIntune ? '' : displayStatus?.artist ?? '';
    const bottomPadding = PAGE_BOTTOM_PADDING + insets.bottom;
    const outsidePlay: MeasuredSection[] = ['controls'];
    if (error) outsidePlay.push('error');
    if (status) outsidePlay.push('status');
    if (volume) outsidePlay.push('volume');
    const fixedSections: MeasuredSection[] = [...outsidePlay, 'play-title', 'sources'];
    const presetRows = Math.ceil(presets.length / PRESET_COLUMNS);
    let presetSize = DEFAULT_PRESET_SIZE;
    if (viewport && presetRows > 0) {
        const gridWidth = viewport.width - 2 * (PAGE_HORIZONTAL_PADDING + CARD_HORIZONTAL_PADDING);
        const maxSize = Math.max(1, Math.floor((gridWidth - (PRESET_COLUMNS - 1) * PRESET_GAP) / PRESET_COLUMNS));
        presetSize = Math.min(presetSize, maxSize);
        if (fixedSections.every((section) => sectionHeights[section] !== undefined)) {
            const fixedHeight = fixedSections.reduce((sum, section) => sum + (sectionHeights[section] ?? 0), 0);
            // The Play card has two gaps around the grid.
            const spacing = PAGE_TOP_PADDING + bottomPadding + outsidePlay.length * BOX_GAP
                + 2 * (CARD_VERTICAL_PADDING + CARD_GAP) + (presetRows - 1) * PRESET_GAP;
            const heightPerPreset = Math.floor((viewport.height - fixedHeight - spacing) / presetRows);
            presetSize = Math.min(maxSize, Math.max(MIN_PRESET_SIZE, heightPerPreset));
        }
    }

    function measureSection(section: MeasuredSection, event: LayoutChangeEvent) {
        const height = Math.ceil(event.nativeEvent.layout.height);
        setSectionHeights((previous) => previous[section] === height ? previous : {...previous, [section]: height});
    }

    function measureViewport(event: LayoutChangeEvent) {
        const {width, height} = event.nativeEvent.layout;
        if (width > 0 && height > 0) {
            setViewport((previous) => previous?.width === width && previous.height === height ? previous : {width, height});
        }
    }

    return (
        <>
            <Stack.Screen options={{title: deviceName}}/>
            <View style={styles.safe}>
                <ScrollView testID="device-controls-page" alwaysBounceVertical={false} onLayout={measureViewport}
                            contentContainerStyle={[styles.container, {minHeight: viewport?.height, paddingBottom: bottomPadding}]}>
                {error ? <Text style={styles.error} onLayout={(event) => measureSection('error', event)}>{error}</Text> : null}
                {status ? <View testID="device-status" style={styles.card} onLayout={(event) => measureSection('status', event)}>
                    <View style={styles.statusHeader}>
                        <Text style={styles.sectionTitle}>Status</Text>
                        <Text style={styles.address}>{ipAddress}:8090</Text>
                    </View>
                    <View style={styles.statusHeader}>
                        <Text style={styles.value}>Source: {status.source}</Text>
                        {isStoredMusic && (selection || repeating) ? (
                            <Pressable accessibilityRole="switch" accessibilityState={{checked: repeating, disabled: busy}}
                                       accessibilityLabel={'Repeat ' + repeatScope}
                                       disabled={busy} hitSlop={6}
                                       onPress={() => void sendKey(repeating ? 'REPEAT_OFF' : repeatKey)}
                                       style={[styles.repeatButton, repeating && styles.repeatActive]}>
                                <Text style={styles.repeatText}>∞ {repeatScope} · {repeating ? 'On' : 'Off'}</Text>
                            </Pressable>
                        ) : null}
                    </View>
                    <View style={styles.statusTrackRow}>
                        <Text numberOfLines={1} ellipsizeMode="tail" style={styles.trackValue}>{secondaryText}</Text>
                    </View>
                    <Text numberOfLines={1} ellipsizeMode="tail" style={styles.value}>{tertiaryValue ? 'Artist: ' + tertiaryValue : ''}</Text>
                </View> : null}
                <View testID="device-play-card" style={styles.card}>
                    <Text testID="device-play-title" style={styles.sectionTitle} onLayout={(event) => measureSection('play-title', event)}>Play</Text>
                    {presets.length > 0 ? <View style={styles.presetGrid}>
                        {presets.map((preset) => (
                            <Pressable
                                key={preset.id}
                                accessibilityLabel={'Preset ' + preset.id + ': ' + preset.name}
                                disabled={busy}
                                onPress={() => void sendKey('PRESET_' + preset.id)}
                                style={[styles.presetButton, viewport ? {width: presetSize} : styles.defaultPresetSize]}
                            >
                                {preset.containerArt ? (
                                    <Image accessibilityIgnoresInvertColors source={{uri: preset.containerArt}} style={styles.presetImage} testID={'preset-image-' + preset.id}/>
                                ) : (
                                    <Text numberOfLines={3} style={styles.presetFallback}>{preset.name.toLowerCase()}</Text>
                                )}
                            </Pressable>
                        ))}
                    </View> : <Text style={styles.message}>No configured presets.</Text>}
                    <View testID="device-sources" style={styles.libraryRow} onLayout={(event) => measureSection('sources', event)}>
                        <View style={styles.sourceLinks}>
                            <Link
                                href={('/tunein?ip_address=' + encodeURIComponent(ipAddress) + '&name=' + encodeURIComponent(deviceName)) as never}
                                asChild
                            >
                                <Pressable accessibilityLabel="TuneIn" testID="device-source-tunein" disabled={busy} style={sourceLinkButtonStyle}>
                                    <Text style={[styles.buttonText, styles.sourceLinkText]}>TuneIn</Text>
                                </Pressable>
                            </Link>
                            <Link
                                href={('/library?ip_address=' + encodeURIComponent(ipAddress) + '&name=' + encodeURIComponent(deviceName)) as never}
                                asChild
                            >
                                <Pressable accessibilityLabel="Library" testID="device-source-library" disabled={busy} style={sourceLinkButtonStyle}>
                                    <Text style={[styles.buttonText, styles.sourceLinkText]}>Library</Text>
                                </Pressable>
                            </Link>
                            <Link href={('/favorites?ip_address=' + encodeURIComponent(ipAddress) + '&name=' + encodeURIComponent(deviceName)) as never} asChild>
                                <Pressable accessibilityLabel="Favorites" testID="device-source-favorites" disabled={busy} style={sourceLinkButtonStyle}>
                                    <Text style={[styles.buttonText, styles.sourceLinkText]}>Favorites</Text>
                                </Pressable>
                            </Link>
                        </View>
                        <Pressable accessibilityLabel="Bluetooth" disabled={busy} onPress={() => void selectBluetooth()} style={styles.sourceIconButton}>
                            <Text style={styles.bluetoothIcon}>ᛒ</Text>
                        </Pressable>
                    </View>
                </View>
                {volume ? <View testID="device-volume" style={styles.card} onLayout={(event) => measureSection('volume', event)}>
                    <View style={styles.volumeHeader}>
                        <Text style={styles.sectionTitle}>Volume</Text>
                        <Text accessibilityLabel="Current volume" style={styles.volume}>{volume.muted ? 'Muted' : volume.target}</Text>
                    </View>
                    <View style={styles.volumeControls}>
                        <Pressable accessibilityLabel="Decrease volume" disabled={busy} onPress={() => void changeVolume(-1)} style={styles.volumeButton}>
                            <Text style={styles.volumeButtonText}>-</Text>
                        </Pressable>
                        <Slider
                            accessibilityLabel="Volume slider"
                            disabled={busy}
                            maximumTrackTintColor="#6b7280"
                            maximumValue={100}
                            minimumTrackTintColor="#f87171"
                            minimumValue={0}
                            onSlidingComplete={(value) => void setVolumeValue(value)}
                            onValueChange={(value) => setVolume((current) => {
                                const next = current ? {...current, target: value} : current;
                                volumeRef.current = next;
                                return next;
                            })}
                            step={1}
                            style={styles.slider}
                            value={volume.target}
                        />
                        <Pressable accessibilityLabel="Increase volume" disabled={busy} onPress={() => void changeVolume(1)} style={styles.volumeButton}>
                            <Text style={styles.volumeButtonText}>+</Text>
                        </Pressable>
                    </View>
                </View> : null}
                <View testID="device-controls" style={styles.controls} onLayout={(event) => measureSection('controls', event)}>
                    <Pressable accessibilityLabel="Previous track" disabled={busy || isStandby} onPress={() => void sendKey('PREV_TRACK')} style={[styles.button, styles.transportButton, (busy || isStandby) && styles.buttonDisabled]}>
                        <Text style={StyleSheet.flatten([styles.buttonText, (busy || isStandby) && styles.buttonTextDisabled])}>⏮</Text>
                    </Pressable>
                    <Pressable accessibilityLabel={isPlaying ? 'Pause' : 'Play'} disabled={busy || isStandby} onPress={() => void sendKey('PLAY_PAUSE')} style={[styles.button, styles.transportButton, (busy || isStandby) && styles.buttonDisabled]}>
                        <Text style={StyleSheet.flatten([styles.buttonText, (busy || isStandby) && styles.buttonTextDisabled])}>{isPlaying ? '⏸' : '▶'}</Text>
                    </Pressable>
                    <Pressable accessibilityLabel="Next track" disabled={busy || isStandby} onPress={() => void sendKey('NEXT_TRACK')} style={[styles.button, styles.transportButton, (busy || isStandby) && styles.buttonDisabled]}>
                        <Text style={StyleSheet.flatten([styles.buttonText, (busy || isStandby) && styles.buttonTextDisabled])}>⏭</Text>
                    </Pressable>
                    <Pressable disabled={busy} onPress={() => void sendKey('POWER')} style={styles.button}>
                        <Text style={styles.buttonText}>{isStandby ? 'Power On' : 'Power Off'}</Text>
                    </Pressable>
                </View>
                </ScrollView>
            </View>
        </>
    );
}

const styles = StyleSheet.create({
    safe: {flex: 1, backgroundColor: '#0b0b0b'},
    container: {flexGrow: 1, justifyContent: 'space-between', paddingHorizontal: PAGE_HORIZONTAL_PADDING, paddingTop: PAGE_TOP_PADDING, gap: BOX_GAP},
    title: {color: '#ffffff', fontSize: 32, fontWeight: '700'},
    address: {color: '#9ca3af', flexShrink: 1, fontSize: 15, textAlign: 'right'},
    message: {color: '#d1d5db', fontSize: 16},
    error: {color: '#f87171', fontSize: 16},
    card: {backgroundColor: '#1f2937', borderRadius: 16, paddingHorizontal: CARD_HORIZONTAL_PADDING, paddingVertical: CARD_VERTICAL_PADDING, gap: CARD_GAP},
    sectionTitle: {color: '#f87171', fontSize: 14, lineHeight: 18, fontWeight: '700', letterSpacing: 1, textTransform: 'uppercase'},
    repeatButton: {backgroundColor: '#374151', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 16},
    repeatActive: {backgroundColor: '#047857'},
    repeatText: {color: '#ffffff', fontWeight: '700', fontSize: 14},
    statusHeader: {flexWrap: 'wrap', alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between'},
    value: {color: '#ffffff', fontSize: 17, lineHeight: 22},
    statusTrackRow: {minHeight: 24},
    trackValue: {color: '#ffffff', fontSize: 17, lineHeight: 24},
    presetGrid: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: PRESET_GAP},
    presetButton: {aspectRatio: 1, overflow: 'hidden', borderColor: '#6b7280', borderRadius: 12, borderWidth: 1, backgroundColor: '#111827', alignItems: 'center', justifyContent: 'center'},
    defaultPresetSize: {width: '31%', maxWidth: DEFAULT_PRESET_SIZE},
    presetImage: {width: '100%', height: '100%'},
    presetFallback: {color: '#ffffff', fontSize: 13, lineHeight: 16, textAlign: 'center', padding: 6},
    libraryRow: {alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 8},
    sourceLinks: {flexBasis: 216, flexDirection: 'row', flexGrow: 1, flexShrink: 1, gap: 8},
    volumeHeader: {minHeight: 32, justifyContent: 'center', position: 'relative'},
    volume: {color: '#ffffff', fontSize: 28, fontWeight: '700', left: 0, position: 'absolute', right: 0, textAlign: 'center'},
    volumeControls: {alignItems: 'center', backgroundColor: '#ffffff', borderRadius: 999, flexDirection: 'row', gap: 4, overflow: 'hidden', paddingHorizontal: 4},
    slider: {flex: 1, height: 40},
    volumeButton: {alignItems: 'center', backgroundColor: '#ffffff', height: 48, justifyContent: 'center', width: 56},
    volumeButtonText: {color: '#111111', fontSize: 28, fontWeight: '700', lineHeight: 32},
    controls: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
    button: {alignItems: 'center', backgroundColor: '#ffffff', borderRadius: 999, justifyContent: 'center', minHeight: 48, paddingHorizontal: 16},
    sourceLinkButton: {flexBasis: 0, flexGrow: 1, paddingHorizontal: 6},
    sourceLinkText: {fontSize: 14, textAlign: 'center'},
    transportButton: {flexBasis: 48, flexGrow: 1, minWidth: 48, paddingHorizontal: 8},
    buttonText: {color: '#111111', fontSize: 15, fontWeight: '600', lineHeight: 20},
    sourceIconButton: {alignItems: 'center', backgroundColor: '#ffffff', borderRadius: 999, height: 48, justifyContent: 'center', marginLeft: 'auto', width: 48},
    bluetoothIcon: {color: '#111111', fontSize: 27, fontWeight: '700', lineHeight: 32},
    buttonDisabled: {backgroundColor: '#4b5563'},
    buttonTextDisabled: {color: '#9ca3af'}
});

const sourceLinkButtonStyle = StyleSheet.flatten([styles.button, styles.sourceLinkButton]);
