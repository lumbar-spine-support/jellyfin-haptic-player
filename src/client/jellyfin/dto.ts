/** The subset of Jellyfin's API shapes HAPPY reads. Jellyfin serializes JSON in PascalCase. */

export interface JellyfinTrickplayDto {
    Width: number;
    Height: number;
    /** Thumbnails per sheet row. */
    TileWidth: number;
    /** Thumbnail rows per sheet. */
    TileHeight: number;
    ThumbnailCount: number;
    /** Milliseconds between thumbnails. */
    Interval: number;
}

export interface JellyfinChapterDto {
    StartPositionTicks: number;
    Name?: string | null;
}

/** The signed-in user's data on an item (`EnableUserData=true`). */
export interface JellyfinUserDataDto {
    IsFavorite?: boolean | null;
}

/** One entry of an item's `People` (`Fields=People`); `Type` is e.g. `Director`, `Producer`, `Actor`, `Author`. */
export interface JellyfinPersonDto {
    Id?: string | null;
    Name?: string | null;
    Type?: string | null;
    PrimaryImageTag?: string | null;
}

/** `NameGuidPair`: a linked item such as a music artist. */
export interface JellyfinNameIdDto {
    Id?: string | null;
    Name?: string | null;
}

/** `BaseItemDto`, requested with `Fields=Path,Tags,Genres,Overview,Chapters,Trickplay,People`. */
export interface JellyfinItemDto {
    Id: string;
    Name?: string | null;
    Type: string;
    MediaType?: string | null;
    Path?: string | null;
    Overview?: string | null;
    Tags?: string[] | null;
    Genres?: string[] | null;
    Album?: string | null;
    AlbumArtist?: string | null;
    Artists?: string[] | null;
    /** The MusicArtist items of `Artists` and `AlbumArtist`. */
    ArtistItems?: JellyfinNameIdDto[] | null;
    AlbumArtists?: JellyfinNameIdDto[] | null;
    AlbumId?: string | null;
    ProductionYear?: number | null;
    /** Track number, or the episode number of an episode. */
    IndexNumber?: number | null;
    /** Season number of an episode. */
    ParentIndexNumber?: number | null;
    SeriesName?: string | null;
    SeriesId?: string | null;
    SeriesPrimaryImageTag?: string | null;
    SeasonId?: string | null;
    SeasonName?: string | null;
    People?: JellyfinPersonDto[] | null;
    /** 100 ns ticks. */
    RunTimeTicks?: number | null;
    ImageTags?: Record<string, string> | null;
    Chapters?: JellyfinChapterDto[] | null;
    /** Media source id → resolution (thumbnail width) → sheet layout. */
    Trickplay?: Record<string, Record<string, JellyfinTrickplayDto>> | null;
    UserData?: JellyfinUserDataDto | null;
    /** Only with `Fields=CanDelete`. */
    CanDelete?: boolean;
}

/** `GET /System/Info/Public`; Jellyfin's web client needs the server id in its links. */
export interface JellyfinPublicSystemInfo {
    Id?: string | null;
}

export interface JellyfinItemsResult {
    Items: JellyfinItemDto[];
}

export interface JellyfinAuthResult {
    AccessToken: string;
    User: { Id: string; Name: string };
}

/** `GET /Happy/Funscripts` of the HAPPY plugin: item id → scripts next to that item's file. */
export type HappyFunscriptListing = Record<string, { Key: string; FileName: string }[]>;

/** A Jellyfin playlist with its entries, in playlist order. */
export interface JellyfinPlaylist {
    item: JellyfinItemDto;
    entries: JellyfinItemDto[];
}
