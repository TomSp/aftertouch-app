import fs from 'node:fs';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {act, fireEvent, render, waitFor, within} from '@testing-library/react-native';
import {SafeAreaProvider} from 'react-native-safe-area-context';
import LibraryScreen from '../src/app/library';

const mediaServersResponse = fs.readFileSync('test-data/list-media-servers.xml', 'utf8');
const rootBrowseResponse = fs.readFileSync('test-data/library-root-browse.json', 'utf8');
const musicBrowseResponse = fs.readFileSync('test-data/library-music-browse.json', 'utf8');
const mockBack = jest.fn();
let mockDeviceIp = '192.168.1.187';
const sharedCoverKey = 'aftertouch.library.covers';
const savedMusicState = JSON.stringify({path: '/browse?account=4d696e69-444c-164e-9d41-50c7bfbaf54a%2F0&location=1&type=dir', breadcrumbs: [{path: '', name: 'TomsArcher'}, {path: '/browse?account=4d696e69-444c-164e-9d41-50c7bfbaf54a%2F0', name: 'Music'}]});

jest.mock('@react-native-async-storage/async-storage', () => ({
    getItem: jest.fn().mockResolvedValue('http://azsound.home.spengler.berlin:8000'),
    setItem: jest.fn().mockResolvedValue(undefined),
    mergeItem: jest.fn().mockResolvedValue(undefined),
    removeItem: jest.fn().mockResolvedValue(undefined),
    getAllKeys: jest.fn().mockResolvedValue([]),
    multiGet: jest.fn().mockResolvedValue([])
}));

jest.mock('expo-router', () => ({
    Stack: {Screen: ({options}: {options?: {headerTitle?: () => React.ReactNode}}) => options?.headerTitle?.() ?? null},
    useLocalSearchParams: () => ({ip_address: mockDeviceIp, name: 'EZ SoundTouch'}),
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
        mockDeviceIp = '192.168.1.187';
        jest.spyOn(console, 'info').mockImplementation(() => undefined);
        (AsyncStorage.getItem as jest.Mock).mockImplementation((key: string) => Promise.resolve(key.startsWith('aftertouch.library.state.') || key === 'aftertouch.library.root' ? null : 'http://azsound.home.spengler.berlin:8000'));
        jest.mocked(AsyncStorage.mergeItem).mockResolvedValue(undefined);
        jest.mocked(AsyncStorage.getAllKeys).mockResolvedValue([]);
        jest.mocked(AsyncStorage.multiGet).mockResolvedValue([]);
        global.fetch = jest.fn().mockImplementation(async (uri: string, options?: RequestInit) => {
            if (options?.signal) throw new Error('No background response configured');
            return {
                ok: true,
                text: async () => uri.includes('location=1&type=dir') ? musicBrowseResponse : uri.includes('/api/control/devices/192.168.1.187/library/browse') ? rootBrowseResponse : mediaServersResponse
            };
        });
    });

    afterEach(() => {
        jest.mocked(console.info).mockRestore();
    });

    it.each([
        {
            folder: 'Abba/Gold - Greatest Hits',
            releaseId: 'bd799a63-d408-4c9e-b0d9-20302a94d6a1',
            title: 'Gold: Greatest Hits',
            query: 'artist:"Abba" AND release:"Gold Greatest Hits" AND format:CD'
        },
        {
            folder: 'U2/18 Singles',
            releaseId: '9a82631a-6fd9-4159-8b3c-505cfb20fb65',
            title: 'U218 Singles',
            query: 'artist:"U2" AND release:("18 Singles" OR "U218 Singles") AND format:CD'
        }
    ])('searches for the $folder cover and restores it on a different device', async ({folder, releaseId, title, query}) => {
        const [artist, album] = folder.split('/');
        const path = JSON.parse(savedMusicState).path as string;
        const state = JSON.stringify({path, breadcrumbs: [
            {path: '', name: 'Media Server'},
            {path: '/browse?account=server%2F0', name: artist},
            {path: '/browse?account=server%2F0&location=artist&type=dir', name: album}
        ]});
        const coverUrl = 'https://coverartarchive.org/release/' + releaseId + '/front-250';
        const searchResponse = {releases: [
            {id: '76df3287-6cda-33eb-8e9a-044b5e15ffdd', title: 'CD with missing artwork'},
            {id: releaseId, title},
            {id: '1dc4c347-a1db-32aa-b14f-bc9cc507b843', title: 'The Reissue'}
        ]};
        let savedCovers = JSON.stringify({[path]: {checkedAt: Date.now()}});
        jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
            if (key === sharedCoverKey) return savedCovers;
            if (key.startsWith('aftertouch.library.state.')) return state;
            if (key === 'aftertouch.source') return 'http://azsound.home.spengler.berlin:8000';
            return null;
        });
        jest.mocked(AsyncStorage.mergeItem).mockImplementation(async (key, value) => {
            if (key === sharedCoverKey) savedCovers = value;
        });
        jest.mocked(global.fetch).mockImplementation(async (input, options) => {
            const url = String(input);
            if (url.startsWith('https://musicbrainz.org/ws/2/release/?')) {
                return Response.json(searchResponse);
            }
            if (options?.signal) throw new Error('No background response configured');
            const entries = [{
                sourceAccount: 'server/0', location: 'track', type: 'track', name: 'Track One', playable: true
            }];
            return {
                ok: true,
                text: async () => url.endsWith(path) ? JSON.stringify({data: {entries}}) : rootBrowseResponse
            } as Response;
        });

        const screen = await renderLibrary();
        await fireEvent.press(await screen.findByRole('button', {name: 'Find cover art'}));
        expect(screen.getByLabelText('Album title')).toHaveProp('value', album.replace(' - ', ' '));
        expect(screen.getByLabelText('Album artist')).toHaveProp('value', artist);
        expect(jest.mocked(global.fetch).mock.calls.some(([url]) => String(url).startsWith('https://musicbrainz.org/'))).toBe(false);
        expect(screen.getByRole('button', {name: 'Search MusicBrainz'})).toBeEnabled();
        await fireEvent.changeText(screen.getByLabelText('Album title'), album);
        await fireEvent.press(screen.getByRole('button', {name: 'Search MusicBrainz'}));

        const missingCover = await screen.findByLabelText('Front cover for CD with missing artwork', {}, {timeout: 3000});
        expect(screen.queryByLabelText('Front cover for ' + title)).toBeNull();
        await fireEvent(missingCover, 'error');
        const cover = await screen.findByLabelText('Front cover for ' + title);
        expect(cover).toHaveProp('source', {uri: coverUrl});
        expect(console.info).toHaveBeenCalledWith(
            expect.stringMatching(/MusicBrainz #\d+ GET https:\/\/musicbrainz\.org\/ws\/2\/release\/$/)
        );
        expect(console.info).toHaveBeenCalledWith(expect.stringContaining('HTTP 200'), {
            contentType: 'application/json', retryAfter: null
        });
        expect(console.info).toHaveBeenCalledWith(expect.stringContaining('response body'), JSON.stringify(searchResponse).slice(0, 80));
        const call = jest.mocked(global.fetch).mock.calls.find(([url]) => String(url).startsWith('https://musicbrainz.org/'));
        expect(new URL(String(call?.[0])).searchParams.get('query')).toBe(query);
        expect(call?.[1]?.headers).toEqual({'User-Agent': expect.stringContaining('Aftertouch/')});
        expect(screen.queryByLabelText('Front cover for The Reissue')).toBeNull();
        await fireEvent(cover, 'load');
        await fireEvent.press(screen.getByRole('button', {name: 'Use cover for ' + title}));
        expect(AsyncStorage.mergeItem).toHaveBeenCalledWith(sharedCoverKey, JSON.stringify({[path]: releaseId}));
        expect(await screen.findByLabelText('Folder cover art')).toHaveProp('source', {uri: coverUrl});
        await screen.unmount();

        mockDeviceIp = '192.168.1.188';
        const reopened = await renderLibrary();
        expect(await reopened.findByLabelText('Folder cover art')).toHaveProp('source', {uri: coverUrl});
        await fireEvent.press(reopened.getByRole('button', {name: 'Back'}));
        expect(await reopened.findByLabelText('Cover art for Music')).toHaveProp('source', {uri: coverUrl});
        expect(within(reopened.getByLabelText('Browse Music')).queryByText('♪', {includeHiddenElements: true})).toBeNull();
        expect(reopened.getByLabelText('Play Music')).toBeEnabled();
    });

    it('imports covers and recent misses from previous device caches', async () => {
        const {path} = JSON.parse(savedMusicState) as {path: string};
        const otherPath = path.replace('location=1', 'location=2');
        const releaseId = 'bd799a63-d408-4c9e-b0d9-20302a94d6a1';
        const oldDeviceKey = sharedCoverKey + '.http://source/api/control/devices/192.168.1.187/library';
        const secondDeviceKey = sharedCoverKey + '.http://source/api/control/devices/192.168.1.188/library';
        const checkedAt = Date.now();
        mockDeviceIp = '192.168.1.188';
        jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
            if (key === 'aftertouch.library.state.' + mockDeviceIp) return savedMusicState;
            return key === 'aftertouch.source' ? 'http://source' : null;
        });
        jest.mocked(AsyncStorage.getAllKeys).mockResolvedValue([secondDeviceKey, 'aftertouch.source', oldDeviceKey]);
        jest.mocked(AsyncStorage.multiGet).mockResolvedValue([
            [oldDeviceKey, JSON.stringify({[path]: releaseId, [otherPath]: {checkedAt: checkedAt - 1000}})],
            [secondDeviceKey, JSON.stringify({[path]: {checkedAt}, [otherPath]: {checkedAt}})]
        ]);

        const screen = await renderLibrary();
        expect(await screen.findByLabelText('Folder cover art')).toHaveProp('source', {
            uri: 'https://coverartarchive.org/release/' + releaseId + '/front-250'
        });
        expect(AsyncStorage.multiGet).toHaveBeenCalledWith([oldDeviceKey, secondDeviceKey]);
        expect(AsyncStorage.setItem).toHaveBeenCalledWith(
            sharedCoverKey, JSON.stringify({[path]: releaseId, [otherPath]: {checkedAt}})
        );
    });

    it('sets the first available cover for a listed album and keeps server artwork', async () => {
        const {path, breadcrumbs} = JSON.parse(savedMusicState) as {path: string; breadcrumbs: {path: string; name: string}[]};
        const state = JSON.stringify({path, breadcrumbs: [breadcrumbs[0], {...breadcrumbs[1], name: 'Abba'}]});
        const account = 'server/0';
        const albumPath = '/browse?account=server%2F0&location=gold&type=dir';
        const title = 'Gold - Greatest Hits';
        const releaseId = 'bd799a63-d408-4c9e-b0d9-20302a94d6a1';
        const coverUrl = 'https://coverartarchive.org/release/' + releaseId + '/front-250';
        const serverImage = 'http://server/cover.jpg';
        jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
            if (key.startsWith('aftertouch.library.state.')) return state;
            return key === 'aftertouch.source' ? 'http://azsound.home.spengler.berlin:8000' : null;
        });
        jest.mocked(global.fetch).mockImplementation(async (input, options) => {
            const url = String(input);
            if (url.startsWith('https://musicbrainz.org/')) {
                expect(new URL(url).searchParams.get('query')).toBe('artist:"Abba" AND release:"Gold Greatest Hits" AND format:CD');
                return Response.json({releases: [
                    {id: '52cdc6f2-5942-430b-aff9-4c3496e1f893', title},
                    {id: releaseId, title},
                    {id: '159d12a8-f7d2-371e-9482-606d50b968ff', title}
                ]});
            }
            if (url.startsWith('https://coverartarchive.org/')) {
                expect(options?.method).toBe('HEAD');
                return url === coverUrl
                    ? new Response(null, {headers: {'content-type': 'image/jpeg'}})
                    : new Response(null, {status: 404});
            }
            const entries = url.endsWith(path) ? [
                {name: title, sourceAccount: account, location: 'gold', type: 'dir', isDir: true},
                {name: 'With server art', sourceAccount: account, location: 'server-art', type: 'dir', isDir: true, imageUrl: serverImage}
            ] : [{name: 'Track One', sourceAccount: account, location: 'track', type: 'track', playable: true}];
            return Response.json({data: {entries}});
        });

        const screen = await renderLibrary();
        expect(await screen.findByLabelText('Cover art for ' + title, {}, {timeout: 3000})).toHaveProp('source', {uri: coverUrl});
        expect(screen.getByLabelText('Cover art for With server art')).toHaveProp('source', {uri: serverImage});
        expect(screen.getByLabelText('Play ' + title)).toBeEnabled();
        const requests = jest.mocked(global.fetch).mock.calls.map(([url]) => String(url));
        expect(requests.filter((url) => url.startsWith('https://coverartarchive.org/'))).toEqual([
            'https://coverartarchive.org/release/52cdc6f2-5942-430b-aff9-4c3496e1f893/front-250', coverUrl
        ]);
        expect(requests.filter((url) => url.startsWith('https://musicbrainz.org/'))).toHaveLength(1);
        expect(AsyncStorage.mergeItem).toHaveBeenCalledWith(sharedCoverKey, JSON.stringify({[albumPath]: releaseId}));
    });

    it('caches a miss for 24 hours and retries after expiry without caching a request failure', async () => {
        const {path} = JSON.parse(savedMusicState) as {path: string};
        const hour = 60 * 60 * 1000;
        const firstSearchAt = Date.now();
        const now = jest.spyOn(Date, 'now').mockReturnValue(firstSearchAt);
        let savedCovers: string | null = null;
        jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
            if (key === sharedCoverKey) return savedCovers;
            if (key.startsWith('aftertouch.library.state.')) return savedMusicState;
            return key === 'aftertouch.source' ? 'http://azsound.home.spengler.berlin:8000' : null;
        });
        jest.mocked(AsyncStorage.mergeItem).mockImplementation(async (key, value) => {
            if (key === sharedCoverKey) savedCovers = value;
        });
        const busyResponse = 'MusicBrainz is busy. '.repeat(5);
        const searchResults = jest.fn()
            .mockImplementationOnce(() => Response.json({releases: []}))
            .mockImplementation(() => new Response(busyResponse, {
                status: 503, headers: {'content-type': 'text/plain', 'retry-after': '5'}
            }));
        jest.mocked(global.fetch).mockImplementation(async (input) => {
            if (String(input).startsWith('https://musicbrainz.org/')) return searchResults();
            return Response.json({data: {entries: [
                {name: 'Track One', sourceAccount: 'server/0', location: 'track', type: 'track', playable: true}
            ]}});
        });

        try {
            const screen = await renderLibrary();
            const miss = JSON.stringify({[path]: {checkedAt: firstSearchAt}});
            await waitFor(() => expect(savedCovers).toBe(miss), {timeout: 3000});
            expect(screen.queryByLabelText('Folder cover art')).toBeNull();
            await screen.unmount();

            now.mockReturnValue(firstSearchAt + 24 * hour - 1);
            mockDeviceIp = '192.168.1.188';
            const reopened = await renderLibrary();
            expect(await reopened.findByRole('button', {name: 'Find cover art'})).toBeEnabled();
            expect(searchResults).toHaveBeenCalledTimes(1);
            await reopened.unmount();

            now.mockReturnValue(firstSearchAt + 24 * hour);
            const expired = await renderLibrary();
            await waitFor(() => expect(searchResults).toHaveBeenCalledTimes(2), {timeout: 3000});
            expect(savedCovers).toBe(miss);
            expect(expired.queryByLabelText('Folder cover art')).toBeNull();
            expect(console.info).toHaveBeenCalledWith(expect.stringContaining('HTTP 503'), {
                contentType: 'text/plain', retryAfter: '5'
            });
            await waitFor(() => expect(console.info).toHaveBeenCalledWith(
                expect.stringContaining('response body'), busyResponse
            ));
            await fireEvent.press(expired.getByRole('button', {name: 'Find cover art'}));
            await fireEvent.press(expired.getByRole('button', {name: 'Search MusicBrainz'}));
            expect(await expired.findByText('MusicBrainz search failed (HTTP 503). Try again in a moment.', {}, {timeout: 3000})).toBeTruthy();
        } finally {
            now.mockRestore();
        }
    });

    it.each([false, true])('uses the parent folder as cover search artist (configured root: %s)', async (configuredRoot) => {
        jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
            if (configuredRoot && key === 'aftertouch.library.root') return JSON.stringify({path: JSON.parse(savedMusicState).path, name: 'My — Música!'});
            if (!configuredRoot && key.startsWith('aftertouch.library.state.')) return savedMusicState;
            if (key === 'aftertouch.source') return 'http://azsound.home.spengler.berlin:8000';
            return null;
        });
        const browse = global.fetch;
        const albumResponse = JSON.stringify({data: {entries: [{
            sourceAccount: 'server/0', location: 'track', type: 'track', name: 'Track One', playable: true,
            album: 'Été: Live - 2024!', albumArtist: 'Tagged Artist'
        }]}});
        global.fetch = jest.fn().mockImplementation((input, options) => {
            if (String(input).includes('location=1%247&type=dir')) {
                return Promise.resolve({ok: true, text: async () => albumResponse});
            }
            return browse(input, options);
        });
        const screen = await renderLibrary();
        await fireEvent.press(await screen.findByRole('button', {name: 'Find cover art'}));
        expect(screen.getByLabelText('Album title')).toHaveProp('value', configuredRoot ? 'My Música' : 'Music');
        expect(screen.getByLabelText('Album artist')).toHaveProp('value', '');
        await fireEvent.press(screen.getByRole('button', {name: 'Close'}));

        await fireEvent.press(screen.getByLabelText('Browse Album'));
        await fireEvent.press(await screen.findByRole('button', {name: 'Find cover art'}));
        expect(screen.getByLabelText('Album title')).toHaveProp('value', 'Été Live 2024');
        expect(screen.getByLabelText('Album artist')).toHaveProp('value', configuredRoot ? 'My Música' : 'Music');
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
            if (String(url).startsWith('https://musicbrainz.org/')) return foregroundFetch(url, options);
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
