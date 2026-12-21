/** @jest-environment ./tests/deviceLayoutEnvironment.js */
import fs from 'node:fs';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';
import {act, fireEvent, waitFor} from '@testing-library/react-native';
import {Platform} from 'react-native';
import {libraryEndpoint, playLibraryItem} from '@/src/library/libraryApi';
import DeviceScreen from '../src/app/device';
import {deviceViewports, renderOnDevice} from './deviceViewports';

declare function measureDeviceLayout(tree: unknown, width: number): Promise<{
    height: number;
    regions: Record<string, {top: number; width: number; height: number}>;
}>;

const nowPlayingXml = fs.readFileSync('test-data/now-playing.xml', 'utf8');
const changedNowPlayingXml = fs.readFileSync('test-data/now-playing-changed.xml', 'utf8');
const volumeXml = fs.readFileSync('test-data/volume.xml', 'utf8');
const presetsXml = fs.readFileSync('test-data/presets.xml', 'utf8');
const keyResponseXml = fs.readFileSync('test-data/key-response.xml', 'utf8');

jest.mock('@react-native-async-storage/async-storage', () => ({
    getItem: jest.fn().mockResolvedValue(null),
    setItem: jest.fn().mockResolvedValue(undefined),
    removeItem: jest.fn().mockResolvedValue(undefined)
}));

jest.mock('expo-haptics', () => ({
    AndroidHaptics: {Virtual_Key: 'virtual-key'},
    performAndroidHapticsAsync: jest.fn().mockResolvedValue(undefined),
    selectionAsync: jest.fn().mockResolvedValue(undefined)
}));

jest.mock('../src/native/forcedVibration', () => ({
    vibrateBypass: jest.fn()
}));

jest.mock('react-native-volume-manager', () => ({
    VolumeManager: {
        addVolumeListener: () => ({remove: jest.fn()}),
        showNativeVolumeUI: jest.fn().mockResolvedValue(undefined)
    }
}));

jest.mock('expo-router', () => {
    const {Slot} = jest.requireActual('expo-router/build/ui/Slot');
    return {
        Link: ({asChild, children}: {asChild?: boolean; children: React.ReactNode}) =>
            asChild ? <Slot>{children}</Slot> : children,
        Stack: {Screen: () => null},
        useLocalSearchParams: () => ({ip_address: '192.168.1.187', name: 'EZ SoundTouch'})
    };
});

function response(text: string) {
    return {ok: true, text: async () => text};
}

describe.each(deviceViewports)('DeviceScreen API interactions on $name', ({metrics}) => {
    const renderDevice = () => renderOnDevice(<DeviceScreen/>, metrics);
    let nowPlayingRequestCount = 0;

    beforeEach(() => {
        jest.clearAllMocks();
        nowPlayingRequestCount = 0;
        Object.defineProperty(Platform, 'OS', {value: 'android'});
        (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
        global.fetch = jest.fn().mockImplementation((uri: string, options?: RequestInit) => {
            if (uri.endsWith('/now_playing')) {
                nowPlayingRequestCount += 1;
                return Promise.resolve(response(nowPlayingRequestCount > 1 ? changedNowPlayingXml : nowPlayingXml));
            }
            if (uri.endsWith('/volume') && !options) {
                return Promise.resolve(response(volumeXml));
            }
            if (uri.endsWith('/presets')) {
                return Promise.resolve(response(presetsXml));
            }
            if (uri.endsWith('/key')) {
                return Promise.resolve(response(keyResponseXml));
            }
            if (uri.endsWith('/select')) {
                return Promise.resolve(response(keyResponseXml));
            }
            if (uri.endsWith('/volume')) {
                return Promise.resolve(response(keyResponseXml));
            }
            return Promise.reject(new Error('Unexpected request: ' + uri));
        });
    });

    it('toggles speaker repeat for the last successfully played library selection', async () => {
        const screen = await renderDevice();
        await screen.findByText('Source: STANDBY');
        const url = 'http://library' + libraryEndpoint('192.168.1.187');
        const fetchDevice = jest.mocked(fetch).getMockImplementation()!;
        let mode = 'REPEAT_OFF';
        jest.mocked(fetch).mockImplementation((uri, options) => {
            if (uri === url + '/play') return Promise.resolve(new Response('OK'));
            if (String(uri).endsWith('/now_playing')) {
                return Promise.resolve(new Response('<nowPlaying source="STORED_MUSIC"><repeatSetting>'
                    + mode + '</repeatSetting></nowPlaying>'));
            }
            if (String(uri).endsWith('/key') && String(options?.body).includes('release')) {
                mode = String(options?.body).match(/>(REPEAT_\w+)</)?.[1] ?? '';
            }
            return fetchDevice(uri, options);
        });

        for (const [type, scope, key] of [['track', 'track', 'REPEAT_ONE'], ['dir', 'folder', 'REPEAT_ALL']]) {
            await act(async () => {
                await playLibraryItem('http://library', '192.168.1.187', {type, name: 'Music', account: 'server', location: '1'});
            });
            expect(mode).toBe('REPEAT_OFF');
            const button = await screen.findByLabelText('Repeat ' + scope);
            await fireEvent.press(button);
            await waitFor(() => expect(button).toBeChecked());
            expect(mode).toBe(key);
            expect(fetch).toHaveBeenCalledWith('http://192.168.1.187:8090/key', expect.objectContaining({
                body: '<key state="press" sender="Gabbo">' + key + '</key>'
            }));
            if (type === 'track') continue; // Leave repeat on when selecting the folder.
            await fireEvent.press(button);
            await waitFor(() => expect(button).not.toBeChecked());
            expect(mode).toBe('REPEAT_OFF');
        }
    });

    it('decodes XML references once in track and artist text', async () => {
        const nowPlaying = '<nowPlaying source="STORED_MUSIC"><track>Just Can&apos;t</track>'
            + '<artist>Rock &#39;n&#x27; Roll &amp; &amp;lt;</artist></nowPlaying>';
        const fetchDevice = jest.mocked(fetch).getMockImplementation()!;
        jest.mocked(fetch).mockImplementation((uri, options) => String(uri).endsWith('/now_playing')
            ? Promise.resolve(new Response(nowPlaying))
            : fetchDevice(uri, options));
        const screen = await renderDevice();
        expect(await screen.findByText("Track: Just Can't")).toBeTruthy();
        expect(screen.getByText("Artist: Rock 'n' Roll & &lt;")).toBeTruthy();
    });

    it('fills the usable page with six presets and adjusts when the available height shrinks', async () => {
        const nowPlaying = '<nowPlaying source="STORED_MUSIC"><playStatus>PLAY_STATE</playStatus>'
            + '<track>A track with a long title that should fit on a single line</track>'
            + '<artist>An artist with a similarly long name</artist></nowPlaying>';
        const fetchDevice = jest.mocked(fetch).getMockImplementation()!;
        jest.mocked(fetch).mockImplementation((uri, options) => String(uri).endsWith('/now_playing')
            ? Promise.resolve(new Response(nowPlaying))
            : fetchDevice(uri, options));
        const screen = await renderDevice();
        await screen.findByLabelText('Preset 6: Silvester-Playlist');
        expect(screen.getByLabelText('Volume slider')).toBeTruthy();
        expect(screen.getByText('Power Off')).toBeTruthy();

        const {width} = metrics.frame;
        const initial = await measureDeviceLayout(screen.toJSON(), width);
        const tuneIn = initial.regions['device-source-tunein'];
        expect(initial.regions['device-source-library']).toEqual(tuneIn);
        expect(initial.regions['device-source-favorites']).toEqual(tuneIn);
        expect(tuneIn.width).toBeGreaterThanOrEqual(48);
        const nativeToolbarHeight = 56;
        const availableHeight = metrics.frame.height - metrics.insets.top - nativeToolbarHeight;
        const reportLayout = async (id: string, layoutWidth: number, layoutHeight: number) => {
            await fireEvent(screen.getByTestId(id), 'layout', {
                nativeEvent: {layout: {x: 0, y: 0, width: layoutWidth, height: layoutHeight}}
            });
        };
        for (const id of ['device-status', 'device-play-title', 'device-sources', 'device-volume', 'device-controls']) {
            const region = initial.regions[id];
            await reportLayout(id, region.width, region.height);
        }
        await reportLayout('device-controls-page', width, availableHeight);
        const expanded = await measureDeviceLayout(screen.toJSON(), width);
        expect(expanded.height).toBe(availableHeight);
        expect(expanded.regions['preset-image-1'].width).toBeGreaterThan(initial.regions['preset-image-1'].width);
        expect(expanded.regions['preset-image-1'].width).toBe(expanded.regions['preset-image-1'].height);
        const status = expanded.regions['device-status'];
        expect(expanded.regions['device-play-card'].top - status.top - status.height).toBeGreaterThan(10);
        const controls = expanded.regions['device-controls'];
        expect(availableHeight - controls.top - controls.height).toBe(12 + metrics.insets.bottom);

        const shorterHeight = 620;
        await reportLayout('device-controls-page', width, shorterHeight);
        const shorter = await measureDeviceLayout(screen.toJSON(), width);
        expect(shorter.height).toBe(shorterHeight);
        expect(shorter.regions['preset-image-1'].width).toBeLessThan(expanded.regions['preset-image-1'].width);
    });

    it('reads now-playing and volume status from their dedicated APIs', async () => {
        const screen = await renderDevice();

        await waitFor(() => expect(screen.getByText(/STANDBY/)).toBeTruthy());
        expect(screen.queryByText('Track: Not playing')).toBeNull();
        expect(screen.getByText('Power On')).toBeTruthy();
        expect(screen.getByLabelText('Previous track')).toBeDisabled();
        expect(screen.getByLabelText('Play')).toBeDisabled();
        expect(screen.getByLabelText('Next track')).toBeDisabled();
        expect(screen.getByLabelText('TuneIn')).toBeTruthy();
        expect(screen.getByLabelText('Library')).toBeTruthy();
        expect(screen.getByLabelText('Favorites')).toBeTruthy();
        expect(screen.getByLabelText('Bluetooth')).toBeTruthy();
        expect(screen.getByText('25')).toBeTruthy();
        expect(screen.getByLabelText('Preset 1: 94.3 RS2')).toBeTruthy();
        expect(screen.getByTestId('preset-image-1').props.source).toEqual({uri: 'http://cdn-profiles.tunein.com/s25221/images/logoq.jpg?t=2'});
        expect(screen.getByLabelText('Preset 2: Berliner Rundfunk')).toBeTruthy();
        expect(screen.getByLabelText('Preset 3: Radio Erzgebirge - Weihnachtsradio')).toBeTruthy();
        expect(screen.getByLabelText('Preset 4: rbb24 Inforadio')).toBeTruthy();
        expect(screen.getByLabelText('Preset 5: 104.6 RTL Berlins Hit-Radio')).toBeTruthy();
        expect(screen.getByLabelText('Preset 6: Silvester-Playlist')).toBeTruthy();
        expect(screen.getByText('silvester-playlist')).toBeTruthy();
        expect(global.fetch).toHaveBeenCalledWith('http://192.168.1.187:8090/now_playing', undefined);
        expect(global.fetch).toHaveBeenCalledWith('http://192.168.1.187:8090/volume', undefined);
        expect(global.fetch).toHaveBeenCalledWith('http://192.168.1.187:8090/presets', undefined);
    });

    it('sends press and release requests through the key API', async () => {
        const screen = await renderDevice();
        await screen.findByText('25');

        await fireEvent.press(screen.getByText('Power On'));

        await waitFor(() => {
            const keyRequests = (global.fetch as jest.Mock).mock.calls.filter(([uri]) => uri.endsWith('/key'));
            expect(keyRequests).toHaveLength(2);
            expect(keyRequests[0][1]).toMatchObject({method: 'POST', body: '<key state="press" sender="Gabbo">POWER</key>'});
            expect(keyRequests[1][1]).toMatchObject({method: 'POST', body: '<key state="release" sender="Gabbo">POWER</key>'});
            expect((global.fetch as jest.Mock).mock.calls.filter(([uri]) => uri.endsWith('/now_playing'))).toHaveLength(2);
        }, {timeout: 4000});
    });

    it('turns off folder repeat before switching to Bluetooth through the select API', async () => {
        jest.mocked(fetch).mockResolvedValueOnce(new Response(
            '<nowPlaying source="STORED_MUSIC"><repeatSetting>REPEAT_ALL</repeatSetting></nowPlaying>'
        ));
        const screen = await renderDevice();
        await screen.findByText('25');

        await fireEvent.press(screen.getByLabelText('Bluetooth'));

        await waitFor(() => {
            const commands = jest.mocked(fetch).mock.calls.filter(([, options]) => options?.method === 'POST');
            expect(commands.map(([, options]) => options?.body)).toEqual([
                '<key state="press" sender="Gabbo">REPEAT_OFF</key>',
                '<key state="release" sender="Gabbo">REPEAT_OFF</key>',
                '<ContentItem source="BLUETOOTH"></ContentItem>'
            ]);
            const selectRequests = (global.fetch as jest.Mock).mock.calls.filter(([uri]) => uri.endsWith('/select'));
            expect(selectRequests).toHaveLength(1);
            expect(selectRequests[0][1]).toMatchObject({method: 'POST', headers: {'Content-Type': 'application/xml'}, body: '<ContentItem source="BLUETOOTH"></ContentItem>'});
            expect((global.fetch as jest.Mock).mock.calls.filter(([uri]) => uri.endsWith('/now_playing'))).toHaveLength(2);
        }, {timeout: 4000});
    });

    it('provides haptic feedback when the power button is pressed and enabled', async () => {
        (AsyncStorage.getItem as jest.Mock).mockResolvedValue('true');
        const screen = await renderDevice();
        await screen.findByText('25');

        await fireEvent.press(screen.getByText('Power On'));

        await waitFor(() => {
            expect(require('../src/native/forcedVibration').vibrateBypass).toHaveBeenCalledWith(120);
            expect(Haptics.performAndroidHapticsAsync).toHaveBeenCalledWith(Haptics.AndroidHaptics.Virtual_Key);
            expect((global.fetch as jest.Mock).mock.calls.filter(([uri]) => uri.endsWith('/now_playing'))).toHaveLength(2);
        }, {timeout: 4000});
    });

    it('sets the next volume through the volume API', async () => {
        const screen = await renderDevice();
        await screen.findByText('25');

        await fireEvent.press(screen.getByLabelText('Increase volume'));

        await waitFor(() => {
            const volumeRequests = (global.fetch as jest.Mock).mock.calls.filter(([uri, options]) => uri.endsWith('/volume') && options);
            expect(volumeRequests).toHaveLength(1);
            expect(volumeRequests[0][1]).toMatchObject({method: 'POST', body: '<volume>26</volume>'});
            expect((global.fetch as jest.Mock).mock.calls.filter(([uri]) => uri.endsWith('/now_playing'))).toHaveLength(2);
            expect(screen.getByLabelText('Volume slider').props.value).toBe(25);
        }, {timeout: 4000});
    });
});
