import { artistFilterNames } from './libraryFiltering';
import type { PersonInfo, TrackInfo } from './types';

/** Readable names of Jellyfin's role types; others show as Jellyfin names them. */
const ROLE_LABELS: Record<string, string> = {
    GuestStar: 'Guest star',
    AlbumArtist: 'Album artist',
};

export function roleLabel(role: string): string {
    return ROLE_LABELS[role] ?? role;
}

/**
 * The people and music artists credited on `media`, one per name (case-insensitive), sorted by
 * name. Each lists every item the artist filter finds for that name, so the profile page plays
 * what the filter shows. `favoriteIds` holds the Jellyfin ids the user marked as favorites.
 */
export function buildPeople(media: readonly TrackInfo[], favoriteIds: ReadonlySet<string> = new Set()): PersonInfo[] {
    interface Entry {
        person: PersonInfo;
        roleCounts: Map<string, number>;
    }
    const byName = new Map<string, Entry>();
    for (const track of media) {
        for (const credit of track.people ?? []) {
            const key = credit.name.toLowerCase();
            let entry = byName.get(key);
            if (!entry) {
                entry = {
                    person: {
                        id: credit.id,
                        name: credit.name,
                        roles: [],
                        imageTag: credit.imageTag,
                        mayHaveImage: credit.imageTag !== null || credit.role === 'Artist',
                        trackIds: [],
                        isFavorite: favoriteIds.has(credit.id),
                    },
                    roleCounts: new Map(),
                };
                byName.set(key, entry);
            } else if (!entry.person.imageTag && credit.imageTag) {
                // The same name as a Person and a MusicArtist: prefer the item with a picture.
                entry.person.id = credit.id;
                entry.person.imageTag = credit.imageTag;
                entry.person.mayHaveImage = true;
            }
            if (favoriteIds.has(credit.id)) entry.person.isFavorite = true;
            entry.roleCounts.set(credit.role, (entry.roleCounts.get(credit.role) ?? 0) + 1);
        }
    }
    for (const track of media) {
        const seen = new Set<string>();
        for (const name of artistFilterNames(track)) {
            const key = name.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            byName.get(key)?.person.trackIds.push(track.id);
        }
    }
    return [...byName.values()]
        .map(({ person, roleCounts }) => ({
            ...person,
            roles: [...roleCounts.entries()].sort((a, b) => b[1] - a[1]).map(([role]) => role),
        }))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
}
