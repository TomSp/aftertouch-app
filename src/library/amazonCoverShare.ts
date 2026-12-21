import AsyncStorage from '@react-native-async-storage/async-storage';
import {isLibraryBreadcrumbs, type LibraryBreadcrumb} from './libraryState';

type AmazonCoverTarget = {
    deviceId: string;
    deviceName: string;
    path: string;
    album: string;
    artist: string;
    pendingLink?: string;
    favoriteRoot?: string;
    folderName?: string;
    breadcrumbs?: LibraryBreadcrumb[];
};
export type AmazonCoverShare = {target: AmazonCoverTarget; link: string};

const STORAGE_KEY = 'aftertouch.library.amazonCoverTarget';
const receivers = new Set<(share: AmazonCoverShare) => boolean>();

export async function rememberAmazonCoverTarget(target: AmazonCoverTarget) {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(target));
}

export async function restoreAmazonCoverTarget() {
    const stored = await AsyncStorage.getItem(STORAGE_KEY);
    if (!stored) return;

    const target = JSON.parse(stored) as Partial<AmazonCoverTarget> | null;
    if (target && typeof target.deviceId === 'string' && target.deviceId
        && typeof target.deviceName === 'string' && typeof target.path === 'string' && target.path.startsWith('/browse?')
        && typeof target.album === 'string' && typeof target.artist === 'string'
        && (target.pendingLink === undefined || typeof target.pendingLink === 'string')
        && (target.favoriteRoot === undefined || typeof target.favoriteRoot === 'string')
        && (target.folderName === undefined || typeof target.folderName === 'string')
        && (target.breadcrumbs === undefined || isLibraryBreadcrumbs(target.breadcrumbs))) {
        return target as AmazonCoverTarget;
    }
}

export function forgetAmazonCoverTarget() {
    return AsyncStorage.removeItem(STORAGE_KEY);
}

export function subscribeToAmazonCoverShares(receiver: (share: AmazonCoverShare) => boolean) {
    receivers.add(receiver);
    return () => { receivers.delete(receiver); };
}

export function deliverAmazonCoverShare(share: AmazonCoverShare) {
    for (const receive of receivers) {
        if (receive(share)) return true;
    }
    return false;
}

