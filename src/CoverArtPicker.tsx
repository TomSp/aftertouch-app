import {useEffect, useRef, useState} from 'react';
import {ActivityIndicator, Image, Keyboard, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {cleanCoverSearchText, searchCoverReleases, type CoverRelease} from './coverArt';

type Props = {
    initialAlbum: string;
    initialArtist: string;
    onClose: () => void;
    onSelect: (releaseId: string) => Promise<void>;
};

function CoverResult({release, saving, onSelect, onUnavailable}: {
    release: CoverRelease;
    saving: boolean;
    onSelect: (releaseId: string) => void;
    onUnavailable: (releaseId: string) => void;
}) {
    const [imageReady, setImageReady] = useState(false);

    return (
        <View style={styles.result}>
            <Image accessibilityLabel={'Front cover for ' + release.title}
                   onLoad={() => setImageReady(true)}
                   onError={() => onUnavailable(release.id)}
                   source={{uri: release.image}} style={styles.cover}/>
            <View style={styles.resultCopy}>
                <Text style={styles.releaseTitle}>{release.title}</Text>
                {imageReady ? (
                    <Pressable accessibilityLabel={'Use cover for ' + release.title}
                               accessibilityRole="button" disabled={saving} onPress={() => onSelect(release.id)} style={styles.button}>
                        <Text style={styles.buttonText}>Use cover</Text>
                    </Pressable>
                ) : <ActivityIndicator accessibilityLabel="Loading front cover" color="#f87171"/>}
            </View>
        </View>
    );
}

export default function CoverArtPicker({initialAlbum, initialArtist, onClose, onSelect}: Props) {
    const insets = useSafeAreaInsets();
    const [album, setAlbum] = useState(initialAlbum);
    const [artist, setArtist] = useState(initialArtist);
    const [releases, setReleases] = useState<CoverRelease[] | null>(null);
    const release = releases?.[0];
    const [pending, setPending] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const request = useRef<AbortController | null>(null);

    useEffect(() => () => request.current?.abort(), []);

    async function search() {
        if (request.current || saving || !cleanCoverSearchText(album)) return;

        Keyboard.dismiss();
        const controller = new AbortController();
        request.current = controller;
        const timeout = setTimeout(() => {
            if (controller.signal.aborted) return;
            setError('MusicBrainz took too long to respond. Try again.');
            controller.abort();
            request.current = null;
            setPending(false);
        }, 15000);
        controller.signal.addEventListener('abort', () => clearTimeout(timeout), {once: true});
        setPending(true);
        setError('');
        setReleases(null);
        try {
            const matches = await searchCoverReleases(album, artist, controller.signal);
            if (!controller.signal.aborted) setReleases(matches);
        } catch (failure) {
            if (!controller.signal.aborted) {
                setError(failure instanceof Error ? failure.message : 'Unable to search for cover art.');
            }
        } finally {
            clearTimeout(timeout);
            if (request.current === controller) {
                request.current = null;
                if (!controller.signal.aborted) setPending(false);
            }
        }
    }

    async function select(releaseId: string) {
        if (saving) return;
        setSaving(true);
        setError('');
        try {
            await onSelect(releaseId);
        } catch {
            setError('Unable to save the cover. Try again.');
            setSaving(false);
        }
    }

    function skipUnavailableCover(releaseId: string) {
        setReleases((previous) => previous?.[0]?.id === releaseId ? previous.slice(1) : previous);
    }

    function close() {
        if (!saving) onClose();
    }

    return (
        <Modal animationType="slide" onRequestClose={close}>
            <View style={styles.screen}>
                <View style={[styles.header, {paddingTop: Math.max(36, insets.top + 12)}]}>
                    <Text accessibilityRole="header" style={styles.heading}>Find cover art</Text>
                    <Pressable accessibilityRole="button" disabled={saving} onPress={close} style={styles.button}>
                        <Text style={styles.buttonText}>Close</Text>
                    </Pressable>
                </View>
                <ScrollView contentContainerStyle={[styles.content, {paddingBottom: Math.max(24, insets.bottom)}]}
                            keyboardShouldPersistTaps="handled">
                    <Text style={styles.text}>Search sends the artist and album title to MusicBrainz.</Text>
                    <TextInput accessibilityLabel="Album title" autoCorrect={false} editable={!saving} maxLength={200}
                               onChangeText={setAlbum} placeholder="Album title" placeholderTextColor="#9ca3af"
                               style={styles.input} value={album}/>
                    <TextInput accessibilityLabel="Album artist" autoCorrect={false} editable={!saving} maxLength={200}
                               onChangeText={setArtist} onSubmitEditing={() => void search()} placeholder="Album artist (optional)"
                               placeholderTextColor="#9ca3af" returnKeyType="search" style={styles.input} value={artist}/>
                    <Pressable accessibilityRole="button" disabled={pending || saving || !cleanCoverSearchText(album)}
                               onPress={() => void search()} style={styles.button}>
                        <Text style={styles.buttonText}>Search MusicBrainz</Text>
                    </Pressable>
                    {pending ? <ActivityIndicator accessibilityLabel="Searching MusicBrainz" color="#f87171"/> : null}
                    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
                    {releases?.length === 0 ? <Text style={styles.text}>No matching CD releases with cover art.</Text> : null}
                    {release ? (
                        <CoverResult key={release.id} release={release} saving={saving}
                                     onSelect={(id) => void select(id)} onUnavailable={skipUnavailableCover}/>
                    ) : null}
                </ScrollView>
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    screen: {backgroundColor: '#0b0b0b', flex: 1},
    header: {alignItems: 'center', flexDirection: 'row', gap: 12, justifyContent: 'space-between', padding: 24},
    heading: {color: '#ffffff', flexShrink: 1, fontSize: 22, fontWeight: '600'},
    content: {gap: 12, paddingHorizontal: 24},
    text: {color: '#d1d5db', fontSize: 16},
    error: {color: '#f87171', fontSize: 16},
    input: {borderColor: '#6b7280', borderRadius: 10, borderWidth: 1, color: '#ffffff', fontSize: 16, minHeight: 48, paddingHorizontal: 14},
    button: {alignSelf: 'flex-start', backgroundColor: '#ffffff', borderRadius: 10, justifyContent: 'center', minHeight: 44, paddingHorizontal: 12},
    buttonText: {color: '#111111', fontSize: 15, fontWeight: '600'},
    result: {alignItems: 'flex-start', backgroundColor: '#1f2937', borderRadius: 12, flexDirection: 'row', gap: 12, padding: 12},
    cover: {backgroundColor: '#111827', borderRadius: 6, height: 72, width: 72},
    resultCopy: {flex: 1, gap: 4},
    releaseTitle: {color: '#ffffff', fontSize: 17, fontWeight: '600'}
});
