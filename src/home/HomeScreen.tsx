import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import {Link, useRouter} from 'expo-router';
import {useEffect, useState} from 'react';
import {BackHandler, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';

const SOURCE_STORAGE_KEY = 'aftertouch.source';
const DEVICE_ORDER_KEY_PREFIX = 'aftertouch.devices.order.';
const APP_VERSION = Constants.expoConfig?.version ?? '0.0.0';
const GEAR_SIZE = 48;
const MOVE_ACTIONS = [
    {label: 'up', offset: -1, icon: '↑'},
    {label: 'down', offset: 1, icon: '↓'}
];
type Device = Record<string, unknown> & {device_serial_number: string};

function isDiscoveredDevice(device: unknown): device is Device {
    if (!device || typeof device !== 'object') {
        return false;
    }

    const serialNumber = (device as Device).device_serial_number;
    return typeof serialNumber === 'string' && serialNumber.trim().length > 0;
}

function getDevices(payload: unknown): Device[] {
    if (Array.isArray(payload)) {
        return payload.filter(isDiscoveredDevice);
    }

    if (payload && typeof payload === 'object' && 'devices' in payload && Array.isArray(payload.devices)) {
        return payload.devices.filter(isDiscoveredDevice);
    }

    return [];
}

function deviceValue(device: Device, keys: string[]) {
    for (const key of keys) {
        const value = device[key];
        if (typeof value === 'string' || typeof value === 'number') {
            return String(value);
        }
    }

    return null;
}

async function loadDeviceOrder(key: string) {
    try {
        const stored = await AsyncStorage.getItem(key);
        const order: unknown = stored ? JSON.parse(stored) : null;
        if (Array.isArray(order)) {
            return [...new Set(order.filter((serial): serial is string => typeof serial === 'string' && serial.trim().length > 0))];
        }
    } catch {
        // Discovery can still display devices when the saved order is unavailable.
    }
    return [];
}

function orderDevices(devices: Device[], order: string[]) {
    const ranks = new Map(order.map((serial, index) => [serial, index]));
    return [...devices].sort((a, b) => (ranks.get(a.device_serial_number) ?? order.length)
        - (ranks.get(b.device_serial_number) ?? order.length));
}

export default function HomeScreen() {
    const insets = useSafeAreaInsets();
    const router = useRouter();
    const [devices, setDevices] = useState<Device[]>([]);
    const [orderKey, setOrderKey] = useState('');
    const [deviceOrder, setDeviceOrder] = useState<string[]>([]);
    const [draftOrder, setDraftOrder] = useState<string[] | null>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const [savingOrder, setSavingOrder] = useState(false);
    const [orderError, setOrderError] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const orderedDevices = orderDevices(devices, draftOrder ?? deviceOrder);
    const canReorder = devices.length > 1 && !draftOrder;
    const gearTop = insets.top + 18;

    useEffect(() => {
        if (!menuOpen) return;
        const back = BackHandler.addEventListener('hardwareBackPress', () => {
            setMenuOpen(false);
            return true;
        });
        return () => back.remove();
    }, [menuOpen]);

    useEffect(() => {
        let mounted = true;

        async function loadDevices() {
            const storedSource = (await AsyncStorage.getItem(SOURCE_STORAGE_KEY))?.trim() ?? '';

            if (!mounted) {
                return;
            }

            if (!storedSource) {
                return;
            }

            const key = DEVICE_ORDER_KEY_PREFIX + storedSource.replace(/\/+$/, '');
            setOrderKey(key);
            setLoading(true);
            setError(null);

            try {
                const devicesUri = storedSource + '/setup/devices';
                console.info('[Aftertouch] Device discovery GET /setup/devices');
                const [response, order] = await Promise.all([fetch(devicesUri), loadDeviceOrder(key)]);
                if (!mounted) return;
                console.info('[Aftertouch] Device discovery returned HTTP ' + response.status);
                if (!response.ok) {
                    setError('Request failed with status ' + response.status);
                    setDevices([]);
                } else {
                    const payload: unknown = await response.json();
                    if (mounted) {
                        setDeviceOrder(order);
                        setDevices(getDevices(payload));
                    }
                }
            } catch (requestError) {
                if (mounted) {
                    setError(requestError instanceof Error ? requestError.message : 'Unable to load devices.');
                    setDevices([]);
                }
            } finally {
                if (mounted) {
                    setLoading(false);
                }
            }
        }

        void loadDevices().catch(() => {
            if (mounted) {
                setError('Unable to load devices.');
                setLoading(false);
            }
        });

        return () => {
            mounted = false;
        };
    }, []);

    function moveDevice(serial: string, offset: number) {
        setDraftOrder((draft) => {
            if (!draft) return draft;
            const visible = orderDevices(devices, draft).map((device) => device.device_serial_number);
            const index = visible.indexOf(serial);
            const neighbor = visible[index + offset];
            if (index === -1 || !neighbor) return draft;

            const next = [...new Set([...draft, ...visible])];
            const from = next.indexOf(serial);
            const to = next.indexOf(neighbor);
            [next[from], next[to]] = [next[to], next[from]];
            return next;
        });
    }

    async function saveOrder() {
        if (!draftOrder || savingOrder) return;
        if (draftOrder === deviceOrder) {
            setDraftOrder(null);
            return;
        }

        setSavingOrder(true);
        setOrderError('');
        try {
            await AsyncStorage.setItem(orderKey, JSON.stringify(draftOrder));
            setDeviceOrder(draftOrder);
            setDraftOrder(null);
        } catch {
            setOrderError('Unable to save the device order. Tap Done to try again.');
        } finally {
            setSavingOrder(false);
        }
    }

    return (
        <View style={StyleSheet.flatten([styles.safe, {paddingTop: insets.top, paddingBottom: insets.bottom}])}>
            <Pressable accessibilityRole="button" accessibilityLabel="Home menu"
                       accessibilityState={{expanded: menuOpen}} onPress={() => setMenuOpen((open) => !open)}
                       style={[styles.settingsButton, {top: gearTop}]}>
                <Text style={styles.settingsIcon}>⚙</Text>
            </Pressable>
            {menuOpen ? (
                <View style={styles.menuOverlay}>
                    <Pressable accessible={false} importantForAccessibility="no"
                               onPress={() => setMenuOpen(false)} style={StyleSheet.absoluteFill}/>
                    <View accessibilityRole="menu" accessibilityLabel="Home actions"
                          onAccessibilityEscape={() => setMenuOpen(false)}
                          style={[styles.menu, {top: gearTop + GEAR_SIZE + 6}]}>
                        <Pressable accessibilityRole="menuitem"
                                   onPress={() => {
                                       setMenuOpen(false);
                                       router.navigate('/settings');
                                   }}
                                   style={({pressed}) => [styles.menuItem, pressed && styles.pressedMenuItem]}>
                            <Text style={[styles.orderButtonText, styles.menuItemText]}>Settings</Text>
                        </Pressable>
                        <Pressable accessibilityRole="menuitem" disabled={!canReorder}
                                   onPress={() => {
                                       setMenuOpen(false);
                                       setDraftOrder(deviceOrder);
                                   }}
                                   style={({pressed}) => [styles.menuItem, pressed && styles.pressedMenuItem, !canReorder && styles.disabledOrderButton]}>
                            <Text style={[styles.orderButtonText, styles.menuItemText]}>Reorder devices</Text>
                        </Pressable>
                    </View>
                </View>
            ) : null}
            <ScrollView contentContainerStyle={styles.container} accessibilityElementsHidden={menuOpen}
                        importantForAccessibility={menuOpen ? 'no-hide-descendants' : 'auto'}>
                <Text style={styles.title}>Aftertouch</Text>
                {!orderKey ?
                    <Text style={styles.message}>Configure an Aftertouch source in Settings.</Text> : null}
                {loading ? <Text style={styles.message}>Loading devices...</Text> : null}
                {error ? <Text style={styles.error}>Unable to load devices: {error}</Text> : null}
                {orderKey && !loading && !error && devices.length === 0 ? (
                    <Text style={styles.message}>No known devices.</Text>
                ) : null}
                {draftOrder ? (
                    <Pressable accessibilityRole="button" disabled={savingOrder} onPress={() => void saveOrder()}
                               style={[styles.orderButton, styles.orderToolbarButton, savingOrder && styles.disabledOrderButton]}>
                        <Text style={styles.orderButtonText}>{savingOrder ? 'Saving order…' : 'Done'}</Text>
                    </Pressable>
                ) : null}
                {orderError ? <Text accessibilityRole="alert" style={styles.error}>{orderError}</Text> : null}
                {orderedDevices.map((device, index) => {
                    const name = deviceValue(device, ['name', 'device_name', 'deviceName', 'label']) ?? 'Device ' + (index + 1);
                    const address = deviceValue(device, ['ip_address', 'ip', 'host', 'address', 'mac']);
                    const id = deviceValue(device, ['id', 'deviceId', 'serialNumber']);
                    const serial = device.device_serial_number;
                    const details = (
                        <View style={styles.deviceDetails}>
                            <Text style={styles.deviceName}>{name}</Text>
                            {address ? <Text style={styles.deviceDetail}>{address}</Text> : null}
                            {id && id !== address ? <Text style={styles.deviceDetail}>{id}</Text> : null}
                        </View>
                    );

                    return draftOrder ? (
                        <View key={serial} style={[styles.deviceCard, styles.deviceEditRow]}>
                            {details}
                            <View style={styles.moveActions}>
                                {MOVE_ACTIONS.map(({label, offset, icon}) => {
                                    const disabled = savingOrder || !orderedDevices[index + offset];
                                    return (
                                        <Pressable key={label} accessibilityRole="button"
                                                   accessibilityLabel={'Move ' + name + ' ' + label}
                                                   disabled={disabled} onPress={() => moveDevice(serial, offset)}
                                                   style={[styles.orderButton, disabled && styles.disabledOrderButton]}>
                                            <Text style={styles.moveIcon}>{icon}</Text>
                                        </Pressable>
                                    );
                                })}
                            </View>
                        </View>
                    ) : (
                        <Link
                            key={serial}
                            href={('/device?ip_address=' + encodeURIComponent(address ?? '') + '&name=' + encodeURIComponent(name)) as never}
                            asChild
                        >
                            <Pressable style={styles.deviceCard} accessibilityLabel={'Open ' + name}>
                                {details}
                            </Pressable>
                        </Link>
                    );
                })}
            </ScrollView>
            <Text style={StyleSheet.flatten([styles.version, {bottom: insets.bottom + 12}])}>v{APP_VERSION}</Text>
        </View>
    );
}

const styles = StyleSheet.create({
    safe: {
        flex: 1,
        backgroundColor: '#ffffff'
    },
    settingsButton: {
        position: 'absolute',
        right: 18,
        zIndex: 2,
        width: GEAR_SIZE,
        height: GEAR_SIZE,
        borderRadius: GEAR_SIZE / 2,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#f3f4f6'
    },
    settingsIcon: {
        color: '#111111',
        fontSize: 28,
        lineHeight: 32
    },
    menuOverlay: {
        ...StyleSheet.absoluteFill,
        zIndex: 1
    },
    menu: {
        position: 'absolute',
        right: 18,
        minWidth: 168,
        padding: 4,
        borderWidth: 1,
        borderColor: '#d1d5db',
        borderRadius: 12,
        backgroundColor: '#ffffff',
        elevation: 4
    },
    menuItem: {
        justifyContent: 'center',
        alignItems: 'stretch',
        minHeight: 48,
        paddingHorizontal: 12,
        borderRadius: 8
    },
    menuItemText: {
        textAlign: 'left'
    },
    pressedMenuItem: {
        backgroundColor: '#f3f4f6'
    },
    container: {
        flexGrow: 1,
        alignItems: 'center',
        padding: 24,
        paddingTop: 88,
        gap: 16
    },
    title: {
        color: '#d10000',
        fontSize: 56,
        fontWeight: '700'
    },
    message: {
        color: '#4b5563',
        fontSize: 16,
        textAlign: 'center'
    },
    error: {
        color: '#b91c1c',
        fontSize: 16,
        textAlign: 'center'
    },
    deviceCard: {
        alignSelf: 'stretch',
        borderColor: '#d1d5db',
        borderRadius: 12,
        borderWidth: 1,
        padding: 16
    },
    deviceDetails: {
        flexShrink: 1,
        gap: 4
    },
    deviceEditRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12
    },
    moveActions: {
        flexDirection: 'row',
        gap: 4
    },
    orderButton: {
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: 48,
        minWidth: 48,
        borderRadius: 10,
        backgroundColor: '#f3f4f6'
    },
    orderToolbarButton: {
        alignSelf: 'flex-end',
        paddingHorizontal: 14
    },
    orderButtonText: {
        color: '#111827',
        fontWeight: '600'
    },
    moveIcon: {
        color: '#111827',
        fontSize: 22
    },
    disabledOrderButton: {
        opacity: 0.4
    },
    deviceName: {
        color: '#111827',
        fontSize: 18,
        fontWeight: '700'
    },
    deviceDetail: {
        color: '#4b5563',
        fontSize: 15
    },
    version: {
        position: 'absolute',
        right: 12,
        color: '#9ca3af',
        fontSize: 12
    }
});
