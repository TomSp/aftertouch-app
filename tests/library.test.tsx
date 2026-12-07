import fs from 'node:fs';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {act, fireEvent, render, waitFor} from '@testing-library/react-native';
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
        global.fetch = jest.fn().mockImplementation(async (uri: string, options?: RequestInit) => {
            if (options?.signal) throw new Error('No background response configured');
            return {
                ok: true,
                text: async () => uri.includes('location=1&type=dir') ? musicBrowseResponse : uri.includes('/api/control/devices/192.168.1.187/library/browse') ? rootBrowseResponse : mediaServersResponse
            };
        });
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
        await fireEvent.press(await screen.findByRole('button', {name: 'Back'}));

        expect(await screen.findByLabelText('Browse Music')).toBeTruthy();
        expect(screen.queryByText('Contains tracks')).toBeNull();
        expect(screen.getByText('♪', {includeHiddenElements: true})).toBeTruthy();
        expect(screen.getByLabelText('Play Music')).toBeTruthy();

        await fireEvent.press(screen.getByLabelText('Browse Browse Folders'));
        await fireEvent.press(await screen.findByRole('button', {name: 'Back'}));

        expect(await screen.findByLabelText('Browse Browse Folders')).toBeTruthy();
        expect(screen.queryByText('Subfolders only')).toBeNull();
        expect(screen.queryByLabelText('Play Browse Folders')).toBeNull();

        (global.fetch as jest.Mock).mockResolvedValueOnce({
            ok: true,
            text: async () => JSON.stringify({success: true, data: {entries: []}})
        });
        await fireEvent.press(screen.getByLabelText('Browse Pictures'));
        expect(await screen.findByText('Empty folder')).toBeTruthy();
        await fireEvent.press(screen.getByRole('button', {name: 'Back'}));

        expect(await screen.findByLabelText('Browse Pictures, Empty folder')).toBeTruthy();
        expect(screen.queryByLabelText('Play Pictures')).toBeNull();

        (global.fetch as jest.Mock).mockClear();
        await fireEvent.press(screen.getByLabelText('Play Music'));

        expect(jest.mocked(global.fetch).mock.calls.filter(([, options]) => !options?.signal)).toHaveLength(1);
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
        expect(screen.getByRole('button', {name: 'Back'})).toBeTruthy();
        expect(global.fetch).toHaveBeenCalledWith('http://azsound.home.spengler.berlin:8000/api/control/devices/192.168.1.187/library/browse?account=4d696e69-444c-164e-9d41-50c7bfbaf54a%2F0&location=1&type=dir', undefined);

        await fireEvent.press(screen.getByLabelText('Play folder Music'));

        expect(global.fetch).toHaveBeenCalledWith('http://azsound.home.spengler.berlin:8000/api/control/devices/192.168.1.187/library/play', expect.objectContaining({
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
        expect(JSON.parse(cachedContents!)).toEqual({[path]: {contents: 'tracks', checkedAt: expect.any(Number)}});
        await firstVisit.unmount();

        let finishRefresh!: (response: {ok: boolean; text: () => Promise<string>}) => void;
        const refresh = new Promise((resolve: typeof finishRefresh) => { finishRefresh = resolve; });
        jest.mocked(global.fetch).mockImplementationOnce(() => refresh as Promise<Response>);

        const reopened = await renderLibrary();
        expect(await reopened.findByLabelText('Play folder Music')).toBeDisabled();

        finishRefresh({ok: true, text: async () => JSON.stringify({success: true, data: {entries: []}})});
        expect(await reopened.findByText('Empty folder')).toBeTruthy();
        expect(reopened.queryByLabelText('Play folder Music')).toBeNull();
        const [storedKey, storedValue] = jest.mocked(AsyncStorage.mergeItem).mock.lastCall!;
        expect(storedKey).toBe(cacheKey);
        expect(JSON.parse(storedValue)).toEqual({[path]: {contents: 'empty', checkedAt: expect.any(Number)}});
    });

    it('checks listed folders in pairs and saves playable results without navigating into them', async () => {
        const foregroundFetch = jest.mocked(global.fetch).getMockImplementation()!;
        const probes: Array<{url: string; finish: (payload: string) => void}> = [];
        jest.mocked(global.fetch).mockImplementation((url, options) => {
            if (!options?.signal) return foregroundFetch(url, options);
            return new Promise((resolve) => {
                probes.push({url: String(url), finish: (payload) => resolve({ok: true, text: async () => payload} as Response)});
            });
        });

        const screen = await renderLibrary();
        await fireEvent.press(await screen.findByLabelText('Browse TomsArcher'));
        expect(await screen.findByLabelText('Browse Music')).toBeEnabled();
        expect(screen.queryByLabelText('Play Music')).toBeNull();
        expect(probes).toHaveLength(2);
        const music = probes.find(({url}) => url.includes('location=1&type=dir'))!;

        await act(() => music.finish(musicBrowseResponse));

        expect(screen.getByLabelText('Play Music')).toBeEnabled();
        expect(screen.queryByText('Album')).toBeNull();
        expect(probes).toHaveLength(3);
        expect(probes.some(({url}) => url.includes('location=1%24'))).toBe(false);
        const [, storedValue] = jest.mocked(AsyncStorage.mergeItem).mock.lastCall!;
        expect(JSON.parse(storedValue)).toEqual({
            ['/browse' + new URL(music.url).search]: {contents: 'tracks', checkedAt: expect.any(Number)}
        });
    });

    it('reuses fresh classifications and preserves cached playback when a refresh fails', async () => {
        const {path: musicPath, breadcrumbs} = JSON.parse(savedMusicState) as {path: string; breadcrumbs: Array<{path: string}>};
        const picturesPath = musicPath.replace('location=1', 'location=3');
        const videoPath = musicPath.replace('location=1', 'location=2');
        const now = Date.now();
        const hourMs = 60 * 60 * 1000;
        const originalGetItem = jest.mocked(AsyncStorage.getItem).getMockImplementation()!;
        jest.mocked(AsyncStorage.getItem).mockImplementation((key) => {
            if (key.startsWith('aftertouch.library.state.')) {
                return Promise.resolve(JSON.stringify({path: breadcrumbs[1].path, breadcrumbs: breadcrumbs.slice(0, 1)}));
            }
            if (key.startsWith('aftertouch.library.contents.')) {
                return Promise.resolve(JSON.stringify({
                    [musicPath]: 'tracks',
                    [picturesPath]: {contents: 'empty', checkedAt: now - 23 * hourMs},
                    [videoPath]: {contents: 'other', checkedAt: now - 24 * hourMs}
                }));
            }
            return originalGetItem(key);
        });

        const screen = await renderLibrary();
        expect(await screen.findByLabelText('Play Music')).toBeEnabled();
        expect(screen.getByLabelText('Browse Pictures, Empty folder')).toBeEnabled();
        const probesFor = (path: string) => jest.mocked(global.fetch).mock.calls.some(([url, options]) =>
            options?.signal && String(url).endsWith(path));
        expect(probesFor(musicPath)).toBe(true);
        await waitFor(() => expect(probesFor(videoPath)).toBe(true));
        expect(probesFor(picturesPath)).toBe(false);
        expect(screen.getByLabelText('Play Music')).toBeEnabled();
        expect(screen.queryByText('No background response configured')).toBeNull();
    });

    it('filters the current folder by search and clears the filter when navigating', async () => {
        const screen = await renderLibrary();
        await fireEvent.press(await screen.findByLabelText('Browse TomsArcher'));
        await screen.findByLabelText('Browse Music');

        const searchField = screen.getByLabelText('Library search');
        const searchButton = screen.getByRole('button', {name: 'Search Library'});
        expect(searchButton).toBeDisabled();
        await fireEvent.changeText(searchField, '  MUSIC  ');
        await fireEvent.press(searchButton);
        expect(screen.getByLabelText('Browse Music')).toBeEnabled();
        expect(screen.queryByLabelText('Browse Pictures')).toBeNull();
        expect(screen.getByRole('button', {name: 'Back'})).toBeEnabled();

        await fireEvent.changeText(searchField, 'No such folder');
        await fireEvent(searchField, 'submitEditing');
        expect(screen.getByText('No matching entries.')).toBeTruthy();
        await fireEvent.changeText(searchField, '');
        expect(screen.getByLabelText('Browse Pictures')).toBeEnabled();

        await fireEvent.changeText(searchField, 'Music');
        await fireEvent.press(searchButton);
        await fireEvent.press(screen.getByLabelText('Browse Music'));
        expect(await screen.findByText('Album')).toBeTruthy();
        expect(screen.getByLabelText('Library search')).toHaveProp('value', '');
    });

    it('shows Back only below the media server list and returns to the device from the header', async () => {
        const screen = await renderLibrary();

        const server = await screen.findByLabelText('Browse TomsArcher');
        expect(screen.queryByRole('button', {name: 'Back'})).toBeNull();
        await fireEvent.press(server);
        await screen.findByLabelText('Browse Music');
        await fireEvent.press(screen.getByRole('button', {name: 'Back'}));
        await screen.findByLabelText('Browse TomsArcher');
        expect(screen.queryByRole('button', {name: 'Back'})).toBeNull();
        await fireEvent.press(screen.getByLabelText('Back to EZ SoundTouch'));

        expect(mockBack).toHaveBeenCalled();
    });
});
