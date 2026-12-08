import { qs } from '../../utils/html';
import { fetchLibrary, FALLBACK_ART_DATA_URI, applyPlaylistCover, renderAlbumArt, renderPersonArt, renderTrackArt } from '../../api';
import { buildUrl, trackHref, detailHref } from '../../router';
import { renderHapticIcons, ROLE_ICON_CLASSES, ROLE_LABELS } from '../haptic/icons';
import { formatHoursMinutes } from '../../utils/formatTime';
import { classifyArtAspect } from '../../utils/artAspect';
import {
    albumHasFavorite,
    albumMatchesActiveTags,
    albumCategory,
    albumMatchesHapticFilters,
    applyGroupDisplay,
    artistFilterNames,
    artistTagValue,
    countMediaByArtist,
    countMediaMatches,
    filterAvailableTags,
    groupTagsByLetter,
    isArtistTag,
    LIBRARY_SORT_MODES,
    makeArtistTag,
    playlistMatchesActiveTags,
    playlistMatchesHapticFilters,
    reachableTags,
    shuffleLibraryItems,
    sortLibraryItems,
    trackCategory,
    trackMatchesActiveTags,
    trackMatchesHapticFilters,
    type AlbumDisplayMode,
    type MediaCategory,
    type LibrarySortMode,
    type MediaCounts,
    type SortableLibraryItem,
} from '../../../shared/libraryFiltering';
import { roleLabel } from '../../../shared/people';
import type { AlbumInfo, LibraryResponse, PersonInfo, PlaylistInfo, TrackInfo, FunscriptType } from '../../../shared/types';
import {
    cardHtml,
    emptyStateHtml,
    personCardHtml,
    tagChipActiveHtml,
    tagChipArtistActiveHtml,
} from './templates';
import { createFavoriteButton, type FavoriteItem } from './favorites';
import { createQueueMenu, type ItemMenuOptions } from './queueMenu';
import { albumMediaType, createMediaRow, createTrackRow, mediaTypeCell, MEDIA_TYPE_ICONS, MEDIA_TYPE_LABELS, trackMediaType, type MediaType } from './mediaRows';
import { trackTitle } from './titles';

type LibraryViewMode = 'grid' | 'list' | 'tags' | 'people';
/** The views that show media; "Apply filter" on a person returns to the last of them. */
type ContentViewMode = Exclude<LibraryViewMode, 'people'>;

const isContentViewMode = (value: unknown): value is ContentViewMode =>
    value === 'grid' || value === 'list' || value === 'tags';

/** A single media entry, rendered as a card in grid view and a row in list view. */
interface LibraryRow extends SortableLibraryItem {
    /** Pairs an item's card with its row so a view switch can morph one into the other. */
    morphKey: string;
    buildCard(): HTMLElement;
    buildRow(): HTMLElement;
}

interface FilterOption {
    key: string;
    label: string;
    icon: string;
}

const MEDIA_FILTERS = [
    { key: 'albums', label: 'Albums', icon: MEDIA_TYPE_ICONS.album },
    { key: 'tracks', label: 'Audio', icon: MEDIA_TYPE_ICONS.audio },
    { key: 'playlists', label: 'Playlists', icon: MEDIA_TYPE_ICONS.playlist },
    { key: 'videos', label: 'Videos', icon: MEDIA_TYPE_ICONS.video },
    { key: 'movies', label: 'Movies', icon: MEDIA_TYPE_ICONS.movie },
    { key: 'series', label: 'TV series', icon: MEDIA_TYPE_ICONS.episode },
] as const satisfies readonly (FilterOption & { key: MediaCategory })[];
type MediaFilterKey = MediaCategory;

/** As the tag view's badges name them; a person card shows the types it has items of. */
const PERSON_COUNT_LABELS: Record<MediaCategory, string> = {
    albums: 'Albums', tracks: 'Audio', playlists: 'Playlists', videos: 'Videos', movies: 'Movies', series: 'TV episodes',
};

/** Offered only when the library holds items of that type. */
const OPTIONAL_MEDIA_FILTERS: ReadonlySet<MediaFilterKey> = new Set(['movies', 'series']);

/** Every file has an Auto script when the plugin generates them, so filtering by it would select nothing. */
const HAPTIC_TYPES = (Object.keys(ROLE_LABELS) as FunscriptType[]).filter((type) => type !== 'auto');

const SORT_LABELS: Record<LibrarySortMode, string> = {
    title: 'Title',
    artist: 'Artist',
    year: 'Year',
    duration: 'Duration',
    type: 'Type',
    shuffle: 'Shuffle',
};

const randomSeed = (): number => Math.floor(Math.random() * 0x100000000);

export interface LibraryCallbacks {
    openTrack(trackId: string): void;
    openAlbum(albumId: string): void;
    openPlaylist(playlistId: string): void;
    openPerson(personId: string): void;
    navigateTo(url: string): void;
    isLibraryRoute(): boolean;
    showLibrary(): void;
}

const VIEW_KEY = 'happy-view-mode';
const CONTENT_VIEW_KEY = 'happy-content-view-mode';
const LIBRARY_FILTERS_KEY = 'happy-library-filters';
const LIBRARY_SORT_KEY = 'happy-library-sort';
const CARD_SQUARE_GRID_CLASSES = 'col-6 col-sm-3 col-lg-2 col-xl-2 col-xxl-2';
const CARD_LANDSCAPE_GRID_CLASSES = 'col-12 col-sm-6 col-lg-4 col-xl-4 col-xxl-4';
const RENDER_BATCH_SIZE = 48;

export class Library {
    private readonly callbacks: LibraryCallbacks;

    // DOM elements
    private readonly libraryControls = qs<HTMLElement>('#library-controls');
    private readonly libraryViewToggle = qs<HTMLElement>('#library-view-toggle');
    private readonly grid = qs<HTMLElement>('#track-grid');
    private readonly table = qs<HTMLElement>('#track-table');
    private readonly list = qs<HTMLElement>('#track-list');
    private batchObservers: IntersectionObserver[] = [];
    /** Per container, appends its next batch and returns whether more are left. */
    private readonly batchAppenders = new Map<HTMLElement, () => boolean>();
    private tagLetterObserver: IntersectionObserver | null = null;
    private readonly btnGrid = qs<HTMLElement>('#btn-view-grid');
    private readonly btnList = qs<HTMLElement>('#btn-view-list');
    private readonly btnTags = qs<HTMLElement>('#btn-view-tags');
    private readonly btnPeople = qs<HTMLElement>('#btn-view-people');
    private readonly peopleGrid = qs<HTMLElement>('#people-grid');
    private readonly tagView = qs<HTMLElement>('#tag-view');
    private readonly tagViewSelected = qs<HTMLElement>('#tag-view-selected');
    private readonly tagViewAvailable = qs<HTMLElement>('#tag-view-available');
    private readonly tagViewCounts = qs<HTMLElement>('#tag-view-counts');
    private readonly searchInput = qs<HTMLInputElement>('#search-input');
    private readonly activeTagsEl = qs<HTMLElement>('#active-tags');
    private readonly loading = qs<HTMLElement>('#loading');
    private readonly error = qs<HTMLElement>('#error-msg');
    private readonly navbarHomeLink = qs<HTMLAnchorElement>('#navbar-home');
    private readonly favoritesToggle = qs<HTMLButtonElement>('#filter-favorites-toggle');

    // State
    private tracks: TrackInfo[] = [];
    private videos: TrackInfo[] = [];
    private albums: AlbumInfo[] = [];
    private playlists: PlaylistInfo[] = [];
    private people: PersonInfo[] = [];
    private searchQuery = '';
    private activeTags: string[] = [];
    private sortField: LibrarySortMode = 'title';
    private sortAsc = true;
    /** Order of the 'shuffle' sort; a new seed reshuffles. */
    private shuffleSeed = randomSeed();
    /** Empty means every media type is shown. */
    private mediaFilters = new Set<MediaFilterKey>();
    /** Items must provide every selected haptic type; empty means no haptic filter. */
    private hapticFilters = new Set<FunscriptType>();
    /** Only the user's Jellyfin favorites (albums: those containing one). */
    private favoritesOnly = false;
    private currentViewMode: LibraryViewMode = 'grid';
    private lastContentView: ContentViewMode = 'grid';
    private loaded = false;
    private forceSquareArtwork = false;
    private largePortraitArtwork = true;
    private wideLandscapeArtwork = true;
    private albumDisplay: AlbumDisplayMode = 'albums-tracks';
    private seasonDisplay: AlbumDisplayMode = 'albums-tracks';

    constructor(callbacks: LibraryCallbacks) {
        this.callbacks = callbacks;
    }

    // ── Public API ─────────────────────────────────────────────────────────────

    async load(): Promise<void> {
        if (!this.grid || !this.list) return;
        try {
            const data: LibraryResponse = await fetchLibrary();
            this.tracks = data.tracks;
            this.videos = data.videos;
            this.albums = data.albums;
            this.playlists = data.playlists;
            this.people = data.people;
            this.bindMediaFilterMenu();
            this.render();
            this.loaded = true;
            this.applyViewModeVisibility();
            this.renderActiveTags();
            this.loading?.remove();
        } catch (err) {
            this.loading?.remove();
            if (this.error) {
                this.error.textContent = `Failed to load library: ${String(err)}`;
                this.error.classList.remove('d-none');
            }
            console.error(err);
        }
    }

    render(): void {
        if (!this.grid || !this.list) return;
        this.batchObservers.forEach((o) => o.disconnect());
        this.batchObservers = [];
        this.batchAppenders.clear();
        this.grid.innerHTML = '';
        this.list.innerHTML = '';
        this.renderPeople();
        const isSearching = this.searchQuery.length > 0;

        const shows = (key: MediaFilterKey): boolean => this.mediaFilters.size === 0 || this.mediaFilters.has(key);
        const filteredAlbums = this.getFilteredAlbums().filter((album) => shows(albumCategory(album)));
        const visiblePlaylists = shows('playlists') ? this.getFilteredPlaylists() : [];
        const filteredMedia = this.filterTrackList(this.allMedia()).filter((track) => shows(trackCategory(track)));
        const { albums: visibleAlbums, tracks: visibleMedia } =
            applyGroupDisplay(this.albumDisplay, this.seasonDisplay, filteredAlbums, filteredMedia, this.albums);
        const tracksById = new Map(this.allMedia().map((track) => [track.id, track]));

        if (visibleMedia.length === 0 && visibleAlbums.length === 0 && visiblePlaylists.length === 0) {
            const hasActiveFilter = this.mediaFilters.size > 0 || this.hapticFilters.size > 0 || this.favoritesOnly;
            const msg = (isSearching || hasActiveFilter) ? 'No items match your search or filters.' : 'No media files found in the media directory.';
            this.grid.innerHTML = emptyStateHtml({ message: msg });
            return;
        }

        const rows: LibraryRow[] = [
            ...visibleAlbums.map((album) => ({
                morphKey: `album-${album.id}`,
                typeLabel: MEDIA_TYPE_LABELS[albumMediaType(album)],
                title: album.title,
                artist: album.artist ?? '',
                year: album.year,
                durationSeconds: album.durationSeconds,
                buildCard: () => this.createAlbumCard(album, tracksById),
                buildRow: () => this.createAlbumRow(album, tracksById),
            })),
            ...visiblePlaylists.map((playlist) => ({
                morphKey: `playlist-${playlist.id}`,
                typeLabel: 'Playlist',
                title: playlist.name,
                artist: this.playlistArtists(playlist),
                year: '',
                durationSeconds: playlist.durationSeconds,
                buildCard: () => this.createPlaylistCard(playlist, tracksById),
                buildRow: () => this.createPlaylistRow(playlist, tracksById),
            })),
            ...visibleMedia.map((track) => ({
                morphKey: `track-${track.id}`,
                typeLabel: MEDIA_TYPE_LABELS[trackMediaType(track)],
                title: trackTitle(track),
                artist: track.artist,
                year: track.year ?? '',
                durationSeconds: track.durationSeconds,
                buildCard: () => this.createTrackCard(track),
                buildRow: () => createTrackRow(track, () => this.callbacks.openTrack(track.id)),
            })),
        ];

        const sorted = this.sortField === 'shuffle'
            ? shuffleLibraryItems(rows, this.shuffleSeed, (row) => row.morphKey)
            : sortLibraryItems(rows, this.sortField, this.sortAsc);
        const keyed = (key: string, build: () => HTMLElement) => (): HTMLElement => {
            const el = build();
            el.dataset.morphKey = key;
            return el;
        };
        this.appendInBatches(this.grid, sorted.map((row) => keyed(row.morphKey, row.buildCard)));
        this.appendInBatches(this.list, sorted.map((row) => keyed(row.morphKey, row.buildRow)));
    }

    /**
     * Runs a view switch as a View Transition: the art of each item visible in the outgoing view
     * morphs into the same item's art in the incoming one, and everything else
     * cross-fades. Without View Transitions support, or with reduced motion, the switch is instant.
     */
    private morphView(update: () => void): void {
        if (typeof document.startViewTransition !== 'function'
            || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            update();
            return;
        }
        const container = (): HTMLElement | null =>
            this.currentViewMode === 'grid' ? this.grid : this.currentViewMode === 'list' ? this.list : null;
        const items = (): NodeListOf<HTMLElement> | [] =>
            container()?.querySelectorAll<HTMLElement>(':scope > [data-morph-key]') ?? [];
        let named: HTMLElement[] = [];
        const setNames = (item: HTMLElement, index: number): void => {
            for (const part of item.querySelectorAll<HTMLElement>('[data-morph]')) {
                part.style.viewTransitionName = `morph-${part.dataset.morph}-${index}`;
                named.push(part);
            }
        };
        const clearNames = (): void => {
            for (const part of named) part.style.viewTransitionName = '';
            named = [];
        };

        // Name only on-screen items: every named element costs a snapshot, and names must be unique.
        const names = new Map<string, number>();
        let anchor: { key: string; top: number } | null = null;
        for (const item of items()) {
            const rect = item.getBoundingClientRect();
            if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
            const key = item.dataset.morphKey ?? '';
            anchor ??= { key, top: rect.top };
            setNames(item, names.size);
            names.set(key, names.size);
        }

        const transition = document.startViewTransition(() => {
            clearNames();
            update();
            for (const item of items()) {
                const key = item.dataset.morphKey ?? '';
                // Keep the first visible item where it was so the morph stays on screen.
                if (key === anchor?.key) window.scrollBy(0, item.getBoundingClientRect().top - anchor.top);
                const index = names.get(key);
                if (index !== undefined) setNames(item, index);
            }
        });
        void transition.finished.finally(clearNames);
    }

    private appendInBatches(container: HTMLElement, builders: Array<() => HTMLElement>): void {
        const isTable = container.tagName === 'TBODY';
        const sentinel = document.createElement(isTable ? 'tr' : 'div');
        sentinel.setAttribute('aria-hidden', 'true');
        sentinel.style.height = '1px';
        if (isTable) sentinel.appendChild(document.createElement('td'));
        else sentinel.className = 'col-12 p-0';
        container.appendChild(sentinel);

        let next = 0;
        const observer = new IntersectionObserver((entries) => {
            if (isTable && this.currentViewMode !== 'list') return;
            if (entries.some((e) => e.isIntersecting)) appendBatch();
        }, { rootMargin: '800px' });
        const appendBatch = (): boolean => {
            const frag = document.createDocumentFragment();
            const end = Math.min(next + RENDER_BATCH_SIZE, builders.length);
            for (; next < end; next++) frag.appendChild(builders[next]());
            container.insertBefore(frag, sentinel);
            observer.unobserve(sentinel);
            if (next >= builders.length) {
                observer.disconnect();
                sentinel.remove();
            } else {
                // Re-observing fires a fresh callback if the sentinel is still in view.
                observer.observe(sentinel);
            }
            return next < builders.length;
        };
        this.batchObservers.push(observer);
        this.batchAppenders.set(container, appendBatch);
        appendBatch();
    }

    /** Renders batches of the active view until the page is tall enough to scroll to `top`. */
    renderUntilScrollable(top: number): void {
        const container = this.currentViewMode === 'grid' ? this.grid : this.currentViewMode === 'list' ? this.list
            : this.currentViewMode === 'people' ? this.peopleGrid : null;
        const appendBatch = container && this.batchAppenders.get(container);
        if (!appendBatch) return;
        const root = document.documentElement;
        while (root.scrollHeight < top + window.innerHeight && appendBatch());
    }

    private applyView(mode: LibraryViewMode): void {
        // Row batching pauses outside list view, and the people grid is only built in its own view:
        // re-render to resume or build them.
        const rerender = mode !== this.currentViewMode
            && (mode === 'list' || mode === 'people' || this.currentViewMode === 'people');
        this.currentViewMode = mode;
        localStorage.setItem(VIEW_KEY, mode);
        if (isContentViewMode(mode)) {
            this.lastContentView = mode;
            localStorage.setItem(CONTENT_VIEW_KEY, mode);
        }
        if (rerender && this.loaded) this.render();

        this.applyViewModeVisibility();
        this.btnGrid?.classList.toggle('active', mode === 'grid');
        this.btnList?.classList.toggle('active', mode === 'list');
        this.btnTags?.classList.toggle('active', mode === 'tags');
        this.btnPeople?.classList.toggle('active', mode === 'people');
        this.renderActiveTags();
    }

    bindControls(): void {
        const storedView = localStorage.getItem(VIEW_KEY);
        const viewMode: LibraryViewMode = isContentViewMode(storedView) || storedView === 'people' ? storedView : 'grid';
        const storedContentView = localStorage.getItem(CONTENT_VIEW_KEY);
        this.lastContentView = isContentViewMode(storedContentView) ? storedContentView
            : isContentViewMode(storedView) ? storedView : 'grid';

        const switchView = (mode: LibraryViewMode): void => {
            // Morph only on the library itself; the transition runs the update after a frame, so off
            // the library the switch must happen before navigating there.
            if (this.callbacks.isLibraryRoute()) {
                if (mode !== this.currentViewMode) this.morphView(() => this.applyView(mode));
                return;
            }
            this.applyView(mode);
            this.callbacks.navigateTo(buildUrl('library'));
        };
        this.btnGrid?.addEventListener('click', () => switchView('grid'));
        this.btnList?.addEventListener('click', () => switchView('list'));
        this.btnTags?.addEventListener('click', () => switchView('tags'));
        this.btnPeople?.addEventListener('click', () => switchView('people'));
        this.navbarHomeLink?.addEventListener('click', (event) => {
            event.preventDefault();
            this.callbacks.navigateTo(buildUrl('library'));
        });

        this.searchInput?.addEventListener('input', () => {
            this.searchQuery = this.searchInput?.value.trim() ?? '';
            this.renderTagSuggestions();
            this.render();
        });

        this.loadLibraryFilters();
        this.bindMediaFilterMenu();
        this.bindFilterMenu(
            'haptic',
            HAPTIC_TYPES.map((type) => ({ key: type, label: ROLE_LABELS[type], icon: `bi device-role-icon ${ROLE_ICON_CLASSES[type]}` })),
            this.hapticFilters as Set<string>,
            (key) => `haptic-${key}`,
            'Any haptics',
        );
        this.bindFavoritesFilter();
        this.bindSortControls();

        this.applyView(viewMode);
    }

    /**
     * "Apply filter" of a person: adds their artist filter and goes back to the media view used
     * last (cards, list or tags), clearing a name search that only made sense among people.
     */
    applyPersonFilter(name: string): void {
        if (this.searchInput) this.searchInput.value = '';
        this.searchQuery = '';
        if (this.currentViewMode === 'people') this.applyView(this.lastContentView);
        this.addTag(makeArtistTag(name));
    }

    renderActiveTags(): void {
        if (this.currentViewMode === 'tags') {
            this.renderTagView();
            return;
        }
        if (!this.activeTagsEl) return;
        const container = this.activeTagsEl;
        const label = container.querySelector('span.text-muted');
        container.innerHTML = '';
        if (label) container.appendChild(label);

        const q = this.searchQuery.trim();
        // Among people, the search narrows the cards by name instead.
        const suggested = q && this.currentViewMode !== 'people' ? this.getSuggestions(q) : [];

        const showList = this.activeTags.length > 0 || suggested.length > 0;
        if (!showList) {
            container.classList.add('d-none');
            return;
        }
        container.classList.remove('d-none');

        for (const tag of this.activeTags) container.appendChild(this.activeChip(tag));

        for (const suggestion of suggested) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'tag-chip tag-chip-suggestion';
            if (suggestion.artist) {
                const icon = document.createElement('i');
                icon.className = 'bi bi-person-fill';
                icon.setAttribute('aria-hidden', 'true');
                chip.appendChild(icon);
                chip.appendChild(document.createTextNode(` ${suggestion.label}`));
                chip.title = `Add artist filter: ${suggestion.label}`;
            } else {
                chip.textContent = suggestion.label;
                chip.title = `Add tag: ${suggestion.label}`;
            }
            chip.addEventListener('click', () => {
                if (this.searchInput) this.searchInput.value = '';
                this.searchQuery = '';
                this.addTag(suggestion.value);
            });
            container.appendChild(chip);
        }

        if (this.activeTags.length > 1) {
            const clearAll = document.createElement('button');
            clearAll.type = 'button';
            clearAll.className = 'tag-chip tag-chip-clear-all';
            clearAll.textContent = 'Clear all';
            clearAll.title = 'Clear all active tags';
            clearAll.addEventListener('click', () => {
                this.activeTags = [];
                this.callbacks.navigateTo(buildUrl('library'));
                this.renderActiveTags();
                this.render();
            });
            container.appendChild(clearAll);
        }
    }

    /** A selected tag or artist filter; clicking it removes the filter. */
    private activeChip(tag: string): HTMLButtonElement {
        const div = document.createElement('div');
        const artist = isArtistTag(tag) ? artistTagValue(tag) : null;
        div.innerHTML = artist === null ? tagChipActiveHtml({ tag }) : tagChipArtistActiveHtml({ artist });
        const chip = div.firstElementChild as HTMLButtonElement;
        chip.title = artist === null ? `Remove filter: ${tag}` : `Remove artist filter: ${artist}`;
        chip.addEventListener('click', () => this.removeTag(tag));
        return chip;
    }

    renderTagSuggestions(): void {
        this.renderActiveTags();
    }

    private renderTagView(): void {
        if (!this.tagViewSelected || !this.tagViewAvailable) return;
        this.tagViewSelected.innerHTML = '';
        this.tagViewAvailable.innerHTML = '';

        // Artist filters (e.g. a person's "Apply filter") narrow the tags and counts too, so they show here.
        const selected = this.activeTags;
        for (const tag of selected) this.tagViewSelected.appendChild(this.activeChip(tag));
        if (selected.length > 1) {
            const clearAll = document.createElement('button');
            clearAll.type = 'button';
            clearAll.className = 'tag-chip tag-chip-clear-all';
            clearAll.textContent = 'Clear all';
            clearAll.title = 'Clear all active tags';
            clearAll.addEventListener('click', () => {
                this.activeTags = [];
                this.callbacks.navigateTo(buildUrl('library', undefined, this.activeTags));
                this.renderActiveTags();
                this.render();
            });
            this.tagViewSelected.appendChild(clearAll);
        }
        this.tagViewSelected.classList.toggle('d-none', selected.length === 0);

        const library = { tracks: this.tracks, videos: this.videos, albums: this.albums, playlists: this.playlists };
        // Only offer tags that still leave something to show next to the ones already selected.
        const reachable = reachableTags(library, this.activeTags);
        const available = filterAvailableTags(this.getAllTags(), this.activeTags, this.searchQuery)
            .filter((tag) => reachable.has(tag.toLowerCase()));
        this.tagLetterObserver?.disconnect();
        const animate = typeof IntersectionObserver === 'function'
            && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        // A letter pops in once its group's first row scrolls into view.
        this.tagLetterObserver = animate ? new IntersectionObserver((entries, observer) => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                entry.target.classList.replace('tag-letter-group-pending', 'tag-letter-group-shown');
                observer.unobserve(entry.target);
            }
        }, { rootMargin: '0px 0px -24px 0px' }) : null;
        for (const { letter, tags } of groupTagsByLetter(available)) {
            const group = document.createElement('section');
            group.className = 'tag-letter-group';
            group.setAttribute('aria-label', letter);
            const label = document.createElement('div');
            label.className = 'tag-letter';
            label.setAttribute('aria-hidden', 'true');
            label.textContent = letter;
            const chips = document.createElement('div');
            chips.className = 'tag-letter-tags d-flex align-items-center flex-wrap gap-1';
            for (const tag of tags) {
                const chip = document.createElement('button');
                chip.type = 'button';
                chip.className = 'tag-chip tag-chip-suggestion';
                chip.textContent = tag;
                chip.title = `Add tag: ${tag}`;
                chip.addEventListener('click', () => {
                    if (this.searchInput) this.searchInput.value = '';
                    this.searchQuery = '';
                    this.addTag(tag);
                });
                chips.appendChild(chip);
            }
            group.append(label, chips);
            this.tagViewAvailable.appendChild(group);
            if (this.tagLetterObserver) {
                group.classList.add('tag-letter-group-pending');
                this.tagLetterObserver.observe(group);
            }
        }

        const counts = countMediaMatches(library, this.activeTags);
        const present = this.presentCategories();
        this.tagViewCounts?.querySelectorAll<HTMLElement>('[data-count]').forEach((el) => {
            const key = el.dataset.count as MediaFilterKey;
            el.textContent = String(counts[key] ?? 0);
            if (OPTIONAL_MEDIA_FILTERS.has(key)) el.parentElement?.classList.toggle('d-none', !present.has(key));
        });
    }

    addTag(tag: string): void {
        if (!tag) return;
        if (!this.activeTags.some((t) => t.toLowerCase() === tag.toLowerCase())) {
            this.activeTags = [...this.activeTags, tag];
        }
        const url = buildUrl('library', undefined, this.activeTags);
        history.pushState({}, '', url);
        this.callbacks.showLibrary();
    }

    setForceSquareArtwork(force: boolean): void {
        this.forceSquareArtwork = force;
    }

    setLargePortraitArtwork(large: boolean): void {
        this.largePortraitArtwork = large;
    }

    setWideLandscapeArtwork(wide: boolean): void {
        this.wideLandscapeArtwork = wide;
    }

    /** Re-renders a loaded library, since it changes which items are shown. */
    setAlbumDisplay(mode: AlbumDisplayMode): void {
        this.albumDisplay = mode;
        if (this.loaded) this.render();
    }

    /** As {@link setAlbumDisplay}, for TV seasons and their episodes. */
    setSeasonDisplay(mode: AlbumDisplayMode): void {
        this.seasonDisplay = mode;
        if (this.loaded) this.render();
    }

    /** Episode titles change with the "append series name" setting. */
    refreshTitles(): void {
        if (this.loaded) this.render();
    }

    setActiveTags(tags: string[]): void {
        this.activeTags = tags;
    }

    applyViewModeVisibility(): void {
        const mode = this.currentViewMode;
        const tags = mode === 'tags';
        this.grid?.classList.toggle('d-none', !this.loaded || mode !== 'grid');
        this.table?.classList.toggle('d-none', !this.loaded || mode !== 'list');
        this.peopleGrid?.classList.toggle('d-none', !this.loaded || mode !== 'people');
        this.tagView?.classList.toggle('d-none', !this.loaded || !tags);
        this.tagViewCounts?.classList.toggle('d-none', !this.loaded || !tags);
        // Media type, haptics, favorites and sort only apply to media.
        document.querySelectorAll<HTMLElement>('.library-filter-group')
            .forEach((el) => el.classList.toggle('d-none', tags || mode === 'people'));
        if (tags) this.activeTagsEl?.classList.add('d-none');
    }

    setControlsVisible(visible: boolean): void {
        if (visible) this.libraryControls?.classList.remove('d-none');
        else this.libraryControls?.classList.add('d-none');
    }

    setViewToggleVisible(visible: boolean): void {
        if (visible) this.libraryViewToggle?.classList.remove('d-none');
        else this.libraryViewToggle?.classList.add('d-none');
    }

    setContentVisible(visible: boolean): void {
        const hidden = !visible ? 'd-none' : '';
        if (hidden) {
            this.grid?.classList.add(hidden);
            this.table?.classList.add(hidden);
            this.peopleGrid?.classList.add(hidden);
        } else {
            this.grid?.classList.remove('d-none');
            this.table?.classList.remove('d-none');
            this.applyViewModeVisibility();
        }
    }

    allMedia(): TrackInfo[] {
        return [...this.tracks, ...this.videos];
    }

    getTrack(id: string): TrackInfo | undefined {
        return this.allMedia().find((t) => t.id === id);
    }

    getAlbum(id: string): AlbumInfo | undefined {
        return this.albums.find((a) => a.id === id);
    }

    getPlaylist(id: string): PlaylistInfo | undefined {
        return this.playlists.find((p) => p.id === id);
    }

    getPerson(id: string): PersonInfo | undefined {
        return this.people.find((p) => p.id === id);
    }

    /** Drops a playlist deleted from HAPPY, without reloading the library. */
    removePlaylist(id: string): void {
        this.playlists = this.playlists.filter((p) => p.id !== id);
        if (this.loaded) this.render();
    }

    /** Adds a playlist saved from HAPPY, or replaces it after an overwrite, without reloading the library. */
    upsertPlaylist(playlist: PlaylistInfo): void {
        const at = this.playlists.findIndex((p) => p.id === playlist.id);
        if (at >= 0) this.playlists[at] = playlist;
        else this.playlists.push(playlist);
        if (this.loaded) this.render();
    }

    /** Finds the album containing the given track, if any. */
    findAlbumForTrack(trackId: string): AlbumInfo | undefined {
        return this.albums.find((album) => album.trackIds.includes(trackId));
    }

    /** Finds the playlist containing the given track, if any. */
    findPlaylistForTrack(trackId: string): PlaylistInfo | undefined {
        return this.playlists.find((playlist) => playlist.entries.some((entry) => entry.trackId === trackId));
    }

    get activeTags_readonly(): readonly string[] {
        return this.activeTags;
    }

    // ── Private helpers ────────────────────────────────────────────────────────

    /** Stored as `{ [data-filter-type]: boolean }` so older saved filters keep working. */
    private loadLibraryFilters(): void {
        let parsed: Record<string, unknown> = {};
        try {
            parsed = JSON.parse(localStorage.getItem(LIBRARY_FILTERS_KEY) ?? '{}') as Record<string, unknown>;
        } catch { /* fall back to no filters */ }
        for (const { key } of MEDIA_FILTERS) if (parsed[key] === true) this.mediaFilters.add(key);
        for (const type of HAPTIC_TYPES) if (parsed[`haptic-${type}`] === true) this.hapticFilters.add(type);
        this.favoritesOnly = parsed.favorites === true;
        // Every media type selected is the same as none; keep the menu showing "All".
        if (this.mediaFilters.size === MEDIA_FILTERS.length) this.mediaFilters.clear();

        try {
            const sort = JSON.parse(localStorage.getItem(LIBRARY_SORT_KEY) ?? '{}') as { field?: unknown; asc?: unknown; seed?: unknown };
            if (LIBRARY_SORT_MODES.includes(sort.field as LibrarySortMode)) this.sortField = sort.field as LibrarySortMode;
            if (typeof sort.asc === 'boolean') this.sortAsc = sort.asc;
            if (typeof sort.seed === 'number' && Number.isInteger(sort.seed)) this.shuffleSeed = sort.seed;
        } catch { /* keep default sort */ }
    }

    private saveLibraryFilters(): void {
        const stored: Record<string, boolean> = {};
        for (const { key } of MEDIA_FILTERS) stored[key] = this.mediaFilters.has(key);
        for (const type of HAPTIC_TYPES) stored[`haptic-${type}`] = this.hapticFilters.has(type);
        stored.favorites = this.favoritesOnly;
        localStorage.setItem(LIBRARY_FILTERS_KEY, JSON.stringify(stored));
        localStorage.setItem(LIBRARY_SORT_KEY, JSON.stringify({ field: this.sortField, asc: this.sortAsc, seed: this.shuffleSeed }));
    }

    /** Media types the library holds items of. */
    private presentCategories(): Set<MediaFilterKey> {
        return new Set<MediaFilterKey>([...this.allMedia().map(trackCategory), ...this.albums.map(albumCategory)]);
    }

    /**
     * The media filter, offering movies and TV series only when the library has them. A saved
     * selection of a type the library lacks is dropped, so it cannot hide everything unseen.
     */
    private bindMediaFilterMenu(): void {
        const present = this.presentCategories();
        const options = MEDIA_FILTERS.filter(({ key }) => !OPTIONAL_MEDIA_FILTERS.has(key) || present.has(key));
        for (const key of [...this.mediaFilters]) {
            if (!options.some((option) => option.key === key)) this.mediaFilters.delete(key);
        }
        if (this.mediaFilters.size === options.length) this.mediaFilters.clear();
        this.bindFilterMenu('media', options, this.mediaFilters as Set<string>, (key) => key, 'All media');
    }

    /** Fills a filter dropdown with one checkbox per option plus a "show all" reset. */
    private bindFilterMenu(
        name: string,
        options: readonly FilterOption[],
        selected: Set<string>,
        filterType: (key: string) => string,
        allLabel: string,
    ): void {
        const menu = document.querySelector<HTMLElement>(`[data-filter-menu="${name}"]`);
        const summary = menu?.parentElement?.querySelector<HTMLElement>('[data-filter-summary]');
        const count = menu?.parentElement?.querySelector<HTMLElement>('[data-filter-count]');
        if (!menu) return;
        menu.innerHTML = '';

        const inputs: HTMLInputElement[] = [];
        const updateSummary = (): void => {
            if (!summary) return;
            const chosen = options.filter((o) => selected.has(o.key));
            if (chosen.length === 0) summary.textContent = allLabel;
            else if (chosen.length === 1) summary.textContent = chosen[0].label;
            else summary.textContent = `${chosen.length} selected`;
            if (count) count.textContent = chosen.length > 0 ? String(chosen.length) : '';
            menu.parentElement?.querySelector('.dropdown-toggle')?.classList.toggle('active', chosen.length > 0);
        };
        const changed = (): void => {
            if (name === 'media' && selected.size === options.length) {
                selected.clear();
                inputs.forEach((input) => { input.checked = false; });
            }
            updateSummary();
            this.saveLibraryFilters();
            this.render();
        };

        for (const option of options) {
            const li = document.createElement('li');
            const label = document.createElement('label');
            label.className = 'dropdown-item d-flex align-items-center gap-2';
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.className = 'form-check-input m-0';
            input.dataset.filterType = filterType(option.key);
            input.checked = selected.has(option.key);
            input.addEventListener('change', () => {
                if (input.checked) selected.add(option.key);
                else selected.delete(option.key);
                changed();
            });
            const icon = document.createElement('i');
            icon.className = option.icon;
            icon.setAttribute('aria-hidden', 'true');
            label.append(input, icon, document.createTextNode(option.label));
            li.appendChild(label);
            menu.appendChild(li);
            inputs.push(input);
        }

        const divider = document.createElement('li');
        divider.innerHTML = '<hr class="dropdown-divider">';
        const resetItem = document.createElement('li');
        const reset = document.createElement('button');
        reset.type = 'button';
        reset.className = 'dropdown-item';
        reset.textContent = allLabel;
        reset.addEventListener('click', () => {
            selected.clear();
            inputs.forEach((input) => { input.checked = false; });
            changed();
        });
        resetItem.appendChild(reset);
        menu.append(divider, resetItem);
        updateSummary();
    }

    private bindFavoritesFilter(): void {
        const button = this.favoritesToggle;
        if (!button) return;
        const update = (): void => {
            button.classList.toggle('active', this.favoritesOnly);
            button.setAttribute('aria-pressed', String(this.favoritesOnly));
            button.title = this.favoritesOnly ? 'Showing favorites only' : 'Show favorites only';
            const icon = button.querySelector('i');
            icon?.classList.toggle('bi-heart-fill', this.favoritesOnly);
            icon?.classList.toggle('bi-heart', !this.favoritesOnly);
        };
        button.addEventListener('click', () => {
            this.favoritesOnly = !this.favoritesOnly;
            update();
            this.saveLibraryFilters();
            this.render();
        });
        update();
    }

    private bindSortControls(): void {
        const menu = document.querySelector<HTMLElement>('#sort-field-menu');
        const setSort = (field: LibrarySortMode, asc: boolean): void => {
            this.sortField = field;
            this.sortAsc = asc;
            this.saveLibraryFilters();
            this.updateSortControls();
            this.render();
        };

        if (menu) {
            menu.innerHTML = '';
            for (const field of LIBRARY_SORT_MODES) {
                if (field === 'shuffle') {
                    const divider = document.createElement('li');
                    divider.innerHTML = '<hr class="dropdown-divider">';
                    menu.appendChild(divider);
                }
                const li = document.createElement('li');
                const item = document.createElement('button');
                item.type = 'button';
                item.className = 'dropdown-item';
                item.dataset.sortOption = field;
                item.textContent = SORT_LABELS[field];
                item.addEventListener('click', () => {
                    // Picking Shuffle again reshuffles, like the button next to it.
                    if (field === 'shuffle') this.shuffleSeed = randomSeed();
                    setSort(field, this.sortField === field ? this.sortAsc : true);
                });
                li.appendChild(item);
                menu.appendChild(li);
            }
        }
        document.querySelector('#sort-direction')?.addEventListener('click', () => {
            if (this.sortField !== 'shuffle') {
                setSort(this.sortField, !this.sortAsc);
                return;
            }
            this.shuffleSeed = randomSeed();
            this.saveLibraryFilters();
            this.render();
        });

        this.updateSortControls();
    }

    private updateSortControls(): void {
        const label = document.querySelector<HTMLElement>('#sort-field-label');
        if (label) label.textContent = SORT_LABELS[this.sortField];
        document.querySelector('#sort-field-toggle')?.setAttribute('title', `Sort by ${SORT_LABELS[this.sortField]}`);
        document.querySelectorAll<HTMLElement>('[data-sort-option]').forEach((item) => {
            item.classList.toggle('active', item.dataset.sortOption === this.sortField);
        });
        const direction = document.querySelector<HTMLElement>('#sort-direction');
        if (direction) {
            const shuffle = this.sortField === 'shuffle';
            const text = shuffle ? 'Shuffle again' : this.sortAsc ? 'Ascending' : 'Descending';
            const icon = shuffle ? 'bi-shuffle' : this.sortAsc ? 'bi-sort-up' : 'bi-sort-down';
            direction.title = text;
            direction.setAttribute('aria-label', text);
            direction.innerHTML = `<i class="bi ${icon}" aria-hidden="true"></i>`;
        }
    }

    private filterTrackList(list: TrackInfo[]): TrackInfo[] {
        let tracks = list;
        const allowedHapticTypes = [...this.hapticFilters];
        if (this.activeTags.length > 0) {
            tracks = tracks.filter((t) => trackMatchesActiveTags(t.tags, this.activeTags, artistFilterNames(t)));
        }
        if (allowedHapticTypes.length > 0) {
            tracks = tracks.filter((t) => trackMatchesHapticFilters(t, allowedHapticTypes));
        }
        if (this.favoritesOnly) {
            tracks = tracks.filter((t) => t.isFavorite);
        }
        if (this.searchQuery) {
            const q = this.searchQuery.toLowerCase();
            tracks = tracks.filter((t) =>
                t.title.toLowerCase().includes(q) ||
                t.artist.toLowerCase().includes(q) ||
                t.album.toLowerCase().includes(q) ||
                (t.episode?.seriesName.toLowerCase().includes(q) ?? false)
            );
        }
        return tracks;
    }

    private getFilteredAlbums(): AlbumInfo[] {
        let albums = this.albums;
        const tracksById = new Map(this.allMedia().map((track) => [track.id, track]));
        const allowedHapticTypes = [...this.hapticFilters];
        if (this.activeTags.length > 0) {
            albums = albums.filter((album) => albumMatchesActiveTags(album, tracksById, this.activeTags));
        }
        if (allowedHapticTypes.length > 0) {
            albums = albums.filter((album) => albumMatchesHapticFilters(album, tracksById, allowedHapticTypes));
        }
        if (this.favoritesOnly) {
            albums = albums.filter((album) => albumHasFavorite(album, tracksById));
        }
        if (this.searchQuery) {
            const q = this.searchQuery.toLowerCase();
            // With its tracks hidden, an album is what a search for one of them finds.
            const searchTracks = (a: AlbumInfo): boolean =>
                (a.kind === 'season' ? this.seasonDisplay : this.albumDisplay) === 'albums';
            albums = albums.filter((a) =>
                a.title.toLowerCase().includes(q) || (a.artist ?? '').toLowerCase().includes(q) ||
                (searchTracks(a) && a.trackIds.some((id) => tracksById.get(id)?.title.toLowerCase().includes(q)))
            );
        }
        return albums;
    }

    private getFilteredPlaylists(): PlaylistInfo[] {
        let playlists = this.playlists;
        const tracksById = new Map(this.allMedia().map((track) => [track.id, track]));
        const allowedHapticTypes = [...this.hapticFilters];
        if (this.activeTags.length > 0) {
            playlists = playlists.filter((playlist) => playlistMatchesActiveTags(playlist, tracksById, this.activeTags));
        }
        if (allowedHapticTypes.length > 0) {
            playlists = playlists.filter((playlist) => playlistMatchesHapticFilters(playlist, tracksById, allowedHapticTypes));
        }
        if (this.favoritesOnly) {
            playlists = playlists.filter((playlist) => playlist.isFavorite);
        }
        if (this.searchQuery) {
            const q = this.searchQuery.toLowerCase();
            playlists = playlists.filter((p) =>
                p.name.toLowerCase().includes(q) ||
                p.entries.some((entry) =>
                    entry.title.toLowerCase().includes(q) ||
                    entry.artist.toLowerCase().includes(q) ||
                    entry.album.toLowerCase().includes(q)
                )
            );
        }
        return playlists;
    }

    private getAllTags(): string[] {
        const set = new Set<string>();
        for (const track of this.allMedia()) {
            for (const tag of track.tags) set.add(tag);
        }
        return [...set].sort((a, b) => a.localeCompare(b));
    }

    /** Albums and playlists are built from tracks, so the tracks' artists and people cover theirs too. */
    private getAllArtists(): string[] {
        const byLower = new Map<string, string>();
        for (const track of this.allMedia()) {
            for (const artist of artistFilterNames(track)) {
                const trimmed = artist.trim();
                const key = trimmed.toLowerCase();
                if (trimmed && !byLower.has(key)) byLower.set(key, trimmed);
            }
        }
        return [...byLower.values()].sort((a, b) => a.localeCompare(b));
    }

    /** Artist suggestions are listed before tag suggestions. */
    private getSuggestions(query: string): { label: string; value: string; artist: boolean }[] {
        const q = query.toLowerCase();
        const isActive = (value: string): boolean =>
            this.activeTags.some((active) => active.toLowerCase() === value.toLowerCase());

        const artists = this.getAllArtists()
            .filter((artist) => artist.toLowerCase().includes(q) && !isActive(makeArtistTag(artist)))
            .map((artist) => ({ label: artist, value: makeArtistTag(artist), artist: true }));

        const tags = this.getAllTags()
            .filter((tag) => tag.toLowerCase().includes(q) && !isActive(tag))
            .map((tag) => ({ label: tag, value: tag, artist: false }));

        return [...artists, ...tags].slice(0, 10);
    }

    private removeTag(tag: string): void {
        this.activeTags = this.activeTags.filter((t) => t.toLowerCase() !== tag.toLowerCase());
        const url = buildUrl('library', undefined, this.activeTags);
        history.pushState({}, '', url);
        this.renderActiveTags();
        this.renderTagSuggestions();
        this.render();
    }

    // ── DOM builders ───────────────────────────────────────────────────────────

    private createAlbumCard(album: AlbumInfo, tracksById: Map<string, TrackInfo>): HTMLElement {
        const col = document.createElement('div');
        col.className = CARD_SQUARE_GRID_CLASSES;
        const artSrc = renderAlbumArt(album, tracksById);
        const artist = `${album.artist || 'Unknown'}`;
        const meta = this.buildCardMeta(albumMediaType(album), album.durationSeconds, album.year);
        col.innerHTML = cardHtml({
            href: detailHref('album', album.id),
            artSrc,
            fallbackArt: FALLBACK_ART_DATA_URI,
            altText: 'Album art',
            title: album.title,
            artist,
            ...meta
        });
        col.querySelector('a')?.addEventListener('click', (event) => {
            event.preventDefault();
            this.callbacks.openAlbum(album.id);
        });
        this.addCardActions(col, null, { label: album.title, trackIds: () => [...album.trackIds], jellyfinId: album.jellyfinId });
        this.applyCardAspect(col);
        return col;
    }

    private createTrackCard(track: TrackInfo): HTMLElement {
        const col = document.createElement('div');
        col.className = CARD_SQUARE_GRID_CLASSES;
        const artSrc = renderTrackArt(track);
        const artist = track.artist || 'Unknown';
        const meta = this.buildCardMeta(trackMediaType(track), track.durationSeconds, track.year);
        col.innerHTML = cardHtml({
            href: trackHref(track.id),
            artSrc,
            fallbackArt: FALLBACK_ART_DATA_URI,
            altText: 'Album art',
            title: trackTitle(track),
            artist: artist,
            ...meta
        });
        col.querySelector('a')?.addEventListener('click', (event) => {
            event.preventDefault();
            this.callbacks.openTrack(track.id);
        });
        this.addCardActions(col, track, { label: trackTitle(track), trackIds: () => [track.id], jellyfinId: track.id });
        this.applyCardAspect(col);
        return col;
    }

    /** Widens (landscape, 1×2) or enlarges (portrait, 2×2) the card once its artwork aspect is known. */
    private applyCardAspect(col: HTMLElement): void {
        if (this.forceSquareArtwork) return;
        const img = col.querySelector<HTMLImageElement>('img.track-art');
        if (!img) return;
        const apply = (): void => {
            if (img.src === FALLBACK_ART_DATA_URI) return;
            const aspect = classifyArtAspect(img.naturalWidth, img.naturalHeight);
            if (aspect === 'landscape' && this.wideLandscapeArtwork) col.className = `${CARD_LANDSCAPE_GRID_CLASSES} track-card-landscape`;
            else if (aspect === 'portrait' && this.largePortraitArtwork) col.classList.add('track-card-portrait');
        };
        if (img.complete && img.naturalWidth > 0) apply();
        else img.addEventListener('load', apply, { once: true });
    }


    private createPlaylistCard(playlist: PlaylistInfo, tracksById: Map<string, TrackInfo>): HTMLElement {
        const firstTrack = tracksById.get(playlist.entries[0]?.trackId ?? '');
        const artSrc = renderTrackArt(firstTrack);
        const artists = this.playlistArtists(playlist);
        const meta = this.buildCardMeta('playlist', playlist.durationSeconds);
        const col = document.createElement('div');
        col.className = CARD_SQUARE_GRID_CLASSES;
        col.innerHTML = cardHtml({
            href: detailHref('playlist', playlist.id),
            artSrc,
            fallbackArt: FALLBACK_ART_DATA_URI,
            altText: 'Playlist cover',
            title: playlist.name,
            artist: artists,
            ...meta,
        });
        applyPlaylistCover(col.querySelector('img'), playlist.entries.map((entry) => tracksById.get(entry.trackId)));
        col.querySelector('a')?.addEventListener('click', (event) => {
            event.preventDefault();
            this.callbacks.openPlaylist(playlist.id);
        });
        this.addCardActions(col, playlist, {
            label: playlist.name,
            trackIds: () => playlist.entries.map((entry) => entry.trackId),
            deletablePlaylistId: playlist.canDelete ? playlist.id : undefined,
            jellyfinId: playlist.id,
        });
        return col;
    }

    /** Heart (for Jellyfin items) and "⋯" menu next to the card's meta line. */
    private addCardActions(col: HTMLElement, item: FavoriteItem | null, menu: ItemMenuOptions): void {
        const group = document.createElement('span');
        group.className = 'd-flex align-items-center gap-2 flex-shrink-0';
        if (item) group.appendChild(createFavoriteButton(item));
        group.appendChild(createQueueMenu(menu));
        col.querySelector('[data-card-actions]')?.appendChild(group);
    }

    /**
     * The people view: a card per person with something to show next to the selected tags,
     * narrowed by the search box to matching names. Built only while it is the current view.
     */
    private renderPeople(): void {
        const grid = this.peopleGrid;
        if (!grid) return;
        grid.innerHTML = '';
        if (this.currentViewMode !== 'people') return;
        const library = { tracks: this.tracks, videos: this.videos, albums: this.albums, playlists: this.playlists };
        const counts = countMediaByArtist(library, this.activeTags);
        const q = this.searchQuery.toLowerCase();
        const visible = this.people.flatMap((person) => {
            const personCounts = counts.get(person.name.toLowerCase());
            const any = personCounts !== undefined && Object.values(personCounts).some((count) => count > 0);
            return any && (!q || person.name.toLowerCase().includes(q)) ? [{ person, counts: personCounts }] : [];
        });
        if (visible.length === 0) {
            const filtered = q.length > 0 || this.activeTags.some((tag) => !isArtistTag(tag));
            grid.innerHTML = emptyStateHtml({ message: filtered ? 'No people match your search or tags.' : 'No people found in the library.' });
            return;
        }
        this.appendInBatches(grid, visible.map(({ person, counts: personCounts }) => () => this.createPersonCard(person, personCounts)));
    }

    private createPersonCard(person: PersonInfo, counts: MediaCounts): HTMLElement {
        const col = document.createElement('div');
        col.className = CARD_SQUARE_GRID_CLASSES;
        col.innerHTML = personCardHtml({
            href: buildUrl('person', person.id),
            artSrc: renderPersonArt(person),
            fallbackArt: FALLBACK_ART_DATA_URI,
            name: person.name,
            roles: person.roles.map(roleLabel).join(', '),
        });
        col.querySelector('a')?.addEventListener('click', (event) => {
            event.preventDefault();
            this.callbacks.openPerson(person.id);
        });
        const countsEl = col.querySelector<HTMLElement>('[data-person-counts]');
        for (const { key, icon } of MEDIA_FILTERS) {
            if (!counts[key]) continue;
            const entry = document.createElement('span');
            entry.className = 'person-count';
            entry.title = `${PERSON_COUNT_LABELS[key]}: ${counts[key]}`;
            const i = document.createElement('i');
            i.className = icon;
            i.setAttribute('aria-hidden', 'true');
            entry.append(i, document.createTextNode(String(counts[key])));
            countsEl?.appendChild(entry);
        }
        this.addCardActions(col, person, {
            label: person.name,
            applyFilter: () => this.applyPersonFilter(person.name),
            jellyfinId: person.id,
        });
        return col;
    }

    private createAlbumRow(album: AlbumInfo, tracksById: Map<string, TrackInfo>): HTMLElement {
        return createMediaRow({
            artSrc: renderAlbumArt(album, tracksById),
            fallbackArt: FALLBACK_ART_DATA_URI,
            title: album.title,
            artist: album.artist || 'Unknown artist',
            ...mediaTypeCell(albumMediaType(album)),
            year: album.year,
            duration: formatHoursMinutes(album.durationSeconds),
            hapticIcons: renderHapticIcons(this.albumFunscriptTypes(album, tracksById)),
        }, () => this.callbacks.openAlbum(album.id),
            { item: null, trackIds: () => [...album.trackIds], label: album.title, jellyfinId: album.jellyfinId });
    }

    private createPlaylistRow(playlist: PlaylistInfo, tracksById: Map<string, TrackInfo>): HTMLElement {
        const tr = createMediaRow({
            artSrc: renderTrackArt(tracksById.get(playlist.entries[0]?.trackId ?? '')),
            fallbackArt: FALLBACK_ART_DATA_URI,
            title: playlist.name,
            artist: this.playlistArtists(playlist),
            ...mediaTypeCell('playlist'),
            year: '',
            duration: formatHoursMinutes(playlist.durationSeconds),
            hapticIcons: renderHapticIcons(this.playlistFunscriptTypes(playlist, tracksById)),
        }, () => this.callbacks.openPlaylist(playlist.id), {
            item: playlist,
            trackIds: () => playlist.entries.map((entry) => entry.trackId),
            label: playlist.name,
            deletablePlaylistId: playlist.canDelete ? playlist.id : undefined,
            jellyfinId: playlist.id,
        });
        applyPlaylistCover(tr.querySelector('img'), playlist.entries.map((entry) => tracksById.get(entry.trackId)));
        return tr;
    }

    private albumFunscriptTypes(album: AlbumInfo, tracksById: Map<string, TrackInfo>): FunscriptType[] {
        const types = new Set<FunscriptType>();
        for (const trackId of album.trackIds) {
            for (const f of tracksById.get(trackId)?.funscripts ?? []) types.add(f.type);
        }
        return Array.from(types);
    }

    private playlistFunscriptTypes(playlist: PlaylistInfo, tracksById: Map<string, TrackInfo>): FunscriptType[] {
        const types = new Set<FunscriptType>();
        for (const entry of playlist.entries) {
            for (const f of tracksById.get(entry.trackId)?.funscripts ?? []) types.add(f.type);
        }
        return Array.from(types);
    }

    private buildCardMeta(type: MediaType, durationSeconds: number, year = ''): { typeIcon: string; typeLabel: string; meta: string } {
        const meta = [year.trim(), formatHoursMinutes(durationSeconds)].filter(Boolean).join(' • ');
        return { typeIcon: MEDIA_TYPE_ICONS[type], typeLabel: MEDIA_TYPE_LABELS[type], meta };
    }

    private playlistArtists(playlist: PlaylistInfo): string {
        const artists = Array.from(
            new Set(
                playlist.entries
                    .map((entry) => entry.artist.trim())
                    .filter((artist) => artist.length > 0)
            )
        );
        return artists.length > 0 ? artists.join(', ') : 'Unknown artist';
    }
}
