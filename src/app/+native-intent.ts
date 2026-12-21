import {clearSharedPayloads, getSharedPayloads} from 'expo-sharing';
import {Alert, Platform} from 'react-native';
import {deliverAmazonCoverShare, rememberAmazonCoverTarget, restoreAmazonCoverTarget} from '../library/amazonCoverShare';
import {extractAmazonProductLink} from '../library/coverArt';

let nextShareRouteId = 0;

export async function redirectSystemPath({path, initial}: {path: string; initial: boolean}) {
    const shareIntent = /^aftertouch:\/\/expo-sharing\/?$/.test(path);
    const startingAtHome = initial && (path === '/' || /^aftertouch:\/\/?\/?$/.test(path));
    if (Platform.OS !== 'android' || (!shareIntent && !startingAtHome)) return path;

    const fallback = shareIntent ? (initial ? '/' : null) : path;
    try {
        const shared = getSharedPayloads();
        const text = shared.find((item) => item.shareType === 'text' || item.shareType === 'url')?.value;
        if (!text && !initial) return fallback;
        const sharedLink = text ? extractAmazonProductLink(text) : undefined;
        if (text && !sharedLink) {
            clearSharedPayloads();
            Alert.alert('Amazon cover art', 'Share an Amazon.de product or short link.');
            return fallback;
        }

        const target = await restoreAmazonCoverTarget();
        if (sharedLink && !target) {
            clearSharedPayloads();
            Alert.alert('Amazon cover art', 'Open Find cover art in a library folder and start an Amazon search first.');
            return fallback;
        }
        const link = sharedLink ?? (target?.pendingLink ? extractAmazonProductLink(target.pendingLink) : undefined);
        if (!target || !link) return fallback;
        if (sharedLink) {
            // A recreated Activity can lose the native share before the cover picker mounts.
            await rememberAmazonCoverTarget({...target, pendingLink: link.href});
            clearSharedPayloads();
        }

        const share = {target, link: link.href};
        if (!initial && deliverAmazonCoverShare(share)) return null;

        const params = new URLSearchParams({
            ip_address: target.deviceId,
            name: target.deviceName,
            shared_cover: String(++nextShareRouteId)
        });
        if (target.favoriteRoot) params.set('favorite', encodeURIComponent(target.favoriteRoot));
        return '/library?' + params;
    } catch {
        if (shareIntent) Alert.alert('Amazon cover art', 'Unable to open the shared link.');
        return fallback;
    }
}
