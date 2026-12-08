import type { ChapterSource, EpisodeInfo, FunscriptInfo, LibraryResponse, PersonCredit, PlaylistInfo, TrackInfo, TrickplayInfo, VideoKind } from '../../shared/types';
import { buildAlbums, buildSeasons } from '../../shared/albums';
import { buildPeople } from '../../shared/people';
import { normalizeChapters } from '../../shared/chapters';
import { parseFunscriptName, type FunscriptSuffixes } from '../../shared/funscriptNames';
import type { HappyFunscriptListing, JellyfinItemDto, JellyfinPlaylist } from './dto';

const TICKS_PER_SECOND = 10_000_000;

/** Preferred storyboard thumbnail width; the closest resolution Jellyfin generated is used. */
const PREFERRED_TRICKPLAY_WIDTH = 320;

export interface MapOptions {
    funscriptSuffixes: FunscriptSuffixes;
    chapterSourcePriority: readonly ChapterSource[];
}

const basename = (path: string): string => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);

function stem(filename: string): string {
    const dot = filename.lastIndexOf('.');
    return dot > 0 ? filename.slice(0, dot) : filename;
}

/** Tags and genres both act as HAPPY tags: Jellyfin reads multi-value ID3 genres automatically, tags only from NFO or its editor. */
function tagsOf(item: JellyfinItemDto): string[] {
    const seen = new Map<string, string>();
    for (const tag of [...(item.Tags ?? []), ...(item.Genres ?? [])]) {
        const trimmed = tag.trim();
        if (trimmed && !seen.has(trimmed.toLowerCase())) seen.set(trimmed.toLowerCase(), trimmed);
    }
    return [...seen.values()];
}

function funscriptsOf(scripts: HappyFunscriptListing[string] | undefined, suffixes: FunscriptSuffixes): FunscriptInfo[] {
    const result: FunscriptInfo[] = [];
    for (const script of scripts ?? []) {
        const parsed = parseFunscriptName(script.FileName, suffixes);
        if (!parsed) continue;
        result.push({
            key: script.Key,
            filename: script.FileName,
            type: parsed.type,
            ...(parsed.sub ? { sub: parsed.sub } : {}),
        });
    }
    return result.sort((a, b) => a.filename.localeCompare(b.filename));
}

/** Names of the people with one of Jellyfin's `People` roles, in Jellyfin's order, each once. */
function peopleOf(item: JellyfinItemDto, role: string): string[] {
    const names = (item.People ?? [])
        .filter((person) => person.Type === role)
        .map((person) => person.Name?.trim() ?? '')
        .filter(Boolean);
    return [...new Set(names)];
}

function uniqueTrimmed(names: readonly string[]): string[] {
    return [...new Set(names.map((name) => name.trim()).filter(Boolean))];
}

/** Directors, or else producers: films and episodes have no artists. */
function crewOf(item: JellyfinItemDto): string[] {
    const directors = peopleOf(item, 'Director');
    return directors.length ? directors : peopleOf(item, 'Producer');
}

/**
 * The individual artists. Audiobook libraries list each author as a person, while their
 * `Artists` and `AlbumArtist` may be one joined string or only the first author.
 */
function artistsOf(item: JellyfinItemDto): string[] {
    const authors = peopleOf(item, 'Author');
    if (authors.length) return authors;
    const artists = uniqueTrimmed(item.Artists ?? []);
    if (artists.length) return artists;
    const albumArtist = item.AlbumArtist?.trim();
    return albumArtist ? [albumArtist] : crewOf(item);
}

/** Display artist: the authors, else the album artist, the artists, the directors or else the producers. */
function artistOf(item: JellyfinItemDto): string {
    const authors = peopleOf(item, 'Author');
    if (authors.length) return authors.join(', ');
    return item.AlbumArtist?.trim() || uniqueTrimmed(item.Artists ?? []).join(', ') || crewOf(item).join(', ');
}

/**
 * Everyone Jellyfin credits on the item, each name once: its people (actors, directors, authors, …)
 * and then its music artists and album artists. Entries without an item id are left out: they have
 * no Jellyfin page.
 */
export function creditsOf(item: JellyfinItemDto): PersonCredit[] {
    const credits = new Map<string, PersonCredit>();
    const add = (id: string | null | undefined, name: string | null | undefined, role: string, imageTag: string | null): void => {
        const trimmed = name?.trim();
        if (!id || !trimmed || credits.has(trimmed.toLowerCase())) return;
        credits.set(trimmed.toLowerCase(), { id, name: trimmed, role, imageTag });
    };
    for (const person of item.People ?? []) add(person.Id, person.Name, person.Type?.trim() || 'Person', person.PrimaryImageTag ?? null);
    for (const artist of item.ArtistItems ?? []) add(artist.Id, artist.Name, 'Artist', null);
    for (const artist of item.AlbumArtists ?? []) add(artist.Id, artist.Name, 'Artist', null);
    return [...credits.values()];
}

function kindOf(item: JellyfinItemDto): VideoKind | undefined {
    if (item.Type === 'Movie') return 'movie';
    if (item.Type === 'Episode') return 'episode';
    return undefined;
}

function episodeOf(item: JellyfinItemDto): EpisodeInfo {
    return {
        seriesId: item.SeriesId ?? '',
        seriesName: item.SeriesName?.trim() ?? '',
        seasonId: item.SeasonId ?? '',
        seasonName: item.SeasonName?.trim() ?? '',
        season: item.ParentIndexNumber ?? null,
        episode: item.IndexNumber ?? null,
        seriesArtworkTag: item.SeriesPrimaryImageTag ?? null,
    };
}

/** The resolution closest to {@link PREFERRED_TRICKPLAY_WIDTH} of the first media source. */
export function trickplayOf(item: JellyfinItemDto): TrickplayInfo | undefined {
    for (const [mediaSourceId, resolutions] of Object.entries(item.Trickplay ?? {})) {
        const best = Object.entries(resolutions)
            .map(([resolution, info]) => ({ resolution: Number(resolution), info }))
            .filter(({ resolution, info }) => Number.isFinite(resolution) && info.ThumbnailCount > 0 && info.Interval > 0)
            .sort((a, b) => Math.abs(a.resolution - PREFERRED_TRICKPLAY_WIDTH) - Math.abs(b.resolution - PREFERRED_TRICKPLAY_WIDTH))[0];
        if (!best) continue;
        return {
            mediaSourceId,
            resolution: best.resolution,
            width: best.info.Width,
            height: best.info.Height,
            columns: best.info.TileWidth,
            rows: best.info.TileHeight,
            count: best.info.ThumbnailCount,
            intervalSeconds: best.info.Interval / 1000,
        };
    }
    return undefined;
}

/** Maps one Jellyfin item to a HAPPY track, or null for anything that is not audio or video. */
export function toTrack(item: JellyfinItemDto, scripts: HappyFunscriptListing[string] | undefined, options: MapOptions): TrackInfo | null {
    const type = item.MediaType === 'Video' ? 'video' : item.MediaType === 'Audio' ? 'audio' : null;
    if (!type) return null;

    const filename = item.Path ? basename(item.Path) : '';
    const durationSeconds = Math.max(0, Math.floor((item.RunTimeTicks ?? 0) / TICKS_PER_SECOND));
    const artworkTag = item.ImageTags?.Primary ?? null;
    const albumArtist = item.AlbumArtist?.trim();
    const people = creditsOf(item);
    const track: TrackInfo = {
        id: item.Id,
        type,
        title: item.Name?.trim() || stem(filename) || item.Id,
        filename,
        description: item.Overview ?? '',
        artist: artistOf(item),
        artists: artistsOf(item),
        ...(albumArtist ? { albumArtist } : {}),
        album: item.Album?.trim() ?? '',
        ...(item.AlbumId ? { albumId: item.AlbumId } : {}),
        ...(people.length ? { people } : {}),
        year: item.ProductionYear ? String(item.ProductionYear) : '',
        trackNumber: item.IndexNumber ?? null,
        hasArtwork: artworkTag !== null,
        artworkTag,
        durationSeconds,
        funscripts: funscriptsOf(scripts, options.funscriptSuffixes),
        tags: tagsOf(item),
        isFavorite: item.UserData?.IsFavorite === true,
    };

    // Funscript chapters need the script files, so they are resolved once the track is opened.
    if (options.chapterSourcePriority.includes('embedded') && item.Chapters?.length) {
        const chapters = normalizeChapters(
            item.Chapters.map((c) => ({ name: c.Name ?? '', start: c.StartPositionTicks / TICKS_PER_SECOND })),
            durationSeconds,
        );
        if (chapters.length) {
            track.chapters = chapters;
            track.chaptersSource = 'embedded';
        }
    }

    const trickplay = type === 'video' ? trickplayOf(item) : undefined;
    if (trickplay) track.trickplay = trickplay;
    const kind = type === 'video' ? kindOf(item) : undefined;
    if (kind) track.kind = kind;
    if (kind === 'episode') track.episode = episodeOf(item);
    return track;
}

export function toPlaylist(playlist: JellyfinPlaylist, tracksById: Map<string, TrackInfo>): PlaylistInfo {
    const entries = playlist.entries
        .map((entry) => tracksById.get(entry.Id))
        .filter((track): track is TrackInfo => track !== undefined)
        .map((track, order) => ({ order, trackId: track.id, title: track.title, artist: track.artist, album: track.album }));
    return {
        id: playlist.item.Id,
        name: playlist.item.Name?.trim() || 'Playlist',
        year: playlist.item.ProductionYear ? String(playlist.item.ProductionYear) : '',
        durationSeconds: entries.reduce((sum, entry) => sum + (tracksById.get(entry.trackId)?.durationSeconds ?? 0), 0),
        entries,
        isFavorite: playlist.item.UserData?.IsFavorite === true,
        canDelete: playlist.item.CanDelete === true,
    };
}

/**
 * Builds the in-memory library from Jellyfin items, the plugin's funscript listing and playlists.
 * `favoritePeopleIds` are the people and music artists the user marked as favorites.
 */
export function buildLibrary(
    items: readonly JellyfinItemDto[],
    funscripts: HappyFunscriptListing,
    playlists: readonly JellyfinPlaylist[],
    options: MapOptions,
    favoritePeopleIds: ReadonlySet<string> = new Set(),
): LibraryResponse {
    const media = items
        .map((item) => toTrack(item, funscripts[item.Id], options))
        .filter((track): track is TrackInfo => track !== null);
    const tracksById = new Map(media.map((track) => [track.id, track]));
    return {
        tracks: media.filter((track) => track.type === 'audio'),
        videos: media.filter((track) => track.type === 'video'),
        albums: [...buildAlbums(media), ...buildSeasons(media)],
        playlists: playlists.map((playlist) => toPlaylist(playlist, tracksById)).filter((playlist) => playlist.entries.length > 0),
        people: buildPeople(media, favoritePeopleIds),
    };
}
