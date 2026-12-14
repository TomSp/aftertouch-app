import AsyncStorage from '@react-native-async-storage/async-storage';
import {Directory, File, Paths} from 'expo-file-system';
import {Image, Platform} from 'react-native';
import {amazonCoverUrl, coverArtUrl} from './coverArt';

export type FolderCover = string | {checkedAt: number};
type FolderCovers = Record<string, FolderCover>;

const STORAGE_KEY = 'aftertouch.library.covers';
const IMAGE_DIRECTORY = 'library-covers';
const LOCAL_COVER = /^local:([a-z0-9]+-[a-z0-9]+\.img)$/;
const MISS_MAX_AGE_MS = 24 * 60 * 60 * 1000;
let storageOperation: Promise<unknown> = Promise.resolve();

function localCoverFile(entry: unknown) {
    if (Platform.OS === 'web' || typeof entry !== 'string') return;
    const name = LOCAL_COVER.exec(entry)?.[1];
    if (name) return new File(Paths.document, IMAGE_DIRECTORY, name);
}

export function folderCoverUri(entry: FolderCover | undefined) {
    const file = localCoverFile(entry);
    return file?.exists ? file.uri : coverArtUrl(entry) || amazonCoverUrl(entry);
}

export function discardLocalFolderCover(entry: string) {
    try {
        const file = localCoverFile(entry);
        if (file?.exists) file.delete();
    } catch {
        // A cleanup error does not affect the saved selection.
    }
}

export async function chooseLocalFolderCover() {
    const picked = await File.pickFileAsync({mimeTypes: 'image/*'});
    if (picked.canceled) return;

    const directory = new Directory(Paths.document, IMAGE_DIRECTORY);
    directory.create({idempotent: true});
    const name = Date.now().toString(36) + '-' + Math.floor(Math.random() * 0x100000000).toString(36) + '.img';
    const entry = 'local:' + name;
    const file = new File(directory, name);
    if (file.exists) throw new Error('Cover file already exists');
    try {
        await picked.result.copy(file);
        const {width, height} = await Image.getSize(file.uri);
        if (!width || !height) throw new Error('Invalid image');
        return entry;
    } catch (error) {
        discardLocalFolderCover(entry);
        throw error;
    }
}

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
                if (typeof entry === 'string' && folderCoverUri(entry)) {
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
        if (typeof existing === 'string' && existing !== entry) discardLocalFolderCover(existing);
        return entry;
    });
}
