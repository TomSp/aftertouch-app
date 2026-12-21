import {useEffect, useEffectEvent, useRef, useState} from 'react';
import {ActivityIndicator, Image, Keyboard, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {amazonCoverUrl, cleanCoverSearchText, searchAmazonCover, searchCoverReleases, type CoverRelease} from '../coverArt';
import {chooseLocalFolderCover, discardLocalFolderCover, folderCoverUri} from '../libraryCovers';

type Props = {
    initialAlbum: string;
    initialArtist: string;
    sharedAmazonLink?: {link: string};
    onOpenAmazon: (album: string, artist: string) => Promise<void>;
    onClose: () => void;
    onSelect: (cover: string) => Promise<void>;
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

export default function CoverArtPicker({initialAlbum, initialArtist, sharedAmazonLink, onOpenAmazon, onClose, onSelect}: Props) {
    const insets = useSafeAreaInsets();
    const [album, setAlbum] = useState(initialAlbum);
    const [artist, setArtist] = useState(initialArtist);
    const [amazonLink, setAmazonLink] = useState<string | null>(null);
    const [releases, setReleases] = useState<CoverRelease[] | null>(null);
    const [localPreview, setLocalPreview] = useState<CoverRelease | null>(null);
    const release = localPreview ?? releases?.[0];
    const canChooseImage = Platform.OS === 'android' || Platform.OS === 'ios';
    const [pending, setPending] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const request = useRef<AbortController | null>(null);
    const mounted = useRef(false);
    const draft = useRef<string | null>(null);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            request.current?.abort();
            if (draft.current) discardLocalFolderCover(draft.current);
            draft.current = null;
        };
    }, []);

    function clearLocalPreview() {
        if (draft.current) discardLocalFolderCover(draft.current);
        draft.current = null;
        setLocalPreview(null);
    }

    async function searchAmazon() {
        const albumTitle = cleanCoverSearchText(album);
        if (saving || !albumTitle) return;

        const keywords = [cleanCoverSearchText(artist), albumTitle, 'Audio-CD'].filter(Boolean).join(' ');
        const params = new URLSearchParams({k: keywords, i: 'popular'});
        Keyboard.dismiss();
        setError('');
        try {
            await onOpenAmazon(album, artist);
            await Linking.openURL('https://www.amazon.de/s?' + params);
        } catch {
            setError('Unable to open the Amazon.de search.');
        }
    }

    async function search(lookup: (signal: AbortSignal) => Promise<CoverRelease[]>) {
        if (request.current || saving) return;

        Keyboard.dismiss();
        const controller = new AbortController();
        request.current = controller;
        const timeout = setTimeout(() => {
            if (controller.signal.aborted) return;
            setError('The cover search took too long. Try again.');
            controller.abort();
            request.current = null;
            setPending(false);
        }, 15000);
        controller.signal.addEventListener('abort', () => clearTimeout(timeout), {once: true});
        setPending(true);
        setError('');
        clearLocalPreview();
        setReleases(null);
        try {
            const matches = await lookup(controller.signal);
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

    function searchByTitle() {
        if (cleanCoverSearchText(album)) void search((signal) => searchCoverReleases(album, artist, signal));
    }

    function searchByAmazonLink() {
        if (amazonLink?.trim()) void search((signal) => searchAmazonCover(amazonLink, album, signal));
    }

    const searchSharedAmazonLink = useEffectEvent((link: string) => {
        request.current?.abort();
        request.current = null;
        setAmazonLink(link);
        void search((signal) => searchAmazonCover(link, album, signal));
    });

    useEffect(() => {
        if (sharedAmazonLink) searchSharedAmazonLink(sharedAmazonLink.link);
    }, [sharedAmazonLink]);

    async function select(coverId: string) {
        if (saving) return;
        setSaving(true);
        setError('');
        const isLocalDraft = draft.current === coverId;
        if (isLocalDraft) draft.current = null;
        try {
            await onSelect(coverId);
        } catch {
            if (mounted.current) {
                if (isLocalDraft) draft.current = coverId;
                setError('Unable to save the cover. Try again.');
                setSaving(false);
            } else if (isLocalDraft) {
                discardLocalFolderCover(coverId);
            }
        }
    }

    async function chooseImage() {
        if (saving) return;
        Keyboard.dismiss();
        request.current?.abort();
        request.current = null;
        setPending(false);
        setSaving(true);
        setError('');
        try {
            const cover = await chooseLocalFolderCover();
            if (!cover) return;
            if (!mounted.current) {
                discardLocalFolderCover(cover);
                return;
            }
            const image = folderCoverUri(cover);
            if (!image) {
                discardLocalFolderCover(cover);
                throw new Error('Missing cover file');
            }
            clearLocalPreview();
            draft.current = cover;
            setLocalPreview({id: cover, image, title: album.trim() || 'Selected image'});
        } catch {
            if (mounted.current) setError('Unable to open the image. Choose a different file.');
        } finally {
            if (mounted.current) setSaving(false);
        }
    }

    function skipUnavailableCover(releaseId: string) {
        if (draft.current === releaseId) {
            clearLocalPreview();
            setError('Unable to open the image. Choose a different file.');
            return;
        }
        if (amazonCoverUrl(releaseId)) {
            setReleases(null);
            setError('Unable to load the cover image from Amazon.de.');
            return;
        }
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
                    <Text style={styles.text}>Search sends the artist and album title to the selected service.</Text>
                    <TextInput accessibilityLabel="Album title" autoCorrect={false} editable={!saving} maxLength={200}
                               onChangeText={setAlbum} placeholder="Album title" placeholderTextColor="#9ca3af"
                               style={styles.input} value={album}/>
                    <TextInput accessibilityLabel="Album artist" autoCorrect={false} editable={!saving} maxLength={200}
                               onChangeText={setArtist} onSubmitEditing={searchByTitle} placeholder="Album artist (optional)"
                               placeholderTextColor="#9ca3af" returnKeyType="search" style={styles.input} value={artist}/>
                    <View style={styles.searchActions}>
                        <Pressable accessibilityRole="button" disabled={pending || saving || !cleanCoverSearchText(album)}
                                   onPress={searchByTitle} style={styles.button}>
                            <Text style={styles.buttonText}>Search MusicBrainz</Text>
                        </Pressable>
                        <Pressable accessibilityRole="button" accessibilityHint="Opens Amazon.de outside Aftertouch."
                                   disabled={saving || !cleanCoverSearchText(album)} onPress={() => void searchAmazon()} style={styles.button}>
                            <Text style={styles.buttonText}>Search Amazon.de for Audio CDs</Text>
                        </Pressable>
                        <Pressable accessibilityRole="button" accessibilityState={{expanded: amazonLink !== null}}
                                   disabled={pending || saving} onPress={() => setAmazonLink(amazonLink === null ? '' : null)} style={styles.button}>
                            <Text style={styles.buttonText}>Use Amazon share link</Text>
                        </Pressable>
                        {canChooseImage ? (
                            <Pressable accessibilityRole="button" disabled={saving} onPress={() => void chooseImage()} style={styles.button}>
                                <Text style={styles.buttonText}>Choose image from device</Text>
                            </Pressable>
                        ) : null}
                    </View>
                    {amazonLink !== null ? (
                        <>
                            <TextInput accessibilityLabel="Amazon share link" autoCapitalize="none" autoCorrect={false}
                                       editable={!pending && !saving} keyboardType="url" maxLength={2000}
                                       onChangeText={setAmazonLink} onSubmitEditing={searchByAmazonLink}
                                       placeholder="Paste Amazon.de product or short link" placeholderTextColor="#9ca3af"
                                       returnKeyType="search" style={styles.input} value={amazonLink}/>
                            <Pressable accessibilityRole="button" disabled={pending || saving || !amazonLink.trim()}
                                       onPress={searchByAmazonLink} style={styles.button}>
                                <Text style={styles.buttonText}>Find cover from link</Text>
                            </Pressable>
                        </>
                    ) : null}
                    {pending ? <ActivityIndicator accessibilityLabel="Searching for cover art" color="#f87171"/> : null}
                    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
                    {!release && releases?.length === 0 ? (
                        <Text style={styles.text}>
                            No matching CD releases with cover art.
                            {canChooseImage && ' Save an image to your device and tap Choose image from device to preview it.'}
                        </Text>
                    ) : null}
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
    searchActions: {flexDirection: 'row', flexWrap: 'wrap', gap: 12},
    button: {alignSelf: 'flex-start', backgroundColor: '#ffffff', borderRadius: 10, justifyContent: 'center', minHeight: 44, paddingHorizontal: 12},
    buttonText: {color: '#111111', fontSize: 15, fontWeight: '600'},
    result: {alignItems: 'flex-start', backgroundColor: '#1f2937', borderRadius: 12, flexDirection: 'row', gap: 12, padding: 12},
    cover: {backgroundColor: '#111827', borderRadius: 6, height: 72, width: 72},
    resultCopy: {flex: 1, gap: 4},
    releaseTitle: {color: '#ffffff', fontSize: 17, fontWeight: '600'}
});
