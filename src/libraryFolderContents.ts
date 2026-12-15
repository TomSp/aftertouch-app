import AsyncStorage from '@react-native-async-storage/async-storage';
import {isPlayableTrack, type LibraryItem} from './libraryApi';

type FolderContents = 'tracks' | 'empty' | 'other';
export type FolderClassification = {contents: FolderContents; checkedAt: number};

const FOLDER_CONTENTS_KEY_PREFIX = 'aftertouch.library.contents.';

function getFolderContents(items: LibraryItem[]): FolderContents {
    if (items.some(isPlayableTrack)) return 'tracks';
    return items.length === 0 ? 'empty' : 'other';
}

function isFolderContents(value: unknown): value is FolderContents {
    return value === 'tracks' || value === 'empty' || value === 'other';
}

export async function restoreFolderContents(libraryUrl: string): Promise<Record<string, FolderClassification | undefined>> {
    try {
        const stored = await AsyncStorage.getItem(FOLDER_CONTENTS_KEY_PREFIX + libraryUrl);
        const cached: unknown = stored ? JSON.parse(stored) : null;
        if (cached && typeof cached === 'object' && !Array.isArray(cached)) {
            const classifications: Record<string, FolderClassification> = {};
            for (const [path, entry] of Object.entries(cached as Record<string, unknown>)) {
                if (isFolderContents(entry)) {
                    classifications[libraryUrl + path] = {contents: entry, checkedAt: 0};
                } else if (entry && typeof entry === 'object' && 'contents' in entry && isFolderContents(entry.contents)
                    && 'checkedAt' in entry && typeof entry.checkedAt === 'number') {
                    classifications[libraryUrl + path] = {contents: entry.contents, checkedAt: entry.checkedAt};
                }
            }
            return classifications;
        }
    } catch {
        // Browsing can continue without cached classifications.
    }
    return {};
}

export function cacheFolderContents(libraryUrl: string, path: string, entries: LibraryItem[]): FolderClassification {
    const classification = {contents: getFolderContents(entries), checkedAt: Date.now()};
    void AsyncStorage.mergeItem(FOLDER_CONTENTS_KEY_PREFIX + libraryUrl, JSON.stringify({[path]: classification})).catch(() => undefined);
    return classification;
}
