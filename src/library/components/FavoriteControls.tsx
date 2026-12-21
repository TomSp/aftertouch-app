import {useEffect, useState, type ReactNode} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {updateFavorites, type LibraryFavorite} from '../libraryFavorites';

export function useFavoriteChanges(source: string) {
    const [lastChange, setLastChange] = useState<{source: string; entry: LibraryFavorite; previousIndex: number}>();
    const [error, setError] = useState<string>();
    const [saving, setSaving] = useState(false);
    const notice = lastChange?.source === source ? lastChange : undefined;

    useEffect(() => {
        if (!notice) return;
        const timer = setTimeout(() => setLastChange(undefined), 5000);
        return () => clearTimeout(timer);
    }, [notice]);

    async function change(entry: LibraryFavorite, undoIndex?: number) {
        if (!source || saving) return;
        setSaving(true);
        setError(undefined);
        try {
            const result = await updateFavorites(source, (entries) => {
                const index = entries.findIndex(({path}) => path === entry.path);
                const original = entries[index] ?? entry;
                const shouldRemove = undoIndex === undefined ? index >= 0 : undoIndex === -1;
                if (shouldRemove && index >= 0) {
                    entries.splice(index, 1);
                } else if (!shouldRemove && index === -1) {
                    entries.splice(undoIndex ?? 0, 0, entry);
                }
                return {source, entry: original, previousIndex: index};
            });
            setLastChange(undoIndex === undefined ? result : undefined);
        } catch {
            setError('Unable to save favorites.');
        } finally {
            setSaving(false);
        }
    }

    return {
        saving,
        added: !error && notice?.previousIndex === -1,
        message: error ?? (notice && (notice.previousIndex === -1 ? 'Added to Favorites' : 'Removed from Favorites')),
        toggle: (entry: LibraryFavorite) => void change(entry),
        undo: notice ? () => void change(notice.entry, notice.previousIndex) : undefined
    };
}

export function FavoriteStar({name, saved, disabled, onPress}: {
    name: string;
    saved: boolean;
    disabled: boolean;
    onPress: () => void;
}) {
    return (
        <Pressable accessibilityRole="button"
                   accessibilityLabel={saved ? 'Remove ' + name + ' from Favorites' : 'Add ' + name + ' to Favorites'}
                   accessibilityState={{selected: saved}} disabled={disabled} onPress={onPress} style={styles.star}>
            <Text style={[styles.icon, saved && styles.saved]}>{saved ? '★' : '☆'}</Text>
        </Pressable>
    );
}

export function FavoriteNotice({message, bottomInset, disabled, onUndo}: {
    message?: ReactNode;
    bottomInset: number;
    disabled: boolean;
    onUndo?: () => void;
}) {
    if (!message) return null;
    return (
        <View style={[styles.notice, {bottom: bottomInset + 12}]}>
            <Text accessibilityLiveRegion="polite" style={styles.message}>{message}</Text>
            {onUndo ? (
                <Pressable accessibilityRole="button" disabled={disabled} onPress={onUndo} style={styles.undo}>
                    <Text style={styles.undoText}>Undo</Text>
                </Pressable>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    star: {alignItems: 'center', height: 44, justifyContent: 'center', width: 44},
    icon: {color: '#f5f5f5', fontSize: 26},
    saved: {color: '#fbbf24'},
    notice: {alignItems: 'center', backgroundColor: '#111827', borderColor: '#4b5563', borderRadius: 10, borderWidth: 1,
        flexDirection: 'row', gap: 12, left: 16, minHeight: 48, paddingHorizontal: 12, position: 'absolute', right: 16},
    message: {color: '#f5f5f5', flex: 1, fontSize: 15},
    undo: {justifyContent: 'center', minHeight: 44, paddingHorizontal: 4},
    undoText: {color: '#f87171', fontSize: 16, fontWeight: '600'}
});
