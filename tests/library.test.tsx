import fs from 'node:fs';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {act, fireEvent, waitFor, within} from '@testing-library/react-native';
import {File, type PickSingleFileOptions, type PickSingleFileResult} from 'expo-file-system';
import {fetch as fetchWithoutRedirect} from 'expo/fetch';
import {clearSharedPayloads, getSharedPayloads} from 'expo-sharing';
import {Alert, Image, Linking, Platform} from 'react-native';
import {redirectSystemPath} from '../src/app/+native-intent';
import FavoritesScreen from '../src/app/favorites';
import LibraryScreen from '../src/app/library';
import {deviceViewports, renderOnDevice} from './deviceViewports';

const mediaServersResponse = fs.readFileSync('test-data/list-media-servers.xml', 'utf8');
const rootBrowseResponse = fs.readFileSync('test-data/library-root-browse.json', 'utf8');
const musicBrowseResponse = fs.readFileSync('test-data/library-music-browse.json', 'utf8');
const mockBack = jest.fn();
const mockDismissTo = jest.fn();
const mockPush = jest.fn();
const mockFollowLink = jest.fn();
let mockFavoritePath: string | undefined;
let mockDeviceIp = '192.168.1.187';
let mockSharedCoverId: string | undefined;
const sharedCoverKey = 'aftertouch.library.covers';
const amazonTargetKey = 'aftertouch.library.amazonCoverTarget';
const mockCoverFiles = new Set<string>();
const savedMusicState = JSON.stringify({path: '/browse?account=4d696e69-444c-164e-9d41-50c7bfbaf54a%2F0&location=1&type=dir', breadcrumbs: [{path: '', name: 'TomsArcher'}, {path: '/browse?account=4d696e69-444c-164e-9d41-50c7bfbaf54a%2F0', name: 'Music'}]});

jest.mock('@react-native-async-storage/async-storage', () => ({
    getItem: jest.fn().mockResolvedValue('http://azsound.home.spengler.berlin:8000'),
    setItem: jest.fn().mockResolvedValue(undefined),
    mergeItem: jest.fn().mockResolvedValue(undefined),
    removeItem: jest.fn().mockResolvedValue(undefined),
    getAllKeys: jest.fn().mockResolvedValue([]),
    multiGet: jest.fn().mockResolvedValue([])
}));

jest.mock('expo-file-system', () => ({
    Paths: {document: {uri: 'file:///documents'}},
    Directory: jest.fn((parent, name) => ({uri: parent.uri + '/' + name, create: jest.fn()})),
    File: Object.assign(jest.fn((parent, ...segments) => {
        const uri = [parent.uri, ...segments].join('/');
        return {uri, get exists() { return mockCoverFiles.has(uri); }, delete: () => mockCoverFiles.delete(uri)};
    }), {pickFileAsync: jest.fn()})
}));

jest.mock('expo/fetch', () => ({fetch: jest.fn()}));
jest.mock('expo-sharing', () => ({clearSharedPayloads: jest.fn(), getSharedPayloads: jest.fn()}));

jest.mock('expo-router', () => {
    const {Text} = jest.requireActual('react-native');
    return {
        Link: ({children, href, dismissTo}: {children: React.ReactNode; href: string; dismissTo?: boolean}) => (
            <Text role="link" onPress={() => mockFollowLink(href, dismissTo)}>{children}</Text>
        ),
        Stack: {Screen: ({options}: {options?: {headerTitle?: () => React.ReactNode}}) => options?.headerTitle?.() ?? null},
        useLocalSearchParams: () => ({ip_address: mockDeviceIp, name: 'EZ SoundTouch', shared_cover: mockSharedCoverId, favorite: mockFavoritePath}),
        useFocusEffect: (callback: React.EffectCallback) => jest.requireActual('react').useEffect(callback, [callback]),
        useRouter: () => ({back: mockBack, dismissTo: mockDismissTo, push: mockPush})
    };
});

describe.each(deviceViewports)('LibraryScreen on $name', ({metrics}) => {
    const renderLibrary = () => renderOnDevice(<LibraryScreen/>, metrics);

    beforeEach(() => {
        jest.clearAllMocks();
        mockDeviceIp = '192.168.1.187';
        mockSharedCoverId = undefined;
        mockFavoritePath = undefined;
        mockCoverFiles.clear();
        jest.mocked(getSharedPayloads).mockReturnValue([]);
        jest.spyOn(console, 'info').mockImplementation(() => undefined);
        (AsyncStorage.getItem as jest.Mock).mockImplementation((key: string) => Promise.resolve(key.startsWith('aftertouch.library.state.') || key === 'aftertouch.library.root' ? null : 'http://azsound.home.spengler.berlin:8000'));
        jest.mocked(AsyncStorage.mergeItem).mockResolvedValue(undefined);
        jest.mocked(AsyncStorage.setItem).mockReset().mockResolvedValue(undefined);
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
            query: 'artist:"Abba" AND release:"Gold Greatest Hits" AND format:CD',
            amazonKeywords: 'Abba Gold Greatest Hits Audio-CD'
        },
        {
            folder: 'U2/18 Singles',
            releaseId: '9a82631a-6fd9-4159-8b3c-505cfb20fb65',
            title: 'U218 Singles',
            query: 'artist:"U2" AND release:("18 Singles" OR "U218 Singles") AND format:CD',
            amazonKeywords: 'U2 18 Singles Audio-CD'
        }
    ])('searches for the $folder cover and restores it on a different device', async ({folder, releaseId, title, query, amazonKeywords}) => {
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
        const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
        try {
            await fireEvent.press(screen.getByRole('button', {name: 'Search Amazon.de for Audio CDs'}));
            const amazonUrl = new URL(openURL.mock.calls[0][0]);
            expect(amazonUrl.origin + amazonUrl.pathname).toBe('https://www.amazon.de/s');
            expect(amazonUrl.searchParams.get('i')).toBe('popular');
            expect(amazonUrl.searchParams.get('k')).toBe(amazonKeywords);
        } finally {
            openURL.mockRestore();
        }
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

    it.each(['product', 'short'])('finds and saves the CD cover from an Amazon %s link', async (kind) => {
        const {path} = JSON.parse(savedMusicState) as {path: string};
        const asin = 'B000JJRINY';
        const product = 'https://www.amazon.de/U218-Singles/dp/' + asin + '?tag=example';
        const short = 'https://amzn.eu/d/ExampleCode';
        const coverUrl = 'https://m.media-amazon.com/images/I/U2-example.jpg';
        jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
            if (key === sharedCoverKey) return JSON.stringify({[path]: {checkedAt: Date.now()}});
            if (key.startsWith('aftertouch.library.state.')) return savedMusicState;
            return key === 'aftertouch.source' ? 'http://azsound.home.spengler.berlin:8000' : null;
        });
        if (kind === 'short') {
            jest.mocked(fetchWithoutRedirect)
                .mockResolvedValueOnce({
                    status: 302, headers: new Headers({location: 'https://example.com/dp/' + asin})
                } as Awaited<ReturnType<typeof fetchWithoutRedirect>>)
                .mockResolvedValueOnce({
                    status: 302, headers: new Headers({location: product})
                } as Awaited<ReturnType<typeof fetchWithoutRedirect>>);
        }
        const html = '<meta property="og:image" content="https://m.media-amazon.com.example.com/images/I/fake.jpg">'
            + '<meta content="' + coverUrl + '" property="og:image">';
        jest.mocked(fetchWithoutRedirect).mockResolvedValueOnce(new Response(html) as Awaited<ReturnType<typeof fetchWithoutRedirect>>);

        const screen = await renderLibrary();
        await fireEvent.press(await screen.findByRole('button', {name: 'Find cover art'}));
        await fireEvent.changeText(screen.getByLabelText('Album title'), 'U218 Singles');
        await fireEvent.press(screen.getByRole('button', {name: 'Use Amazon share link'}));
        await fireEvent.changeText(screen.getByLabelText('Amazon share link'), 'U218 Singles\n' + (kind === 'short' ? short + '?tag=example' : product));
        const findCover = screen.getByRole('button', {name: 'Find cover from link'});
        await fireEvent.press(findCover);
        if (kind === 'short') {
            expect(await screen.findByText('Unable to open the short link. Paste the full Amazon.de product link.')).toBeTruthy();
            expect(fetchWithoutRedirect).toHaveBeenCalledTimes(1);
            await fireEvent.press(findCover);
            expect(fetchWithoutRedirect).toHaveBeenNthCalledWith(2, short, expect.objectContaining({
                method: 'GET', redirect: 'manual', credentials: 'omit'
            }));
        }

        const cover = await screen.findByLabelText('Front cover for U218 Singles', {}, {timeout: 3000});
        expect(cover).toHaveProp('source', {uri: coverUrl});
        expect(fetchWithoutRedirect).toHaveBeenLastCalledWith('https://www.amazon.de/dp/' + asin, expect.objectContaining({
            method: 'GET', redirect: 'manual', credentials: 'omit'
        }));
        expect(jest.mocked(global.fetch).mock.calls.some(([url]) => String(url).startsWith('https://musicbrainz.org/'))).toBe(false);
        await fireEvent(cover, 'load');
        await fireEvent.press(screen.getByRole('button', {name: 'Use cover for U218 Singles'}));
        expect(await screen.findByLabelText('Folder cover art')).toHaveProp('source', {uri: coverUrl});
    });

    it('keeps the picker open on cancellation and saves a chosen image for other playback devices', async () => {
        const {path} = JSON.parse(savedMusicState) as {path: string};
        let savedCovers = JSON.stringify({[path]: {checkedAt: Date.now()}});
        jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
            if (key === sharedCoverKey) return savedCovers;
            if (key.startsWith('aftertouch.library.state.')) return savedMusicState;
            return key === 'aftertouch.source' ? 'http://azsound.home.spengler.berlin:8000' : null;
        });
        jest.mocked(AsyncStorage.mergeItem).mockImplementation(async (key, value) => {
            if (key === sharedCoverKey) savedCovers = value;
        });
        const pickFile = File.pickFileAsync as unknown as jest.MockedFunction<(options: PickSingleFileOptions) => Promise<PickSingleFileResult>>;
        const copy = jest.fn(async (file: File) => { mockCoverFiles.add(file.uri); });
        pickFile.mockResolvedValueOnce({canceled: true, result: null})
            .mockResolvedValueOnce({canceled: false, result: {copy} as unknown as File});
        const getSize = jest.spyOn(Image, 'getSize').mockImplementation(async () => ({width: 500, height: 500}));

        try {
            const screen = await renderLibrary();
            await fireEvent.press(await screen.findByRole('button', {name: 'Find cover art'}));
            const album = screen.getByLabelText('Album title').props.value;
            const chooseImage = screen.getByRole('button', {name: 'Choose image from device'});
            await fireEvent.press(chooseImage);
            expect(chooseImage).toBeEnabled();
            expect(copy).not.toHaveBeenCalled();
            expect(AsyncStorage.mergeItem).not.toHaveBeenCalledWith(sharedCoverKey, expect.any(String));

            await fireEvent.press(chooseImage);
            const uri = copy.mock.calls[0][0].uri;
            expect(pickFile).toHaveBeenLastCalledWith({mimeTypes: 'image/*'});
            expect(uri).toMatch(/^file:\/\/\/documents\/library-covers\//);
            expect(getSize).toHaveBeenCalledWith(uri);
            const preview = await screen.findByLabelText('Front cover for ' + album);
            expect(preview).toHaveProp('source', {uri});
            expect(AsyncStorage.mergeItem).not.toHaveBeenCalledWith(sharedCoverKey, expect.any(String));
            await fireEvent(preview, 'load');
            await fireEvent.press(screen.getByRole('button', {name: 'Use cover for ' + album}));
            expect(savedCovers).toBe(JSON.stringify({[path]: 'local:' + uri.split('/').at(-1)}));
            expect(await screen.findByLabelText('Folder cover art')).toHaveProp('source', {uri});
            await screen.unmount();

            mockDeviceIp = '192.168.1.188';
            const reopened = await renderLibrary();
            expect(await reopened.findByLabelText('Folder cover art')).toHaveProp('source', {uri});
            expect(jest.mocked(global.fetch).mock.calls.some(([url]) => String(url).startsWith('https://musicbrainz.org/'))).toBe(false);
        } finally {
            getSize.mockRestore();
        }
    });

    it.each([200, 503])('previews and saves the Amazon cover for Alle meine Weihnachtslieder after an initial HTTP %i with no cover', async (firstStatus) => {
        const album = 'Alle meine Weihnachtslieder';
        const short = 'https://amzn.eu/d/0aaAZhyD';
        const product = 'https://www.amazon.de/dp/B08WTZR96Z';
        const redirectedPath = '/Alle-meine-Weihnachtslieder/dp/B08WTZR96Z';
        const redirectedProduct = 'https://www.amazon.de' + redirectedPath;
        const coverUrl = 'https://m.media-amazon.com/images/I/71FL-G2diRL._SL1092_.jpg';
        const thumbnail = 'https://m.media-amazon.com/images/I/51yCk+EtFVL._SX342_SY445_ML2_.jpg';
        const {path} = JSON.parse(savedMusicState) as {path: string};
        let savedCovers = JSON.stringify({[path]: {checkedAt: Date.now()}});
        jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
            if (key === sharedCoverKey) return savedCovers;
            if (key.startsWith('aftertouch.library.state.')) return savedMusicState;
            return key === 'aftertouch.source' ? 'http://azsound.home.spengler.berlin:8000' : null;
        });
        jest.mocked(AsyncStorage.mergeItem).mockImplementation(async (key, value) => {
            if (key === sharedCoverKey) savedCovers = value;
        });
        const html = '<img id="landingImage" src="' + thumbnail + '" data-old-hires="' + coverUrl + '">';
        jest.mocked(fetchWithoutRedirect)
            .mockResolvedValueOnce(new Response(null, {
                status: 301, headers: {location: product + '?bestFormat=true'}
            }) as Awaited<ReturnType<typeof fetchWithoutRedirect>>)
            .mockResolvedValueOnce(new Response(null, {
                status: 301, headers: {location: redirectedPath}
            }) as Awaited<ReturnType<typeof fetchWithoutRedirect>>)
            .mockResolvedValueOnce(new Response('<html></html>', {
                status: firstStatus
            }) as Awaited<ReturnType<typeof fetchWithoutRedirect>>)
            .mockResolvedValueOnce(new Response(html) as Awaited<ReturnType<typeof fetchWithoutRedirect>>);

        const screen = await renderLibrary();
        await fireEvent.press(await screen.findByRole('button', {name: 'Find cover art'}));
        await fireEvent.changeText(screen.getByLabelText('Album title'), album);
        await fireEvent.press(screen.getByRole('button', {name: 'Use Amazon share link'}));
        await fireEvent.changeText(screen.getByLabelText('Amazon share link'), short);
        await fireEvent.press(screen.getByRole('button', {name: 'Find cover from link'}));
        const preview = await screen.findByLabelText('Front cover for ' + album);
        expect(preview).toHaveProp('source', {uri: coverUrl});
        expect(fetchWithoutRedirect).toHaveBeenNthCalledWith(1, short, expect.objectContaining({method: 'GET', redirect: 'manual'}));
        expect(fetchWithoutRedirect).toHaveBeenNthCalledWith(2, product, expect.objectContaining({method: 'GET', redirect: 'manual'}));
        expect(fetchWithoutRedirect).toHaveBeenNthCalledWith(3, redirectedProduct, expect.objectContaining({method: 'GET', redirect: 'manual'}));
        expect(fetchWithoutRedirect).toHaveBeenNthCalledWith(4, redirectedProduct, expect.objectContaining({method: 'GET', redirect: 'manual'}));
        expect(jest.mocked(global.fetch).mock.calls.some(([url]) => String(url).startsWith('https://musicbrainz.org/'))).toBe(false);
        expect(AsyncStorage.mergeItem).not.toHaveBeenCalledWith(sharedCoverKey, expect.any(String));
        await fireEvent(preview, 'load');
        await fireEvent.press(screen.getByRole('button', {name: 'Use cover for ' + album}));
        expect(await screen.findByLabelText('Folder cover art')).toHaveProp('source', {uri: coverUrl});
        await screen.unmount();
        mockDeviceIp = '192.168.1.188';
        const reopened = await renderLibrary();
        expect(await reopened.findByLabelText('Folder cover art')).toHaveProp('source', {uri: coverUrl});
    });

    it.each(['running', 'restarted', 'remounted during lookup', 'restarted from a favorite'])('automatically previews an Android Amazon share when the app is %s', async (appState) => {
        const platform = jest.replaceProperty(Platform, 'OS', 'android');
        const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
        const {path, breadcrumbs} = JSON.parse(savedMusicState) as {path: string; breadcrumbs: {path: string; name: string}[]};
        const favoriteRoot = appState === 'restarted from a favorite' ? breadcrumbs[1].path : undefined;
        const restarting = appState === 'restarted' || !!favoriteRoot;
        mockFavoritePath = favoriteRoot;
        const album = 'Alle meine Weihnachtslieder';
        const short = 'https://amzn.eu/d/0aaAZhyD';
        const product = 'https://www.amazon.de/dp/B08WTZR96Z';
        const coverUrl = 'https://m.media-amazon.com/images/I/71FL-G2diRL._SL1092_.jpg';
        let target: string | null = null;
        const setItem = jest.mocked(AsyncStorage.setItem);

        try {
            setItem.mockImplementation(async (key, value) => {
                if (key === amazonTargetKey) target = value;
            });
            jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
                if (key === amazonTargetKey) return target;
                if (key === sharedCoverKey) return JSON.stringify({[path]: {checkedAt: Date.now()}});
                if (favoriteRoot && key.startsWith('aftertouch.library.favorites.')) {
                    return JSON.stringify([{path: favoriteRoot, name: 'TomsArcher', isDir: true, image: '', details: ''}]);
                }
                if (key.startsWith('aftertouch.library.state.')) return favoriteRoot ? null : savedMusicState;
                return key === 'aftertouch.source' ? 'http://azsound.home.spengler.berlin:8000' : null;
            });
            jest.mocked(getSharedPayloads).mockReturnValueOnce([{shareType: 'text', value: album + '\n' + short}]);
            if (appState === 'remounted during lookup') {
                jest.mocked(fetchWithoutRedirect).mockImplementationOnce(async (_url, options) => {
                    return new Promise((_resolve, reject) => {
                        options?.signal?.addEventListener('abort', () => reject(new Error('Activity closed')), {once: true});
                    });
                });
            }
            jest.mocked(fetchWithoutRedirect)
                .mockResolvedValueOnce(new Response(null, {
                    status: 301, headers: {location: product}
                }) as Awaited<ReturnType<typeof fetchWithoutRedirect>>)
                .mockResolvedValueOnce(new Response('<img id="landingImage" src="' + coverUrl + '">') as Awaited<ReturnType<typeof fetchWithoutRedirect>>);

            let screen = await renderLibrary();
            if (favoriteRoot) await fireEvent.press(await screen.findByLabelText('Browse Music'));
            await fireEvent.press(await screen.findByRole('button', {name: 'Find cover art'}));
            await fireEvent.changeText(screen.getByLabelText('Album title'), album);
            await fireEvent.press(screen.getByRole('button', {name: 'Search Amazon.de for Audio CDs'}));
            expect(openURL).toHaveBeenCalledWith(expect.stringContaining('Alle+meine+Weihnachtslieder+Audio-CD'));
            expect(JSON.parse(target ?? '{}')).toMatchObject({deviceId: mockDeviceIp, album, path});

            if (!restarting) {
                await act(async () => {
                    expect(await redirectSystemPath({path: 'aftertouch://expo-sharing', initial: false})).toBeNull();
                });
            }
            if (appState !== 'running') {
                if (appState === 'remounted during lookup') {
                    expect(await screen.findByLabelText('Searching for cover art')).toBeTruthy();
                    expect(JSON.parse(target ?? '{}')).toMatchObject({pendingLink: short});
                }
                await screen.unmount();
                const url = await redirectSystemPath({
                    path: restarting ? 'aftertouch://expo-sharing' : 'aftertouch:///',
                    initial: true
                });
                const route = new URL(url ?? '', 'aftertouch://app');
                expect(route.pathname).toBe('/library');
                expect(route.searchParams.get('ip_address')).toBe(mockDeviceIp);
                const favoriteParam = route.searchParams.get('favorite');
                mockFavoritePath = favoriteParam ? decodeURIComponent(favoriteParam) : undefined;
                expect(mockFavoritePath).toBe(favoriteRoot);
                mockSharedCoverId = route.searchParams.get('shared_cover') ?? undefined;
                screen = await renderLibrary();
            }

            expect(clearSharedPayloads).toHaveBeenCalledTimes(1);
            const preview = await screen.findByLabelText('Front cover for ' + album);
            expect(preview).toHaveProp('source', {uri: coverUrl});
            expect(screen.getByLabelText('Amazon share link')).toHaveProp('value', short);
            expect(AsyncStorage.mergeItem).not.toHaveBeenCalledWith(sharedCoverKey, expect.any(String));
            await fireEvent(preview, 'load');
            await fireEvent.press(screen.getByRole('button', {name: 'Use cover for ' + album}));
            expect(await screen.findByLabelText('Folder cover art')).toHaveProp('source', {uri: coverUrl});
            expect(AsyncStorage.mergeItem).toHaveBeenCalledWith(sharedCoverKey, JSON.stringify({[path]: 'amazon:' + coverUrl}));
            expect(AsyncStorage.removeItem).toHaveBeenCalledWith(amazonTargetKey);
            await screen.unmount();
        } finally {
            setItem.mockResolvedValue(undefined);
            openURL.mockRestore();
            platform.restore();
        }
    });

    it('ignores a shared URL outside Amazon before looking up a cover', async () => {
        const platform = jest.replaceProperty(Platform, 'OS', 'android');
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
        jest.mocked(getSharedPayloads).mockReturnValueOnce([{shareType: 'url', value: 'https://amazon.de.example.com/dp/B08WTZR96Z'}]);
        try {
            expect(await redirectSystemPath({path: 'aftertouch://expo-sharing', initial: false})).toBeNull();
            expect(clearSharedPayloads).toHaveBeenCalledTimes(1);
            expect(AsyncStorage.getItem).not.toHaveBeenCalled();
            expect(fetchWithoutRedirect).not.toHaveBeenCalled();
        } finally {
            alert.mockRestore();
            platform.restore();
        }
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

    it('returns from Favorites to the selected device', async () => {
        mockDeviceIp = '192.168.1.188';
        const favorites = await renderOnDevice(<FavoritesScreen/>, metrics);

        await fireEvent.press(favorites.getByText('Back'));

        expect(mockDismissTo).toHaveBeenCalledWith({pathname: '/device', params: {ip_address: mockDeviceIp, name: 'EZ SoundTouch'}});
    });

    it('saves Library favorites and opens, reorders, and removes them directly in Favorites', async () => {
        const source = 'http://azsound.home.spengler.berlin:8000';
        const favoritesKey = 'aftertouch.library.favorites.' + source;
        const saved = new Map<string, string>([['aftertouch.source', source]]);
        jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => saved.get(key) ?? null);
        jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => { saved.set(key, value); });

        const library = await renderLibrary();
        await fireEvent.press(await library.findByLabelText('Browse TomsArcher'));
        const musicStar = await library.findByRole('button', {name: 'Add Music to Favorites'});
        await waitFor(() => expect(musicStar).toBeEnabled());
        await fireEvent.press(musicStar);
        expect(await library.findByText('Added to Favorites')).toBeTruthy();
        await fireEvent.press(library.getByRole('link', {name: 'Favorites'}));
        expect(mockFollowLink).toHaveBeenCalledWith('/favorites?ip_address=' + mockDeviceIp + '&name=EZ%20SoundTouch', true);
        await fireEvent.press(library.getByRole('button', {name: 'Undo'}));
        expect(await library.findByRole('button', {name: 'Add Music to Favorites'})).toBeEnabled();
        expect(JSON.parse(saved.get(favoritesKey)!)).toEqual([]);

        await fireEvent.scroll(library.getByTestId('library-list'), {nativeEvent: {contentOffset: {x: 0, y: 120}}});
        await fireEvent.press(await library.findByRole('button', {name: 'Add Music to Favorites'}));
        expect(await library.findByRole('button', {name: 'Remove Music from Favorites'})).toBeEnabled();
        const [savedFolder] = JSON.parse(saved.get(favoritesKey)!);
        const {breadcrumbs} = JSON.parse(savedMusicState);
        expect(savedFolder.breadcrumbs).toEqual([
            {...breadcrumbs[0], scrollOffset: 0},
            {...breadcrumbs[1], scrollOffset: 120}
        ]);
        await fireEvent.press(library.getByLabelText('Browse Music'));
        const trackStar = await library.findByRole('button', {name: 'Add All Music to Favorites'});
        expect(library.queryByRole('button', {name: 'Remove Music from Favorites'})).toBeNull();
        await fireEvent.press(trackStar);
        expect(await library.findByRole('button', {name: 'Remove All Music from Favorites'})).toBeEnabled();
        expect(JSON.parse(saved.get(favoritesKey)!).map(({name}: {name: string}) => name)).toEqual(['All Music', 'Music']);
        await library.unmount();

        mockDeviceIp = '192.168.1.188';
        const fetchLibrary = jest.mocked(global.fetch).getMockImplementation()!;
        jest.mocked(global.fetch).mockImplementation((url, options) => options?.signal && String(url).includes('location=1&type=dir')
            ? Promise.resolve(new Response(musicBrowseResponse))
            : fetchLibrary(url, options));
        const favorites = await renderOnDevice(<FavoritesScreen/>, metrics);
        const folder = await favorites.findByRole('button', {name: 'Browse Music'});
        expect(await favorites.findByRole('button', {name: 'Play Music'})).toBeEnabled();
        expect(within(folder).getByText('TomsArcher')).toBeTruthy();
        await fireEvent.press(folder);
        expect(mockPush).toHaveBeenCalledWith({pathname: '/library', params: {
            ip_address: mockDeviceIp, name: 'EZ SoundTouch', favorite: encodeURIComponent(JSON.parse(savedMusicState).path)
        }});

        expect(favorites.queryByRole('button', {name: 'Edit'})).toBeNull();
        await fireEvent(favorites.getByRole('adjustable', {name: 'Reorder Music'}), 'accessibilityAction', {nativeEvent: {actionName: 'decrement'}});
        await waitFor(() => expect(JSON.parse(saved.get(favoritesKey)!).map(({name}: {name: string}) => name)).toEqual(['Music', 'All Music']));
        await fireEvent.press(favorites.getByRole('button', {name: 'Remove Music from Favorites'}));
        expect(await favorites.findByText('Removed from Favorites')).toBeTruthy();
        expect(favorites.queryByRole('link', {name: 'Favorites'})).toBeNull();
        expect(favorites.queryByRole('button', {name: 'Browse Music'})).toBeNull();
        await fireEvent.press(favorites.getByRole('button', {name: 'Undo'}));
        const restoredStar = await favorites.findByRole('button', {name: 'Remove Music from Favorites'});
        expect(JSON.parse(saved.get(favoritesKey)!).map(({name}: {name: string}) => name)).toEqual(['Music', 'All Music']);
        await fireEvent.press(restoredStar);
        await waitFor(() => expect(favorites.queryByRole('button', {name: 'Remove Music from Favorites'})).toBeNull());
        expect(favorites.queryByRole('button', {name: 'Browse Music'})).toBeNull();
        expect(favorites.getByText('Music')).toBeTruthy();

        await fireEvent.press(favorites.getByRole('button', {name: 'Play All Music'}));
        expect(global.fetch).toHaveBeenCalledWith(source + '/api/control/devices/' + mockDeviceIp + '/library/play', expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({account: '4d696e69-444c-164e-9d41-50c7bfbaf54a/0', location: '1$4', type: 'track', name: 'All Music'})
        }));
        expect(mockBack).toHaveBeenCalledTimes(1);
    });

    it('plays favorite folders using the Library cache and updates Play after refreshing', async () => {
        const source = 'http://azsound.home.spengler.berlin:8000';
        const libraryUrl = source + '/api/control/devices/' + mockDeviceIp + '/library';
        const cacheKey = 'aftertouch.library.contents.' + libraryUrl;
        const {path} = JSON.parse(savedMusicState) as {path: string};
        jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
            if (key === 'aftertouch.library.favorites.' + source) {
                return JSON.stringify([{path, name: 'Music', isDir: true, image: '', details: ''}]);
            }
            if (key === cacheKey) return JSON.stringify({[path]: {contents: 'tracks', checkedAt: Date.now()}});
            return key === 'aftertouch.source' ? source : null;
        });

        let finishRefresh!: (response: Response) => void;
        const refresh = new Promise<Response>((resolve) => { finishRefresh = resolve; });
        const fetchLibrary = jest.mocked(global.fetch).getMockImplementation()!;
        jest.mocked(global.fetch).mockImplementation((uri, options) => options?.signal ? refresh : fetchLibrary(uri, options));

        const favorites = await renderOnDevice(<FavoritesScreen/>, metrics);
        await fireEvent.press(await favorites.findByRole('button', {name: 'Play Music'}));
        expect(global.fetch).toHaveBeenCalledWith(libraryUrl + '/play', expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({account: '4d696e69-444c-164e-9d41-50c7bfbaf54a/0', location: '1', type: 'dir', name: 'Music'})
        }));
        expect(mockBack).toHaveBeenCalledTimes(1);

        await act(() => finishRefresh(Response.json({success: true, data: {entries: []}})));
        expect(favorites.queryByRole('button', {name: 'Play Music'})).toBeNull();
        expect(favorites.getByRole('button', {name: 'Browse Music'})).toBeEnabled();
        const [storedKey, storedValue] = jest.mocked(AsyncStorage.mergeItem).mock.lastCall!;
        expect(storedKey).toBe(cacheKey);
        expect(JSON.parse(storedValue)).toEqual({[path]: {contents: 'empty', checkedAt: expect.any(Number)}});
    });

    it.each(['favorite', 'saved Library', 'configured root', 'media server'])('restores favorite folder navigation from the %s', async (origin) => {
        const source = 'http://azsound.home.spengler.berlin:8000';
        const {path, breadcrumbs} = JSON.parse(savedMusicState) as {path: string; breadcrumbs: {path: string; name: string}[]};
        const levels = breadcrumbs.map((level, index) => ({...level, scrollOffset: index === 1 ? 120 : 0}));
        mockFavoritePath = path;
        jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
            if (key === 'aftertouch.library.favorites.' + source) {
                return JSON.stringify([{path, name: 'Music', isDir: true, image: '', details: '',
                    breadcrumbs: origin === 'favorite' ? levels : undefined}]);
            }
            if (origin === 'saved Library' && key.startsWith('aftertouch.library.state.')) {
                return JSON.stringify({path, breadcrumbs: levels});
            }
            if (origin === 'configured root' && key === 'aftertouch.library.root') {
                return JSON.stringify({path: breadcrumbs[1].path, name: 'TomsArcher'});
            }
            return key === 'aftertouch.source' ? source : null;
        });

        const library = await renderLibrary();
        expect(await library.findByLabelText('Browse Album')).toBeTruthy();
        expect(library.queryByText('Back to Favorites')).toBeNull();
        await fireEvent.press(library.getByRole('button', {name: 'Back'}));
        expect(await library.findByLabelText('Browse Music')).toBeTruthy();
        expect(library.getByTestId('library-list')).toHaveProp('contentOffset', {
            x: 0, y: origin === 'favorite' || origin === 'saved Library' ? 120 : 0
        });
        expect(mockBack).not.toHaveBeenCalled();
        if (origin !== 'configured root') {
            await fireEvent.press(library.getByRole('button', {name: 'Back'}));
            expect(await library.findByLabelText('Browse TomsArcher')).toBeTruthy();
        }
        expect(library.queryByRole('button', {name: 'Back'})).toBeNull();
        await fireEvent.press(library.getByRole('button', {name: 'Back to Favorites'}));
        expect(mockBack).toHaveBeenCalledTimes(1);
        expect(AsyncStorage.setItem).not.toHaveBeenCalledWith(expect.stringMatching(/^aftertouch\.library\.state\./), expect.anything());
    });

    it('retains a deleted favorite and labels it unavailable when playback reports it missing', async () => {
        const source = 'http://azsound.home.spengler.berlin:8000';
        const path = '/browse?account=server%2F0&location=song&type=track';
        const favoritesKey = 'aftertouch.library.favorites.' + source;
        const entry = {path, name: 'Song', isDir: false, image: '', details: 'Artist · Album'};
        let stored = JSON.stringify([entry]);
        jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
            if (key === favoritesKey) return stored;
            return key === 'aftertouch.source' ? source : null;
        });
        jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => {
            if (key === favoritesKey) stored = value;
        });
        jest.mocked(global.fetch).mockResolvedValueOnce(new Response(null, {status: 404}));

        const favorites = await renderOnDevice(<FavoritesScreen/>, metrics);
        await fireEvent.press(await favorites.findByRole('button', {name: 'Play Song'}));
        expect(await favorites.findByText('Unavailable')).toBeTruthy();
        expect(favorites.getByText('Artist · Album')).toBeTruthy();
        expect(mockBack).not.toHaveBeenCalled();
        expect(favorites.getByRole('button', {name: 'Remove Song from Favorites'})).toBeEnabled();
        await waitFor(() => expect(JSON.parse(stored)).toEqual([{...entry, unavailableOn: [mockDeviceIp]}]));
        await favorites.unmount();

        const reopened = await renderOnDevice(<FavoritesScreen/>, metrics);
        expect(await reopened.findByText('Unavailable')).toBeTruthy();
        await fireEvent.press(reopened.getByRole('button', {name: 'Play Song'}));
        await waitFor(() => expect(JSON.parse(stored)).toEqual([entry]));
        expect(mockBack).toHaveBeenCalledTimes(1);
    });

    it('previews cover art on long press from the list and the open folder', async () => {
        const {path} = JSON.parse(savedMusicState) as {path: string};
        const releaseId = 'bd799a63-d408-4c9e-b0d9-20302a94d6a1';
        const coverUri = 'https://coverartarchive.org/release/' + releaseId + '/front-250';
        jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => {
            if (key === sharedCoverKey) return JSON.stringify({[path]: releaseId});
            return key === 'aftertouch.source' ? 'http://azsound.home.spengler.berlin:8000' : null;
        });

        const screen = await renderLibrary();
        await fireEvent.press(await screen.findByLabelText('Browse TomsArcher'));
        const thumbnail = await screen.findByLabelText('Cover art for Music');
        await fireEvent(thumbnail, 'longPress');
        const rowPreview = await screen.findByLabelText('Large cover for Music');
        expect(rowPreview).toHaveProp('source', {uri: coverUri});
        await fireEvent.press(rowPreview);
        expect(screen.queryByLabelText('Large cover for Music')).toBeNull();

        await fireEvent(thumbnail, 'longPress');
        await fireEvent.press(screen.getByRole('button', {name: 'Close'}));
        expect(screen.queryByLabelText('Large cover for Music')).toBeNull();

        await fireEvent.press(screen.getByLabelText('Browse Music'));
        await fireEvent(await screen.findByRole('button', {name: 'View folder cover art'}), 'longPress');
        const preview = await screen.findByLabelText('Large cover for Music');
        expect(preview).toHaveProp('source', {uri: coverUri});
        await fireEvent(screen.getByTestId('cover-preview'), 'requestClose');
        expect(screen.queryByLabelText('Large cover for Music')).toBeNull();
        expect(screen.getByLabelText('Browse Album')).toBeTruthy();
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

    it('restores the scroll offset of each parent list when pressing Back', async () => {
        const fetchLibrary = jest.mocked(global.fetch).getMockImplementation()!;
        jest.mocked(global.fetch).mockImplementation(async (url, options) => {
            const response = await fetchLibrary(url, options);
            if (!String(url).includes('/library/browse')) return response;
            const payload = JSON.parse(await response.text());
            const [entry] = payload.data.entries;
            payload.data.entries.unshift(...Array.from({length: 15}, (_, index) => ({
                ...entry, name: 'Folder ' + index, location: 'test-' + index
            })));
            return {...response, text: async () => JSON.stringify(payload)};
        });

        const screen = await renderLibrary();
        await fireEvent.press(await screen.findByLabelText('Browse TomsArcher'));
        const list = () => screen.getByTestId('library-list');
        const scrollTo = async (y: number) => fireEvent.scroll(list(), {nativeEvent: {contentOffset: {x: 0, y}}});
        const expectOffset = (y: number) => expect(list()).toHaveProp('contentOffset', {x: 0, y});
        const back = () => fireEvent.press(screen.getByRole('button', {name: 'Back'}));

        await scrollTo(720);
        await fireEvent.press(await screen.findByLabelText('Browse Music'));
        await screen.findByLabelText('Browse Album');
        expectOffset(0);

        await scrollTo(915);
        await fireEvent.press(screen.getByLabelText('Browse Album'));
        expect(await screen.findByLabelText('Browse Music')).toBeTruthy();
        expectOffset(0);

        await back();
        await screen.findByLabelText('Browse Album');
        expectOffset(915);

        await back();
        await screen.findByLabelText('Browse Music');
        expectOffset(720);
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
