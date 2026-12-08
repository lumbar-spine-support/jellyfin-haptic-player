import type { AlbumInfo, FunscriptType, PersonCredit, PlaylistInfo, TrackInfo } from './types';

/** What the artist filter looks at on a track. */
export interface ArtistFilterable {
  artists?: readonly string[];
  people?: readonly Pick<PersonCredit, 'name'>[];
}

/** Names the artist filter matches on a track: its artists and every person Jellyfin credits. */
export function artistFilterNames(track: ArtistFilterable): string[] {
  return [...(track.artists ?? []), ...(track.people ?? []).map((person) => person.name)];
}

export const LIBRARY_SORT_FIELDS = ['title', 'artist', 'year', 'duration', 'type'] as const;
export type LibrarySortField = typeof LIBRARY_SORT_FIELDS[number];
/** A sort field, or a random order that is reshuffled on demand. */
export const LIBRARY_SORT_MODES = [...LIBRARY_SORT_FIELDS, 'shuffle'] as const;
export type LibrarySortMode = typeof LIBRARY_SORT_MODES[number];

export interface SortableLibraryItem {
  typeLabel: string;
  title: string;
  artist: string;
  year: string;
  durationSeconds: number;
}

/**
 * How albums of more than one track appear in the library: as album and tracks, only as the album,
 * or only as their tracks. Albums of a single track are not a grouping and always show as the track only.
 */
export const ALBUM_DISPLAY_MODES = ['albums-tracks', 'albums', 'tracks'] as const;
export type AlbumDisplayMode = typeof ALBUM_DISPLAY_MODES[number];

export function isAlbumDisplayMode(value: unknown): value is AlbumDisplayMode {
  return (ALBUM_DISPLAY_MODES as readonly unknown[]).includes(value);
}

/** An album groups tracks only when it has more than one. */
export function isGroupingAlbum(album: Pick<AlbumInfo, 'trackIds'>): boolean {
  return album.trackIds.length > 1;
}

/** Ids of the tracks that belong to an album of more than one track. */
export function groupedTrackIds(albums: readonly Pick<AlbumInfo, 'trackIds'>[]): Set<string> {
  const ids = new Set<string>();
  for (const album of albums) {
    if (isGroupingAlbum(album)) for (const id of album.trackIds) ids.add(id);
  }
  return ids;
}

/**
 * Drops what `mode` hides: the tracks of grouping albums ('albums') or the grouping albums
 * themselves ('tracks'). Single-track albums are always dropped, in every mode, since their track
 * shows instead. `allAlbums` decides which tracks are grouped, so a track stays hidden even when
 * its album is filtered out.
 */
export function applyAlbumDisplay<A extends Pick<AlbumInfo, 'trackIds'>, T extends Pick<TrackInfo, 'id'>>(
  mode: AlbumDisplayMode,
  albums: readonly A[],
  tracks: readonly T[],
  allAlbums: readonly Pick<AlbumInfo, 'trackIds'>[],
): { albums: A[]; tracks: T[] } {
  if (mode === 'tracks') return { albums: [], tracks: [...tracks] };
  const grouping = albums.filter(isGroupingAlbum);
  if (mode === 'albums') {
    const grouped = groupedTrackIds(allAlbums);
    return { albums: grouping, tracks: tracks.filter((track) => !grouped.has(track.id)) };
  }
  return { albums: grouping, tracks: [...tracks] };
}

/**
 * The media filter each item belongs to; every item has exactly one. Movies and TV (episodes and
 * seasons) have their own, so `videos` holds only the videos that are neither.
 */
export const MEDIA_CATEGORIES = ['albums', 'tracks', 'playlists', 'videos', 'movies', 'series'] as const;
export type MediaCategory = typeof MEDIA_CATEGORIES[number];

export function trackCategory(track: Pick<TrackInfo, 'type' | 'kind'>): MediaCategory {
  if (track.type === 'audio') return 'tracks';
  if (track.kind === 'movie') return 'movies';
  if (track.kind === 'episode') return 'series';
  return 'videos';
}

export function albumCategory(album: Pick<AlbumInfo, 'kind'>): MediaCategory {
  return album.kind === 'season' ? 'series' : 'albums';
}

/**
 * {@link applyAlbumDisplay} with music albums and TV seasons each under their own mode: `seasonMode`
 * decides between seasons and episodes, `albumMode` for everything else.
 */
export function applyGroupDisplay<A extends Pick<AlbumInfo, 'trackIds' | 'kind'>, T extends Pick<TrackInfo, 'id' | 'kind'>>(
  albumMode: AlbumDisplayMode,
  seasonMode: AlbumDisplayMode,
  albums: readonly A[],
  tracks: readonly T[],
  allAlbums: readonly Pick<AlbumInfo, 'trackIds' | 'kind'>[],
): { albums: A[]; tracks: T[] } {
  const isSeason = (album: Pick<AlbumInfo, 'kind'>): boolean => album.kind === 'season';
  const music = applyAlbumDisplay(albumMode, albums.filter((a) => !isSeason(a)),
    tracks.filter((t) => t.kind !== 'episode'), allAlbums.filter((a) => !isSeason(a)));
  const seasons = applyAlbumDisplay(seasonMode, albums.filter(isSeason),
    tracks.filter((t) => t.kind === 'episode'), allAlbums.filter(isSeason));
  return { albums: [...music.albums, ...seasons.albums], tracks: [...music.tracks, ...seasons.tracks] };
}

function sortValue(item: SortableLibraryItem, field: LibrarySortField): string | number {
  if (field === 'type') return item.typeLabel;
  if (field === 'duration') return item.durationSeconds;
  return item[field];
}

const isEmptySortValue = (value: string | number): boolean => value === '' || value === 0;

/** Sorts items by one field; empty values always go last and ties fall back to title. */
export function sortLibraryItems<T extends SortableLibraryItem>(
  items: readonly T[],
  field: LibrarySortField,
  asc: boolean,
): T[] {
  const compareText = (a: string, b: string): number =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  return [...items].sort((a, b) => {
    const va = sortValue(a, field);
    const vb = sortValue(b, field);
    const emptyA = isEmptySortValue(va);
    const emptyB = isEmptySortValue(vb);
    if (emptyA !== emptyB) return emptyA ? 1 : -1;
    let cmp = 0;
    if (!emptyA) {
      cmp = typeof va === 'number' && typeof vb === 'number' ? va - vb : compareText(String(va), String(vb));
      if (!asc) cmp = -cmp;
    }
    return cmp !== 0 ? cmp : compareText(a.title, b.title);
  });
}

/** 32-bit FNV-1a hash of `text`, mixed with `seed`. */
function seededHash(text: string, seed: number): number {
  let hash = (0x811c9dc5 ^ seed) >>> 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  // Final avalanche so seeds that differ in few bits still give unrelated orders.
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b) >>> 0;
  hash ^= hash >>> 13;
  return hash >>> 0;
}

/**
 * Orders items randomly for `seed`. Each item's place depends only on its key and the seed, so
 * filtering keeps the remaining items in the same relative order; a new seed reshuffles.
 */
export function shuffleLibraryItems<T>(items: readonly T[], seed: number, key: (item: T) => string): T[] {
  return items
    .map((item) => ({ item, rank: seededHash(key(item), seed), key: key(item) }))
    .sort((a, b) => a.rank - b.rank || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ item }) => item);
}

/** Prefix marking an active filter entry as an artist filter rather than a real file tag. */
export const ARTIST_TAG_PREFIX = 'artist:';

export function makeArtistTag(artist: string): string {
  return `${ARTIST_TAG_PREFIX}${artist}`;
}

export function isArtistTag(tag: string): boolean {
  return tag.toLowerCase().startsWith(ARTIST_TAG_PREFIX);
}

export function artistTagValue(tag: string): string {
  return isArtistTag(tag) ? tag.slice(ARTIST_TAG_PREFIX.length) : tag;
}

/** Splits a list of active filter entries into plain tags and artist names. */
export function splitActiveTags(activeTags: readonly string[]): { tags: string[]; artists: string[] } {
  const tags: string[] = [];
  const artists: string[] = [];
  for (const entry of activeTags) {
    if (isArtistTag(entry)) artists.push(artistTagValue(entry));
    else tags.push(entry);
  }
  return { tags, artists };
}

/** Tags not yet selected, excluding artist entries, narrowed by a case-insensitive query. */
export function filterAvailableTags(
  allTags: readonly string[],
  activeTags: readonly string[],
  query: string,
): string[] {
  const selected = new Set(activeTags.map((tag) => tag.toLowerCase()));
  const q = query.trim().toLowerCase();
  return allTags.filter((tag) =>
    !isArtistTag(tag) && !selected.has(tag.toLowerCase()) && (!q || tag.toLowerCase().includes(q)));
}

/** Tags that start with anything but a Latin letter (digits, symbols, other scripts) group under this. */
export const TAG_LETTER_OTHER = '#';

/** The letter a tag is listed under: its first letter without accents, upper-cased, or `#`. */
export function tagLetter(tag: string): string {
  const first = tag.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').charAt(0).toUpperCase();
  return first >= 'A' && first <= 'Z' ? first : TAG_LETTER_OTHER;
}

/**
 * Groups tags by `tagLetter()`: `#` first, then A–Z, keeping the given order inside a group.
 * Letters without tags get no group.
 */
export function groupTagsByLetter(tags: readonly string[]): { letter: string; tags: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const tag of tags) {
    const letter = tagLetter(tag);
    const group = groups.get(letter);
    if (group) group.push(tag);
    else groups.set(letter, [tag]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === TAG_LETTER_OTHER ? -1 : b === TAG_LETTER_OTHER ? 1 : a < b ? -1 : a > b ? 1 : 0))
    .map(([letter, list]) => ({ letter, tags: list }));
}

/**
 * Lower-cased tags that can still be added to `activeTags` with at least one album, track,
 * playlist or video left matching (the items `countMediaMatches` counts). Albums and playlists
 * carry the tags and artists of all their tracks.
 */
export function reachableTags(
  library: {
    tracks: readonly TrackInfo[];
    videos: readonly TrackInfo[];
    albums: readonly Pick<AlbumInfo, 'trackIds'>[];
    playlists: readonly Pick<PlaylistInfo, 'entries'>[];
  },
  activeTags: readonly string[],
): Set<string> {
  const { tags, artists } = splitActiveTags(activeTags);
  const required = tags.map((tag) => tag.toLowerCase());
  const tracksById = new Map([...library.tracks, ...library.videos].map((track) => [track.id, track]));
  const reachable = new Set<string>();
  const collect = (trackIds: Iterable<string>): void => {
    const itemTags = new Set<string>();
    const itemArtists: string[] = [];
    for (const trackId of trackIds) {
      const track = tracksById.get(trackId);
      if (!track) continue;
      for (const tag of track.tags) itemTags.add(tag.toLowerCase());
      itemArtists.push(...artistFilterNames(track));
    }
    if (!required.every((tag) => itemTags.has(tag)) || !matchesArtists(itemArtists, artists)) return;
    for (const tag of itemTags) reachable.add(tag);
  };
  for (const track of [...library.tracks, ...library.videos]) collect([track.id]);
  for (const album of library.albums) collect(album.trackIds);
  for (const playlist of library.playlists) collect(playlist.entries.map((entry) => entry.trackId));
  return reachable;
}

export type MediaCounts = Record<MediaCategory, number>;

/**
 * Counts items per media type matching `activeTags` (tags and artists). Single-track albums are not
 * counted as albums, since the library shows them as their track. TV series count their episodes,
 * as audio counts album tracks.
 */
export function countMediaMatches(
  library: {
    tracks: readonly TrackInfo[];
    videos: readonly TrackInfo[];
    albums: readonly AlbumInfo[];
    playlists: readonly PlaylistInfo[];
  },
  activeTags: readonly string[],
): MediaCounts {
  const tracksById = new Map([...library.tracks, ...library.videos].map((track) => [track.id, track]));
  const counts = emptyMediaCounts();
  counts.albums = library.albums.filter((album) =>
    album.kind !== 'season' && isGroupingAlbum(album) && albumMatchesActiveTags(album, tracksById, activeTags)).length;
  counts.playlists = library.playlists.filter((playlist) => playlistMatchesActiveTags(playlist, tracksById, activeTags)).length;
  counts.tracks = library.tracks.filter((track) => trackMatchesActiveTags(track.tags, activeTags, artistFilterNames(track))).length;
  for (const video of library.videos) {
    if (trackMatchesActiveTags(video.tags, activeTags, artistFilterNames(video))) counts[trackCategory({ type: 'video', kind: video.kind })]++;
  }
  return counts;
}

export function emptyMediaCounts(): MediaCounts {
  return { albums: 0, tracks: 0, playlists: 0, videos: 0, movies: 0, series: 0 };
}

/**
 * {@link countMediaMatches} for every artist filter at once: what each name (lower-cased) would
 * find next to the plain tags in `activeTags`. One pass over the library, however many people.
 */
export function countMediaByArtist(
  library: {
    tracks: readonly TrackInfo[];
    videos: readonly TrackInfo[];
    albums: readonly AlbumInfo[];
    playlists: readonly PlaylistInfo[];
  },
  activeTags: readonly string[],
): Map<string, MediaCounts> {
  const { tags } = splitActiveTags(activeTags);
  const tracksById = new Map([...library.tracks, ...library.videos].map((track) => [track.id, track]));
  const result = new Map<string, MediaCounts>();
  const add = (names: Iterable<string>, category: MediaCategory): void => {
    for (const name of new Set([...names].map((n) => n.toLowerCase()))) {
      let counts = result.get(name);
      if (!counts) {
        counts = emptyMediaCounts();
        result.set(name, counts);
      }
      counts[category]++;
    }
  };
  const namesOf = (trackIds: Iterable<string>): string[] =>
    [...trackIds].flatMap((id) => { const track = tracksById.get(id); return track ? artistFilterNames(track) : []; });
  for (const album of library.albums) {
    if (album.kind === 'season' || !isGroupingAlbum(album) || !albumMatchesActiveTags(album, tracksById, tags)) continue;
    add(namesOf(album.trackIds), 'albums');
  }
  for (const playlist of library.playlists) {
    if (!playlistMatchesActiveTags(playlist, tracksById, tags)) continue;
    add(namesOf(playlist.entries.map((entry) => entry.trackId)), 'playlists');
  }
  for (const track of [...library.tracks, ...library.videos]) {
    if (trackMatchesActiveTags(track.tags, tags)) add(artistFilterNames(track), trackCategory(track));
  }
  return result;
}

/** Artist filters are OR-ed together: an item matches when any of its artists is one of them. */
function matchesArtists(available: Iterable<string>, artists: readonly string[]): boolean {
  if (artists.length === 0) return true;
  const normalized = new Set<string>();
  for (const artist of available) normalized.add(artist.toLowerCase());
  return artists.some((artist) => normalized.has(artist.toLowerCase()));
}

export function trackMatchesActiveTags(
  trackTags: readonly string[],
  activeTags: readonly string[],
  trackArtists: readonly string[] = [],
): boolean {
  if (activeTags.length === 0) return true;
  const { tags, artists } = splitActiveTags(activeTags);
  if (!matchesArtists(trackArtists, artists)) return false;
  const normalizedTrackTags = new Set(trackTags.map((tag) => tag.toLowerCase()));
  return tags.every((tag) => normalizedTrackTags.has(tag.toLowerCase()));
}

export function trackMatchesHapticFilters(
  track: Pick<TrackInfo, 'funscripts'>,
  allowedHapticTypes: readonly FunscriptType[],
): boolean {
  if (allowedHapticTypes.length === 0) return true;
  const available = new Set(track.funscripts.map((funscript) => funscript.type));
  return allowedHapticTypes.every((type) => available.has(type));
}

export function albumMatchesActiveTags(
  album: Pick<AlbumInfo, 'trackIds'>,
  tracksById: Map<string, Pick<TrackInfo, 'tags' | 'funscripts'> & ArtistFilterable>,
  activeTags: readonly string[],
): boolean {
  if (activeTags.length === 0) return true;
  const { tags, artists } = splitActiveTags(activeTags);
  const available = new Set<string>();
  const availableArtists = new Set<string>();
  for (const trackId of album.trackIds) {
    const track = tracksById.get(trackId);
    if (!track) continue;
    for (const artist of artistFilterNames(track)) availableArtists.add(artist);
    for (const tag of track.tags) {
      available.add(tag.toLowerCase());
    }
  }
  if (!matchesArtists(availableArtists, artists)) return false;
  return tags.every((tag) => available.has(tag.toLowerCase()));
}

export function albumMatchesHapticFilters(
  album: Pick<AlbumInfo, 'trackIds'>,
  tracksById: Map<string, Pick<TrackInfo, 'funscripts'>>,
  allowedHapticTypes: readonly FunscriptType[],
): boolean {
  if (allowedHapticTypes.length === 0) return true;
  const available = new Set<FunscriptType>();
  for (const trackId of album.trackIds) {
    const track = tracksById.get(trackId);
    if (!track) continue;
    for (const funscript of track.funscripts) {
      available.add(funscript.type);
    }
  }
  return allowedHapticTypes.every((type) => available.has(type));
}

export function playlistMatchesActiveTags(
  playlist: Pick<PlaylistInfo, 'entries'>,
  tracksById: Map<string, Pick<TrackInfo, 'tags' | 'funscripts'> & ArtistFilterable>,
  activeTags: readonly string[],
): boolean {
  if (activeTags.length === 0) return true;
  const { tags, artists } = splitActiveTags(activeTags);
  const available = new Set<string>();
  const availableArtists = new Set<string>();
  for (const entry of playlist.entries) {
    const track = tracksById.get(entry.trackId);
    if (!track) continue;
    for (const artist of artistFilterNames(track)) availableArtists.add(artist);
    for (const tag of track.tags) {
      available.add(tag.toLowerCase());
    }
  }
  if (!matchesArtists(availableArtists, artists)) return false;
  return tags.every((tag) => available.has(tag.toLowerCase()));
}

export function playlistMatchesHapticFilters(
  playlist: Pick<PlaylistInfo, 'entries'>,
  tracksById: Map<string, Pick<TrackInfo, 'funscripts'>>,
  allowedHapticTypes: readonly FunscriptType[],
): boolean {
  if (allowedHapticTypes.length === 0) return true;
  const available = new Set<FunscriptType>();
  for (const entry of playlist.entries) {
    const track = tracksById.get(entry.trackId);
    if (!track) continue;
    for (const funscript of track.funscripts) {
      available.add(funscript.type);
    }
  }
  return allowedHapticTypes.every((type) => available.has(type));
}

/** Albums are grouped client-side and have no Jellyfin favorite of their own: one favorite track makes the album one. */
export function albumHasFavorite(
  album: Pick<AlbumInfo, 'trackIds'>,
  tracksById: Map<string, Pick<TrackInfo, 'isFavorite'>>,
): boolean {
  return album.trackIds.some((trackId) => tracksById.get(trackId)?.isFavorite === true);
}
