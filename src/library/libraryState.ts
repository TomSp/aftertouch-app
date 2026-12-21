import AsyncStorage from '@react-native-async-storage/async-storage';

export const LIBRARY_STATE_KEY_PREFIX = 'aftertouch.library.state.';

export type LibraryBreadcrumb = {
    path: string;
    name: string;
    image?: string;
    scrollOffset?: number;
};

export function isLibraryBrowsePath(path: string) {
    return /^\/[a-z\d_-]+(?:\/[a-z\d_-]+)*(?:\?[^#\s\\]*)?$/i.test(path);
}

export function isLibraryBreadcrumbs(value: unknown): value is LibraryBreadcrumb[] {
    return Array.isArray(value) && value.every((level) =>
        level && typeof level === 'object'
        && typeof level.path === 'string' && (level.path === '' || isLibraryBrowsePath(level.path))
        && typeof level.name === 'string'
        && (level.image === undefined || typeof level.image === 'string')
        && (level.scrollOffset === undefined || Number.isFinite(level.scrollOffset)));
}

export async function clearLibraryState(ipAddress: string) {
    if (!ipAddress) {
        return;
    }

    await AsyncStorage.removeItem(LIBRARY_STATE_KEY_PREFIX + ipAddress).catch(() => undefined);
}
