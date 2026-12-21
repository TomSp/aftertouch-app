import AsyncStorage from '@react-native-async-storage/async-storage';
import {useEffect, useState} from 'react';
import {getPlaybackTarget} from './libraryApi';
import {isLibraryBreadcrumbs, isLibraryBrowsePath, type LibraryBreadcrumb} from './libraryState';

export type LibraryFavorite = {
    path: string;
    name: string;
    isDir: boolean;
    image: string;
    details: string;
    parentFolderName?: string;
    breadcrumbs?: LibraryBreadcrumb[];
    unavailableOn?: string[];
};

const STORAGE_PREFIX = 'aftertouch.library.favorites.';
const listeners = new Set<(source: string, entries: LibraryFavorite[]) => void>();
let pendingOperation: Promise<unknown> = Promise.resolve();

function isFavorite(entry: unknown): entry is LibraryFavorite {
    return !!entry && typeof entry === 'object'
        && 'path' in entry && typeof entry.path === 'string' && isLibraryBrowsePath(entry.path)
        && 'name' in entry && typeof entry.name === 'string' && !!entry.name.trim()
        && 'image' in entry && typeof entry.image === 'string'
        && 'details' in entry && typeof entry.details === 'string'
        && (!('parentFolderName' in entry) || typeof entry.parentFolderName === 'string')
        && (!('breadcrumbs' in entry) || isLibraryBreadcrumbs(entry.breadcrumbs))
        && (!('unavailableOn' in entry) || (Array.isArray(entry.unavailableOn)
            && entry.unavailableOn.every((device) => typeof device === 'string')))
        && 'isDir' in entry && (entry.isDir === true
            || (entry.isDir === false && !!getPlaybackTarget(entry.path, entry.name)));
}

async function readFavorites(source: string) {
    const stored = await AsyncStorage.getItem(STORAGE_PREFIX + source);
    if (!stored) return [];
    try {
        const entries: unknown = JSON.parse(stored);
        if (!Array.isArray(entries)) return [];
        const byPath = new Map<string, LibraryFavorite>();
        for (const entry of entries) {
            if (isFavorite(entry) && !byPath.has(entry.path)) byPath.set(entry.path, entry);
        }
        return [...byPath.values()];
    } catch {
        return [];
    }
}

function queueFavorites<T>(run: () => Promise<T>) {
    const operation = pendingOperation.then(run);
    pendingOperation = operation.catch(() => undefined);
    return operation;
}

export function loadFavorites(source: string) {
    return queueFavorites(() => readFavorites(source));
}

export function updateFavorites<T>(
    source: string,
    update: (entries: LibraryFavorite[]) => T
) {
    return queueFavorites(async () => {
        const entries = await readFavorites(source);
        const result = update(entries);
        await AsyncStorage.setItem(STORAGE_PREFIX + source, JSON.stringify(entries));
        for (const listener of listeners) listener(source, entries);
        return result;
    });
}

export function useLibraryFavorites(source: string) {
    const [snapshot, setSnapshot] = useState<{source: string; entries?: LibraryFavorite[]; error?: string}>();

    useEffect(() => {
        if (!source) return;
        let active = true;
        const listener = (changedSource: string, entries: LibraryFavorite[]) => {
            if (changedSource === source) setSnapshot({source, entries});
        };
        listeners.add(listener);
        void loadFavorites(source).then((entries) => {
            if (active) listener(source, entries);
        }).catch(() => {
            if (active) setSnapshot({source, error: 'Unable to load favorites.'});
        });
        return () => {
            active = false;
            listeners.delete(listener);
        };
    }, [source]);

    return snapshot?.source === source ? snapshot : undefined;
}
