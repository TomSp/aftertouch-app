import AsyncStorage from '@react-native-async-storage/async-storage';
import { fireEvent } from '@testing-library/react-native';
import devices from '../test-data/setup-devices.json';
import HomeScreen from '../src/app/index';
import {deviceViewports, renderOnDevice} from './deviceViewports';

const mockNavigate = jest.fn();

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn()
}));

jest.mock('expo-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => children,
  useRouter: () => ({navigate: mockNavigate})
}));

const source = 'http://azsound.home.spengler.berlin:8000';
const orderKey = 'aftertouch.devices.order.' + source;

describe.each(deviceViewports)('HomeScreen devices on $name', ({metrics}) => {
  const renderHome = () => renderOnDevice(<HomeScreen />, metrics);

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => key === 'aftertouch.source' ? source : null);
    jest.mocked(AsyncStorage.setItem).mockResolvedValue(undefined);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => devices
    });
  });

  it('renders only devices with a device_serial_number', async () => {
    const screen = await renderHome();

    await screen.findByText('EZ SoundTouch');
    expect(screen.getByText('EZ SoundTouch')).toBeTruthy();
    expect(screen.getByText('192.168.1.187')).toBeTruthy();
    expect(screen.getByText('Bose WZ')).toBeTruthy();
    expect(screen.getByText('192.168.1.42')).toBeTruthy();
    expect(screen.getByText('AZ Soundtouch')).toBeTruthy();
    expect(screen.getByText('192.168.1.129')).toBeTruthy();
    expect(screen.queryByText('Bose Keller AZ')).toBeNull();
    expect(screen.queryByText('192.168.1.166')).toBeNull();
    expect(screen.queryByText('SoundTouch-192.168.1.237')).toBeNull();
    expect(screen.queryByText('192.168.1.237')).toBeNull();
    expect(screen.getByText(/^v\d/)).toHaveStyle({bottom: metrics.insets.bottom + 12});

    expect(global.fetch).toHaveBeenCalledWith(source + '/setup/devices');
  });

  it('saves the chosen order and restores it by serial number when discovery changes', async () => {
    let savedOrder: string | null = null;
    jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => key === orderKey ? savedOrder : source);
    jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => {
      if (key === orderKey) savedOrder = value;
    });

    const screen = await renderHome();
    await screen.findByLabelText('Open AZ Soundtouch');
    expect(screen.queryByText('Reorder devices')).toBeNull();
    const gear = screen.getByRole('button', { name: 'Home menu' });
    await fireEvent.press(gear);
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Settings' }));
    expect(mockNavigate).toHaveBeenCalledWith('/settings');
    expect(screen.queryByRole('menuitem', { name: 'Settings' })).toBeNull();
    await fireEvent.press(gear);
    expect(gear).toHaveProp('accessibilityState', expect.objectContaining({expanded: true}));
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Reorder devices' }));
    expect(screen.queryByRole('menuitem', { name: 'Settings' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Move EZ SoundTouch up' })).toBeDisabled();
    await fireEvent.press(screen.getByRole('button', { name: 'Move AZ Soundtouch up' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Move EZ SoundTouch down' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByLabelText('Open AZ Soundtouch')).toBeTruthy();
    expect(screen.queryByText('Reorder devices')).toBeNull();

    const [ez, bose, az] = devices;
    expect(savedOrder).toBe(JSON.stringify([az.device_serial_number, ez.device_serial_number, bose.device_serial_number]));
    await screen.unmount();

    jest.mocked(fetch).mockResolvedValueOnce(Response.json([
      {name: 'Kitchen', device_serial_number: 'test-speaker', ip_address: '192.0.2.10'},
      bose,
      {...az, ip_address: '192.0.2.11'}
    ]));
    const reopened = await renderHome();
    await reopened.findByLabelText('Open Kitchen');
    expect(reopened.getAllByLabelText(/^Open (AZ Soundtouch|Bose WZ|Kitchen)$/).map((card) => card.props.accessibilityLabel))
      .toEqual(['Open AZ Soundtouch', 'Open Bose WZ', 'Open Kitchen']);
    expect(reopened.getByText('192.0.2.11')).toBeTruthy();

    await fireEvent.press(reopened.getByRole('button', { name: 'Home menu' }));
    await fireEvent.press(reopened.getByRole('menuitem', { name: 'Reorder devices' }));
    await fireEvent.press(reopened.getByRole('button', { name: 'Move Bose WZ up' }));
    await fireEvent.press(reopened.getByRole('button', { name: 'Done' }));
    expect(await reopened.findByLabelText('Open Bose WZ')).toBeTruthy();
    expect(savedOrder).toBe(JSON.stringify([bose.device_serial_number, ez.device_serial_number, az.device_serial_number, 'test-speaker']));
  });
});
