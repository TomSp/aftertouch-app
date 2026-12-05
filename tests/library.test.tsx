import fs from 'node:fs';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {fireEvent, render, waitFor} from '@testing-library/react-native';
import {SafeAreaProvider} from 'react-native-safe-area-context';
import LibraryScreen from '../src/app/library';

const mediaServersResponse = fs.readFileSync('test-data/list-media-servers.xml', 'utf8');
const rootBrowseResponse = fs.readFileSync('test-data/library-root-browse.json', 'utf8');
const musicBrowseResponse = fs.readFileSync('test-data/library-music-browse.json', 'utf8');
const mockBack = jest.fn();
const savedMusicState = JSON.stringify({path: '/browse?account=4d696e69-444c-164e-9d41-50c7bfbaf54a%2F0&location=1&type=dir', breadcrumbs: [{path: '', name: 'TomsArcher'}, {path: '/browse?account=4d696e69-444c-164e-9d41-50c7bfbaf54a%2F0', name: 'Music'}]});

jest.mock('@react-native-async-storage/async-storage', () => ({
    getItem: jest.fn().mockResolvedValue('http://azsound.home.spengler.berlin:8000'),
    setItem: jest.fn().mockResolvedValue(undefined),
    mergeItem: jest.fn().mockResolvedValue(undefined),
    removeItem: jest.fn().mockResolvedValue(undefined)
}));

jest.mock('expo-router', () => ({
    Stack: {Screen: ({options}: {options?: {headerTitle?: () => React.ReactNode}}) => options?.headerTitle?.() ?? null},
    useLocalSearchParams: () => ({ip_address: '192.168.1.187', name: 'EZ SoundTouch'}),
    useRouter: () => ({back: mockBack})
}));

function renderLibrary() {
    return render(
        <SafeAreaProvider initialMetrics={{frame: {x: 0, y: 0, width: 320, height: 640}, insets: {top: 0, right: 0, bottom: 0, left: 0}}}>
            <LibraryScreen/>
        </SafeAreaProvider>
    );
}

describe('LibraryScreen', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (AsyncStorage.getItem as jest.Mock).mockImplementation((key: string) => Promise.resolve(key.startsWith('aftertouch.library.state.') || key === 'aftertouch.library.root' ? null : 'http://azsound.home.spengler.berlin:8000'));
        global.fetch = jest.fn().mockImplementation((uri: string) => Promise.resolve({
            ok: true,
            text: async () => uri.includes('location=1&type=dir') ? musicBrowseResponse : uri.includes('/api/control/devices/192.168.1.187/library/browse') ? rootBrowseResponse : mediaServersResponse
        }));
    });

    it('loads media servers from the selected device and browses the selected server through the configured source', async () => {
        const screen = await renderLibrary();

        expect(await screen.findByText('TomsArcher')).toBeTruthy();
        expect(screen.getByText('TP-Link - Archer VR900v - 192.168.1.4')).toBeTruthy();
        expect(screen.queryByLabelText('Play TomsArcher')).toBeNull();
        expect(global.fetch).toHaveBeenCalledWith('http://192.168.1.187:8090/listMediaServers', undefined);

        await fireEvent.press(screen.getByLabelText('Browse TomsArcher'));

        expect(await screen.findByText('Browse Folders')).toBeTruthy();
        expect(screen.queryByLabelText('Play Browse Folders')).toBeNull();
        expect(screen.getByText('Music')).toBeTruthy();
        expect(screen.queryByLabelText('Play Music')).toBeNull();
        expect(screen.getByText('Pictures')).toBeTruthy();
        expect(screen.getByText('Video')).toBeTruthy();
        await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('http://azsound.home.spengler.berlin:8000/api/control/devices/192.168.1.187/library/browse?account=4d696e69-444c-164e-9d41-50c7bfbaf54a%2F0', undefined));

        await fireEvent.press(screen.getByLabelText('Browse Music'));

        expect(await screen.findByText('Album')).toBeTruthy();
        expect(screen.queryByLabelText('Play Album')).toBeNull();
        expect(screen.getByText('All Music')).toBeTruthy();
        expect(screen.getByLabelText('Play All Music')).toBeTruthy();
        expect(screen.getByLabelText('Browse All Music')).toBeDisabled();
        await fireEvent.press(screen.getByLabelText('Browse All Music'));
        expect(global.fetch).not.toHaveBeenCalledWith('http://azsound.home.spengler.berlin:8000/api/control/devices/192.168.1.187/library/browse?account=4d696e69-444c-164e-9d41-50c7bfbaf54a%2F0&location=1%244&type=track');
        await fireEvent.press(screen.getByLabelText('Play All Music'));
        await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('http://azsound.home.spengler.berlin:8000/api/control/devices/192.168.1.187/library/play', expect.objectContaining({
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({account: '4d696e69-444c-164e-9d41-50c7bfbaf54a/0', location: '1$4', type: 'track', name: 'All Music'})
        })));
        expect(mockBack).toHaveBeenCalled();
        expect(screen.getByText('Artist')).toBeTruthy();
        expect(AsyncStorage.setItem).toHaveBeenCalledWith('aftertouch.library.state.192.168.1.187', expect.stringContaining('location=1&type=dir'));
        await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('http://azsound.home.spengler.berlin:8000/api/control/devices/192.168.1.187/library/browse?account=4d696e69-444c-164e-9d41-50c7bfbaf54a%2F0&location=1&type=dir', undefined));
    });

    it('allows playback from a folder row after finding playable tracks inside', async () => {
        const screen = await renderLibrary();

        await fireEvent.press(await screen.findByLabelText('Browse TomsArcher'));
        await fireEvent.press(await screen.findByLabelText('Browse Music'));
        await fireEvent.press(await screen.findByLabelText('Back to Music'));

        expect(await screen.findByLabelText('Browse Music')).toBeTruthy();
        expect(screen.queryByText('Contains tracks')).toBeNull();
        expect(screen.getByText('♪', {includeHiddenElements: true})).toBeTruthy();
        expect(screen.getByLabelText('Play Music')).toBeTruthy();

        await fireEvent.press(screen.getByLabelText('Browse Browse Folders'));
        await fireEvent.press(await screen.findByLabelText('Back to Browse Folders'));

        expect(await screen.findByLabelText('Browse Browse Folders')).toBeTruthy();
        expect(screen.queryByText('Subfolders only')).toBeNull();
        expect(screen.queryByLabelText('Play Browse Folders')).toBeNull();

        (global.fetch as jest.Mock).mockResolvedValueOnce({
            ok: true,
            text: async () => JSON.stringify({success: true, data: {entries: []}})
        });
        await fireEvent.press(screen.getByLabelText('Browse Pictures'));
        expect(await screen.findByText('Empty folder')).toBeTruthy();
        await fireEvent.press(screen.getByLabelText('Back to Pictures'));

        expect(await screen.findByLabelText('Browse Pictures, Empty folder')).toBeTruthy();
        expect(screen.queryByLabelText('Play Pictures')).toBeNull();

        (global.fetch as jest.Mock).mockClear();
        await fireEvent.press(screen.getByLabelText('Play Music'));

        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(global.fetch).toHaveBeenCalledWith('http://azsound.home.spengler.berlin:8000/api/control/devices/192.168.1.187/library/play', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({account: '4d696e69-444c-164e-9d41-50c7bfbaf54a/0', location: '1', type: 'dir', name: 'Music'})
        });
        expect(mockBack).toHaveBeenCalled();
    });

    it('restores the last browse location when reopened', async () => {
        (AsyncStorage.getItem as jest.Mock).mockImplementation((key: string) => Promise.resolve(
            key.startsWith('aftertouch.library.state.') ? savedMusicState : 'http://azsound.home.spengler.berlin:8000'
        ));

        const screen = await renderLibrary();

        expect(await screen.findByText('Album')).toBeTruthy();
        expect(screen.getByLabelText('Back to Music')).toBeTruthy();
        expect(global.fetch).toHaveBeenCalledWith('http://azsound.home.spengler.berlin:8000/api/control/devices/192.168.1.187/library/browse?account=4d696e69-444c-164e-9d41-50c7bfbaf54a%2F0&location=1&type=dir', undefined);

        await fireEvent.press(screen.getByLabelText('Play folder Music'));

        expect(global.fetch).toHaveBeenLastCalledWith('http://azsound.home.spengler.berlin:8000/api/control/devices/192.168.1.187/library/play', expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({account: '4d696e69-444c-164e-9d41-50c7bfbaf54a/0', location: '1', type: 'dir', name: 'Music'})
        }));
        expect(mockBack).toHaveBeenCalled();
    });

    it('restores cached folder playback before browsing finishes and updates it with fresh contents', async () => {
        const source = 'http://azsound.home.spengler.berlin:8000';
        const cacheKey = 'aftertouch.library.contents.' + source + '/api/control/devices/192.168.1.187/library';
        const {path} = JSON.parse(savedMusicState) as {path: string};
        let cachedContents: string | null = null;
        jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
            if (key === cacheKey) return cachedContents;
            if (key === 'aftertouch.library.state.192.168.1.187') return savedMusicState;
            return key === 'aftertouch.source' ? source : null;
        });
        jest.mocked(AsyncStorage.mergeItem).mockImplementationOnce(async (_key, value) => {
            cachedContents = value;
        });

        const firstVisit = await renderLibrary();
        expect(await firstVisit.findByLabelText('Play folder Music')).toBeEnabled();
        expect(AsyncStorage.mergeItem).toHaveBeenCalledWith(cacheKey, JSON.stringify({[path]: 'tracks'}));
        await firstVisit.unmount();

        let finishRefresh!: (response: {ok: boolean; text: () => Promise<string>}) => void;
        const refresh = new Promise((resolve: typeof finishRefresh) => { finishRefresh = resolve; });
        jest.mocked(global.fetch).mockImplementationOnce(() => refresh as Promise<Response>);

        const reopened = await renderLibrary();
        expect(await reopened.findByLabelText('Play folder Music')).toBeDisabled();

        finishRefresh({ok: true, text: async () => JSON.stringify({success: true, data: {entries: []}})});
        expect(await reopened.findByText('Empty folder')).toBeTruthy();
        expect(reopened.queryByLabelText('Play folder Music')).toBeNull();
        expect(AsyncStorage.mergeItem).toHaveBeenLastCalledWith(cacheKey, JSON.stringify({[path]: 'empty'}));
    });

    it('returns to the device screen from the header title', async () => {
        const screen = await renderLibrary();

        await screen.findByText('TomsArcher');
        await fireEvent.press(screen.getByLabelText('Back to EZ SoundTouch'));

        expect(mockBack).toHaveBeenCalled();
    });
});
