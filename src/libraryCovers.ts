import AsyncStorage from '@react-native-async-storage/async-storage';
import {coverArtUrl} from './coverArt';

export type FolderCover = string | {checkedAt: number};
type FolderCovers = Record<string, FolderCover>;

const STORAGE_KEY = 'aftertouch.library.covers';
const MISS_MAX_AGE_MS = 24 * 60 * 60 * 1000;
let storageOperation: Promise<unknown> = Promise.resolve();

export function shouldLookUpFolderCover(entry: FolderCover | undefined, now: number) {
    return !entry || (typeof entry !== 'string' && now - entry.checkedAt >= MISS_MAX_AGE_MS);
}

function parseFolderCovers(stored: string | null): FolderCovers {
    const entries: FolderCovers = {};
    try {
        const covers: unknown = stored ? JSON.parse(stored) : null;
        if (covers && typeof covers === 'object' && !Array.isArray(covers)) {
            for (const [path, entry] of Object.entries(covers as Record<string, unknown>)) {
                if (!path.startsWith('/browse?')) continue;
                if (typeof entry === 'string' && coverArtUrl(entry)) {
                    entries[path] = entry;
                } else if (entry && typeof entry === 'object' && 'checkedAt' in entry
                    && typeof entry.checkedAt === 'number' && Number.isFinite(entry.checkedAt)) {
                    entries[path] = {checkedAt: entry.checkedAt};
                }
            }
        }
    } catch {
        // Ignore an invalid cache.
    }
    return entries;
}

async function readFolderCovers(): Promise<FolderCovers> {
    const stored = await AsyncStorage.getItem(STORAGE_KEY);
    if (stored !== null) return parseFolderCovers(stored);

    const legacyKeys = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(STORAGE_KEY + '.')).sort();
    const covers: FolderCovers = {};
    if (legacyKeys.length > 0) {
        const legacyCaches = await AsyncStorage.multiGet(legacyKeys);
        for (const [, legacy] of legacyCaches) {
            for (const [path, entry] of Object.entries(parseFolderCovers(legacy))) {
                const previous = covers[path];
                if (!previous || (typeof previous !== 'string'
                    && (typeof entry === 'string' || entry.checkedAt > previous.checkedAt))) {
                    covers[path] = entry;
                }
            }
        }
        await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(covers));
    }
    return covers;
}

function queueStorage<T>(operation: () => Promise<T>) {
    const result = storageOperation.then(operation, operation);
    storageOperation = result;
    return result;
}

export function restoreFolderCovers() {
    return queueStorage(readFolderCovers).catch(() => ({}));
}

export function storeFolderCover(path: string, entry: FolderCover, automatic: boolean) {
    return queueStorage(async () => {
        const covers = await readFolderCovers();
        const existing = covers[path];
        if (automatic && existing && (typeof existing === 'string'
            || (typeof entry !== 'string' && !shouldLookUpFolderCover(existing, Date.now())))) {
            return existing;
        }

        await AsyncStorage.mergeItem(STORAGE_KEY, JSON.stringify({[path]: entry}));
        return entry;
    });
}
