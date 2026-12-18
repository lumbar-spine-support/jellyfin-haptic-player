import { fetchFunscript, trackFunscripts, fetchDoc, docAssetUrl, fetchVersion, fetchClientSettings, logout, artworkUrl, chaptersVttUrl, useJellyfin, createJellyfinPlaylist, updateJellyfinPlaylist, deleteJellyfinPlaylist, fetchPersonOverview, jellyfinItemUrl, prefetchServerId } from './api';
import { JellyfinRequestError } from './jellyfin/library';
import { JellyfinConnection } from './jellyfin/connection';
import { ensureSignedIn, showMissingServerNotice } from './jellyfin/signIn';
import { jellyfinUrlFromPage } from './jellyfin/serverUrl';
import { versionBadge } from './utils/formatVersion';
import { qs } from './utils/html';
import { storedSetting } from './utils/storedSetting';
import { keepScreenOnWhilePlaying } from './utils/wakeLock';
import { Router, buildUrl, trackHref, detailHref } from './router';
import { resetScrollPosition } from './scroll';
import { PlaybackSession, PlaybackQueue, PlaybackController, publishQueue } from './components/player';
import type { PlayerFooterElement } from './components/player';
import { ButtplugClientManager } from './components/haptic/buttplugClient';
import { HapticBackendRegistry } from './components/haptic/backendRegistry';
import { CoyoteBackend } from './components/haptic/dglab/coyoteBackend';
import { bindPairingPanel } from './components/haptic/dglab/pairingPanel';
import { DglabSandbox } from './components/haptic/dglab/sandboxView';
import { setLogLevel } from './utils/logger';
import { FunscriptSync, type LoadedScript } from './components/funscriptSync';
import { FunscriptGraph } from './components/player/funscriptGraph';
import { prepareScript } from '../shared/interpolation';
import { mergeChapters, normalizeChapters, type RawChapter } from '../shared/chapters';
import { DEFAULT_FUNSCRIPT_SUFFIXES, parseFunscriptChapters } from '../shared/funscriptNames';
import { DeviceStatus } from './components/haptic/deviceStatus';
import { DeviceAssignment } from './components/haptic/deviceAssignment';
import type { HapticBackend } from './components/haptic/backend';
import { Visualization } from './components/haptic/visualization';
import { Markdown } from './components/markdown';
import { Library } from './components/library';
import { DetailView } from './components/library/detail';
import type { PlaylistChanges } from './components/library/playlistDraft';
import { toggleFavorite } from './components/library/favorites';
import { setAppendSeriesName } from './components/library/titles';
import { setQueueActions } from './components/library/queueMenu';
import { jellyfinLoader } from './components/player/stream';
import { mountPlaybackInfo } from './components/player/playbackInfo';
import { mountCinemaMode } from './components/player/cinema';
import { mountTrackMenus } from './components/player/trackMenus';
import { clearResumePoint, readResumePoint, rememberPlayback } from './components/player/resume';
import { showToast } from './utils/toast';
import { settleImagePlaceholders } from './utils/imagePlaceholders';
import { descriptionPlaceholderHtml, tagsPlaceholderHtml } from './templates';
import { setFavoriteTarget } from '@/components/videojs/features/favorite';
import { bindIntifaceSettings } from './components/settings/intiface';
import { bindDelaySlider, bindUpdateRateSlider } from './components/settings/haptics';
import { bindSelect, bindToggle } from './components/settings/toggle';
import { isAlbumDisplayMode } from '../shared/libraryFiltering';
import type { TrackInfo, QueueSource, ClientSettings, PlaylistInfo } from '../shared/types';
import { notifyQueueChanged, type QueueSave } from '@/components/videojs/features/queue';
import type { HapticChannel } from '../shared/haptics';

import '@videojs/html/ui/title';
import '@videojs/html/icons/element'

// <video-player> with our extra loop feature; must register before any skin uses it.
import '@/components/videojs/player';

// Ejected Compat Skin (shadcn: @videojs/video from the compat registry)
// Registers <video-compat-skin> from the ejected skin.html/skin.css.
import '@/components/videojs/video/element';

const INTIFACE_DELAY_KEY = 'happy-haptic-delay-ms';
const DGLAB_DELAY_KEY = 'happy-dglab-delay-ms';

/** Used when the plugin's settings cannot be fetched. */
const FALLBACK_SETTINGS: ClientSettings = {
  videoSeekInterval: 10,
  blurContent: false,
  resumePlayback: true,
  hapticFrequency: 30,
  hapticDelay: 0,
  hapticDelayLimit: 500,
  dglabEnabled: false,
  dglabSandboxEnabled: false,
  dglabRelayUrl: '',
  autoReconnectIntiface: false,
  autoReconnectDglab: false,
  debugLogging: false,
  showLogoutButton: true,
  funscriptInterpolationMethod: 'pchip',
  cardViewForceSquareArtwork: false,
  cardViewLargePortraitArtwork: true,
  cardViewWideLandscapeArtwork: true,
  theme: 'oled',
  jellyfinUrl: '',
  funscriptSuffixes: DEFAULT_FUNSCRIPT_SUFFIXES,
  chapterSourcePriority: ['embedded', 'funscript'],
  libraryIds: [],
  descriptionHeadingLimit: 1,
  autoFunscriptEnabled: false,
};

class App {
  private readonly libraryView = qs<HTMLElement>('#library-view');
  private readonly playerView = qs<HTMLElement>('#player-view');
  private readonly detailView = qs<HTMLElement>('#detail-view');
  private readonly docsView = qs<HTMLElement>('#docs-view');
  private readonly docsContent = qs<HTMLElement>('#docs-content');
  private readonly docsButton = qs<HTMLAnchorElement>('#btn-docs');
  private readonly vizContainer = qs<HTMLElement>('#visualization');
  private readonly funscriptsSection = qs<HTMLElement>('#funscripts-section');
  private readonly descriptionSection = qs<HTMLElement>('#track-description-section');
  private readonly descriptionEl = qs<HTMLElement>('#track-description');
  private readonly trackTagsSection = qs<HTMLElement>('#track-tags-section');
  private readonly trackTagsEl = qs<HTMLElement>('#track-tags');
  private readonly windowButton = qs<HTMLButtonElement>('#viz-window');
  private readonly timelineToggleButton = qs<HTMLButtonElement>('#viz-toggle');
  private readonly timelineLockButton = qs<HTMLButtonElement>('#viz-lock');
  private readonly footer = qs<PlayerFooterElement>('#player-footer');
  private readonly versionBadge = qs<HTMLElement>('#app-version');
  private readonly logoutBtn = qs<HTMLButtonElement>('#btn-logout');

  private readonly buttplug = new ButtplugClientManager();
  /** Fans every haptic operation out across Intiface and, when enabled, DG-Lab. */
  private readonly haptics = new HapticBackendRegistry();
  /** Owns the two interchangeable players; one of them is always the playing one. */
  private readonly session: PlaybackSession;
  private jellyfin: JellyfinConnection | null = null;
  private readonly queue = new PlaybackQueue();
  private readonly playback: PlaybackController;
  /** One engine per backend, so each can apply its own delay correction. */
  private readonly syncEngines: FunscriptSync[] = [];
  private readonly intifaceSync: FunscriptSync;
  private activeScripts: LoadedScript[] = [];
  /** Counts active-track changes, so scripts of a track that stopped being active are not added late. */
  private activeGeneration = 0;
  private readonly deviceStatus: DeviceStatus;
  /** One device list per backend, rendered inside that backend's settings section. */
  private readonly deviceAssignments: DeviceAssignment[] = [];
  private trackChannels: HapticChannel[] = [];
  private readonly viz: Visualization;
  private readonly funscriptGraph: FunscriptGraph;
  private readonly library: Library;
  private readonly detail: DetailView;
  private readonly router: Router;
  /** Resampling rate picked in the settings; engines created later start with it. */
  private updateRateHz: number | null = null;
  private dglabSandbox: DglabSandbox | null = null;

  private currentTrackId: string | null = null;
  /** Funscripts per track id, shared by the timeline view and the haptic engine. */
  private readonly scriptCache = new Map<string, PendingScript[]>();
  /** Scroll position to restore when returning to library view */
  private savedLibraryScrollPosition = 0;
  /** Server-provided defaults, applied only where localStorage has no stored value. */
  private settings: ClientSettings = FALLBACK_SETTINGS;
  private readonly setKeepScreenOn: (enabled: boolean) => void;

  /** Waits for the `<video-player>` elements to upgrade before wiring the app. */
  static async create(playerHosts: [HTMLElement, HTMLElement]): Promise<App> {
    return new App(await PlaybackSession.create(playerHosts, jellyfinLoader));
  }

  private constructor(session: PlaybackSession) {
    this.session = session;
    this.setKeepScreenOn = keepScreenOnWhilePlaying(session);
    this.queue.autoplay = storedSetting('happy-autoplay', true).get();
    this.haptics.add(this.buttplug);
    this.intifaceSync = this.createSyncEngine(this.buttplug);
    this.deviceStatus = new DeviceStatus(this.haptics);
    this.viz = new Visualization(session);
    this.funscriptGraph = new FunscriptGraph(session, this.haptics);
    this.viz.onSeek((time) => { void session.focusedStore.seek(time); });

    this.router = new Router({
      before: () => {
        this.docsView?.classList.add('d-none');
        this.dglabSandbox?.hide();
      },
      tags: (tags) => this.library.setActiveTags(tags),
      docs: (page) => this.showDocs(page),
      player: (id) => this.openTrack(id, false, undefined, false),
      playlist: async (id) => this.showPlaylistDetail(id, false),
      album: async (id) => this.showAlbumDetail(id, false),
      person: async (id) => this.showPersonDetail(id, false),
      library: () => this.showLibrary(false),
      dglabSandbox: () => this.showDglabSandbox(),
    });
    this.library = new Library({
      openTrack: (id) => { void this.openTrack(id, true); },
      openAlbum: (id) => this.showAlbumDetail(id, true),
      openPlaylist: (id) => this.showPlaylistDetail(id, true),
      openPerson: (id) => this.showPersonDetail(id, true),
      navigateTo: (url) => this.navigateTo(url),
      isLibraryRoute: () => this.router.isLibraryRoute(),
      showLibrary: () => this.showLibrary(false),
    });
    this.detail = new DetailView({
      allMedia: () => this.allMedia(),
      openTrack: (id, source, autoplay, index) => { void this.openTrack(id, true, source, autoplay, index); },
      playCollection: (source, shuffle) => { void this.playCollection(source, shuffle); },
      enqueue: (ids) => this.enqueue(ids),
      savePlaylist: (playlist, changes) => this.savePlaylist(playlist, changes),
      loadPersonOverview: (id) => fetchPersonOverview(id),
      descriptionHeadingLimit: () => this.settings.descriptionHeadingLimit,
      applyPersonFilter: (name) => this.library.applyPersonFilter(name),
      openInJellyfin: (id) => openInJellyfin(id),
    });
    this.playback = new PlaybackController(this.library, this.queue, session);
    publishQueue(this.queue, this.playback, this.library, (request) => this.saveQueue(request));
    setQueueActions({
      playNext: (ids) => {
        this.playback.playNext(ids);
        showToast(`${this.queuedLabel(ids)} will play next`);
      },
      enqueue: (ids) => this.enqueue(ids),
      deletePlaylist: (id, name) => { void this.deletePlaylist(id, name); },
      openInJellyfin: (id) => openInJellyfin(id),
    });
    // The heart in each player's top bar asks about the track that player holds.
    setFavoriteTarget({
      isFavorite: (id) => this.library.getTrack(id)?.isFavorite ?? null,
      toggle: (id) => {
        const track = this.library.getTrack(id);
        return track ? toggleFavorite(track) : undefined;
      },
    });
  }

  /** All playable media items (audio tracks and videos combined). */
  private allMedia(): TrackInfo[] {
    return this.library.allMedia();
  }

  /** The seek indicator shows whatever step the triggering hotkey/gesture carries, so the interval goes there. */
  private applyTheme(): void {
    document.documentElement.dataset.theme = this.settings.theme;
    // The browser chrome (mobile address bar, installed app) follows the theme's background.
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--happy-bg').trim();
    if (bg) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
  }

  private applySeekInterval(): void {
    const step = this.settings.videoSeekInterval;
    document.querySelectorAll<HTMLElement>('media-hotkey[action="seekStep"], media-gesture[action="seekStep"]').forEach((el) => {
      const keys = el.getAttribute('keys')?.toLowerCase();
      const backward = keys === 'arrowleft' || keys === 'j' || el.getAttribute('region') === 'left';
      // An attribute survives custom-element upgrade; a property set beforehand is reset by the constructor.
      el.setAttribute('value', String(backward ? -step : step));
    });
  }

  async init(): Promise<void> {
    // The settings come from the plugin and need a signed-in user, so signing in comes first.
    if (!(await this.connectJellyfin())) return;
    try {
      this.settings = await fetchClientSettings();
    } catch (err) {
      console.warn('Falling back to built-in client settings:', err);
    }
    if (this.jellyfin) {
      useJellyfin(this.jellyfin, {
        funscriptSuffixes: this.settings.funscriptSuffixes,
        chapterSourcePriority: this.settings.chapterSourcePriority,
        libraryIds: this.settings.libraryIds,
      });
    }
    this.applyTheme();
    this.applySeekInterval();
    this.library.setForceSquareArtwork(this.settings.cardViewForceSquareArtwork);
    this.library.setLargePortraitArtwork(this.settings.cardViewLargePortraitArtwork);
    this.library.setWideLandscapeArtwork(this.settings.cardViewWideLandscapeArtwork);
    this.library.bindControls();
    bindIntifaceSettings(this.buttplug, this.settings.autoReconnectIntiface);
    bindToggle('#blur-content-toggle', 'happy-blur-content', this.settings.blurContent,
      (enabled) => document.body.classList.toggle('blur-content', enabled));
    bindToggle('#funscript-graph-toggle', 'happy-funscript-graph', true,
      (enabled) => this.funscriptGraph.setEnabled(enabled));
    bindToggle('#keep-screen-on-toggle', 'happy-keep-screen-on', true, this.setKeepScreenOn);
    bindSelect('#album-display-select', 'happy-album-display', 'albums-tracks', isAlbumDisplayMode,
      (mode) => this.library.setAlbumDisplay(mode));
    bindSelect('#season-display-select', 'happy-season-display', 'albums-tracks', isAlbumDisplayMode,
      (mode) => this.library.setSeasonDisplay(mode));
    bindToggle('#episode-series-name-toggle', 'happy-episode-series-name', true, (append) => {
      setAppendSeriesName(append);
      this.library.refreshTitles();
    });
    this.bindTimelineControls();
    whenIdle(() => {
      void this.showVersion();
    });
    this.footer?.bind(this.session, this.playback, (trackId) => this.navigateTo(trackHref(trackId)));
    mountPlaybackInfo(this.session);
    mountCinemaMode();
    mountTrackMenus(this.session);

    this.mountDeviceAssignment(this.buttplug, '#intiface-devices');

    const settingsPanel = document.getElementById('settings-panel');
    if (settingsPanel) {
      settingsPanel.addEventListener('show.bs.offcanvas', () => {
        for (const assignment of this.deviceAssignments) assignment.refresh();
      });
    }

    this.initHapticControls();
    // The relay only accepts signed-in tabs, so DG-Lab (and its auto-reconnect) waits for the session.
    await this.initDglab();
    this.playback.onActiveTrack((track) => { void this.onActiveTrackChanged(track); });

    // Needs the Jellyfin session to decide whether there is anyone to sign out.
    this.bindLogout();
    await yieldToMain();
    // A file page opened directly waits for the library; until then its sections glow.
    if (new URLSearchParams(location.search).get('view') === 'player') this.showPlayerPlaceholders();
    await this.library.load();
    void prefetchServerId();
    await yieldToMain();
    // Before routing, so the restored file's own page shows the same (cued) player.
    this.restorePlayback();
    await this.router.start();

    // Closing or backgrounding the tab must silence the devices, not leave them running.
    window.addEventListener('pagehide', () => { void this.haptics.stopAll(); });

    if (this.docsButton) this.docsButton.href = buildUrl('docs', 'index');
    this.docsButton?.addEventListener('click', (event) => {
      event.preventDefault();
      this.navigateTo(buildUrl('docs', 'index'));
    });
    this.docsContent?.addEventListener('click', (event) => {
      const link = (event.target as Element).closest<HTMLAnchorElement>('a[data-doc-link]');
      if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      this.navigateTo(link.href);
    });
  }

  /**
   * Reopens the file played last, paused where it was left, and keeps that point saved from now on.
   * Switched off on the plugin's settings page, it forgets the saved point instead.
   */
  private restorePlayback(): void {
    let storage: Storage;
    try {
      storage = window.localStorage;
    } catch {
      return;
    }
    if (!this.settings.resumePlayback) {
      clearResumePoint(storage);
      return;
    }
    const point = readResumePoint(storage);
    if (point && !this.playback.cue(point.trackId, point.position)) clearResumePoint(storage);
    const flush = rememberPlayback(this.session, storage);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
  }

  /** Signs in to the Jellyfin serving this page; false when the page does not come from the HAPPY plugin. */
  private async connectJellyfin(): Promise<boolean> {
    const serverUrl = jellyfinUrlFromPage(window.location.href);
    if (!serverUrl) {
      showMissingServerNotice();
      return false;
    }
    // A rejected token clears the session; reloading shows the sign-in card again.
    this.jellyfin = new JellyfinConnection(serverUrl, () => window.location.reload());
    await ensureSignedIn(this.jellyfin);
    useJellyfin(this.jellyfin, {
      funscriptSuffixes: this.settings.funscriptSuffixes,
      chapterSourcePriority: this.settings.chapterSourcePriority,
      libraryIds: this.settings.libraryIds,
    });
    return true;
  }

  private mountDeviceAssignment(backend: HapticBackend, containerSelector: string): void {
    const container = qs<HTMLElement>(containerSelector);
    if (!container) return;
    const assignment = new DeviceAssignment(backend, { autoChannel: this.settings.autoFunscriptEnabled });
    assignment.setAvailableChannels(this.trackChannels);
    assignment.mount(container);
    this.deviceAssignments.push(assignment);
  }

  // ── End tag management ─────────────────────────────────────────────────────



  /** Shows the file page with placeholders for what only the loaded library can fill in. */
  private showPlayerPlaceholders(): void {
    this.libraryView?.classList.add('d-none');
    this.playerView?.classList.remove('d-none');
    if (this.descriptionEl) this.descriptionEl.innerHTML = descriptionPlaceholderHtml();
    if (this.trackTagsEl) this.trackTagsEl.innerHTML = tagsPlaceholderHtml();
    this.descriptionSection?.classList.remove('d-none');
    this.trackTagsSection?.classList.remove('d-none');
  }

  private renderPlayerTags(track: TrackInfo): void {
    if (!this.trackTagsSection || !this.trackTagsEl) return;
    this.trackTagsEl.innerHTML = '';
    if (track.tags.length === 0) {
      this.trackTagsSection.classList.add('d-none');
      return;
    }
    this.trackTagsSection.classList.remove('d-none');
    const sortedTags = [...track.tags].sort((a, b) => a.localeCompare(b));
    for (const tag of sortedTags) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tag-chip tag-chip-player';
      btn.textContent = tag;
      btn.title = `Filter by tag: ${tag}`;
      btn.addEventListener('click', () => {
        this.library.addTag(tag);
      });
      this.trackTagsEl.appendChild(btn);
    }
  }

  // ── End tag management ─────────────────────────────────────────────────────

  private async showVersion(): Promise<void> {
    if (!this.versionBadge) return;
    try {
      const info = await fetchVersion();
      const badge = versionBadge(info);
      this.versionBadge.textContent = badge.text;
      this.versionBadge.title = badge.title;
      // Beta and dev builds stand out from releases (Bootstrap's warning badge).
      this.versionBadge.classList.toggle('bg-secondary', !badge.prerelease);
      this.versionBadge.classList.toggle('text-bg-warning', badge.prerelease);
    } catch {
      this.versionBadge.classList.add('d-none');
    }
  }

  private bindLogout(): void {
    if (!this.logoutBtn || !this.settings.showLogoutButton || !this.jellyfin?.signedIn) return;
    if (this.jellyfin.userName) this.logoutBtn.title = `Sign out ${this.jellyfin.userName}`;
    this.logoutBtn.classList.remove('d-none');
    this.logoutBtn.addEventListener('click', () => {
      void logout();
    });
  }

  private bindTimelineControls(): void {
    // Each click zooms in one step (whole track, then 10m down to 30s) and wraps back to the whole track.
    const windows: { seconds: number | null; label: string }[] = [
      { seconds: null, label: 'All' },
      { seconds: 300, label: '5m' },
      { seconds: 60, label: '1m' },
      { seconds: 30, label: '30s' },
      { seconds: 10, label: '10s' },
    ];
    let index = 0;
    this.windowButton?.addEventListener('click', () => {
      index = (index + 1) % windows.length;
      const { seconds, label } = windows[index]!;
      const labelEl = this.windowButton?.querySelector('.viz-window-label');
      if (labelEl) labelEl.textContent = label;
      this.windowButton?.setAttribute('aria-label', `Time shown in the timelines: ${label}`);
      this.windowButton?.classList.toggle('active', seconds !== null);
      this.viz.windowSeconds = seconds;
      this.viz.redraw();
    });

    if (this.timelineToggleButton) {
      this.timelineToggleButton.type = 'button';
      this.setTimelineVisibility(false);
      this.timelineToggleButton.addEventListener('click', () => {
        const nextVisible = !this.viz.isVisible();
        this.setTimelineVisibility(nextVisible);
      });
    }

    if (this.timelineLockButton) {
      this.timelineLockButton.type = 'button';
      this.setTimelineLockState(true);
      this.timelineLockButton.addEventListener('click', () => {
        const nextLocked = !this.viz.isLocked();
        this.setTimelineLockState(nextLocked);
      });
    }
  }

  private setTimelineVisibility(visible: boolean): void {
    this.viz.setVisible(visible);
    if (!this.timelineToggleButton) return;
    this.timelineToggleButton.classList.toggle('btn-primary', visible);
    this.timelineToggleButton.classList.toggle('btn-outline-primary', !visible);
    this.timelineToggleButton.setAttribute('aria-pressed', String(visible));
    this.timelineToggleButton.title = visible ? 'Hide timelines' : 'Show timelines';
    const icon = this.timelineToggleButton.querySelector('i');
    if (icon) {
      icon.className = visible ? 'bi bi-eye-fill' : 'bi bi-eye-slash-fill';
    }
  }

  private setTimelineLockState(locked: boolean): void {
    this.viz.setLocked(locked);
    if (this.vizContainer) {
      this.vizContainer.classList.toggle('canvas-locked', locked);
    }
    if (!this.timelineLockButton) return;
    this.timelineLockButton.classList.toggle('btn-primary', locked);
    this.timelineLockButton.classList.toggle('btn-outline-primary', !locked);
    this.timelineLockButton.setAttribute('aria-pressed', String(locked));
    this.timelineLockButton.title = locked ? 'Unlock timelines for seeking' : 'Lock timelines to prevent seeking';
    const icon = this.timelineLockButton.querySelector('i');
    if (icon) {
      icon.className = locked ? 'bi bi-lock-fill' : 'bi bi-unlock-fill';
    }
  }

  private createSyncEngine(backend: HapticBackend): FunscriptSync {
    const engine = new FunscriptSync(this.session, backend);
    if (this.updateRateHz !== null) engine.setUpdateFrequencyHz(this.updateRateHz);
    engine.loadScripts(this.activeScripts);
    this.syncEngines.push(engine);
    return engine;
  }

  private initHapticControls(): void {
    bindDelaySlider(this.intifaceSync, 'haptic-delay', INTIFACE_DELAY_KEY, this.settings.hapticDelay, this.settings.hapticDelayLimit);
    bindUpdateRateSlider(this.settings.hapticFrequency, (rate) => {
      this.updateRateHz = rate;
      for (const engine of this.syncEngines) engine.setUpdateFrequencyHz(rate);
    });
  }

  /**
   * Sets up the DG-Lab section, or removes it outright when the server flag is off.
   *
   * The backend is only constructed when enabled, so a disabled deployment never
   * opens a relay socket.
   */
  private async initDglab(): Promise<void> {
    const section = document.getElementById('dglab-section');
    if (!this.settings.dglabEnabled) {
      section?.remove();
      return;
    }

    if (this.settings.debugLogging) setLogLevel('dglab', 'debug');
    const coyote = new CoyoteBackend(() => this.jellyfin?.endpoint.token ?? '', this.settings.dglabRelayUrl);
    this.haptics.add(coyote);
    bindDelaySlider(this.createSyncEngine(coyote), 'dglab-delay', DGLAB_DELAY_KEY, 0, this.settings.hapticDelayLimit);
    this.mountDeviceAssignment(coyote, '#dglab-devices');
    bindPairingPanel(coyote, this.settings.autoReconnectDglab);

    const sandboxButton = qs<HTMLAnchorElement>('#btn-dglab-sandbox');
    if (!this.settings.dglabSandboxEnabled) {
      sandboxButton?.remove();
      return;
    }
    // Media haptics would fight the pattern for the same channel.
    this.dglabSandbox = new DglabSandbox(coyote, () => this.session.activeStore.pause());
    sandboxButton?.addEventListener('click', (event) => {
      event.preventDefault();
      this.navigateTo(buildUrl('dglab-sandbox'));
    });
  }

  /** Falls back to the library when the sandbox is disabled. */
  private showDglabSandbox(): void {
    if (!this.dglabSandbox) {
      this.showLibrary(false);
      return;
    }
    this.currentTrackId = null;
    this.detail.clear();
    this.libraryView?.classList.add('d-none');
    this.playerView?.classList.add('d-none');
    this.detailView?.classList.add('d-none');
    this.library.setViewToggleVisible(false);
    this.dglabSandbox.show();
  }

  private async showDocs(page: string): Promise<void> {
    this.currentTrackId = null;
    this.detail.clear();
    this.libraryView?.classList.add('d-none');
    this.playerView?.classList.add('d-none');
    this.detailView?.classList.add('d-none');
    this.docsView?.classList.remove('d-none');
    this.library.setViewToggleVisible(false);
    document.title = 'Documentation — HAPPY';
    if (!this.docsContent) return;
    let markdown: string;
    try {
      markdown = await fetchDoc(page);
    } catch (err) {
      console.warn(`[docs] Failed to load page "${page}":`, err);
      markdown = `# Page not found\n\n[Back to the documentation overview](index.md)`;
    }
    this.docsContent.innerHTML = Markdown.renderDoc(markdown, {
      pageHref: (target, hash) => `${buildUrl('docs', target)}${hash}`,
      assetHref: docAssetUrl,
    });
    const hash = location.hash.slice(1);
    const anchor = hash ? document.getElementById(decodeURIComponent(hash)) : null;
    if (anchor) anchor.scrollIntoView();
    else window.scrollTo(0, 0);
  }

  private showLibrary(pushState: boolean): void {
    this.currentTrackId = null;
    if (pushState) history.pushState({}, '', buildUrl('library', undefined, this.library.activeTags_readonly));
    this.libraryView?.classList.remove('d-none');
    this.playerView?.classList.add('d-none');
    this.detailView?.classList.add('d-none');
    this.library.setControlsVisible(true);
    this.library.setViewToggleVisible(true);
    this.library.applyViewModeVisibility();
    this.library.renderActiveTags();
    this.library.render();
    document.title = 'HAPPY';
    this.detail.clear();
    // Restore scroll position when returning to library view
    this.library.renderUntilScrollable(this.savedLibraryScrollPosition);
    window.scrollTo(0, this.savedLibraryScrollPosition);
  }

  /** Call before leaving the library: other pages share its window scroll position. */
  private rememberLibraryScroll(): void {
    const onLibrary = !this.libraryView?.classList.contains('d-none') && this.detailView?.classList.contains('d-none');
    if (onLibrary) this.savedLibraryScrollPosition = window.scrollY;
  }

  /** Shows the detail page over the (hidden) library grid, remembering where the grid was scrolled to. */
  private enterDetailView(state: object, href: string, pushState: boolean): void {
    this.rememberLibraryScroll();
    if (pushState) history.pushState(state, '', href);
    this.library.setControlsVisible(false);
    this.libraryView?.classList.remove('d-none');
    this.detailView?.classList.remove('d-none');
    this.playerView?.classList.add('d-none');
    this.library.setContentVisible(false);
  }

  private showPlaylistDetail(playlistId: string, pushState: boolean): void {
    const playlist = this.library.getPlaylist(playlistId);
    if (!playlist) {
      this.navigateTo(buildUrl('library'));
      return;
    }
    this.enterDetailView({ playlistId }, detailHref('playlist', playlistId), pushState);
    this.detail.showPlaylist(playlist);
    document.title = `${playlist.name} — HAPPY`;
  }

  private showAlbumDetail(albumId: string, pushState: boolean): void {
    const album = this.library.getAlbum(albumId);
    if (!album) {
      this.navigateTo(buildUrl('library'));
      return;
    }
    this.enterDetailView({ albumId }, detailHref('album', albumId), pushState);
    this.detail.showAlbum(album);
    document.title = `${album.title} — HAPPY`;
  }

  private showPersonDetail(personId: string, pushState: boolean): void {
    const person = this.library.getPerson(personId);
    if (!person) {
      this.navigateTo(buildUrl('library'));
      return;
    }
    this.enterDetailView({ personId }, buildUrl('person', personId), pushState);
    this.detail.showPerson(person);
    document.title = `${person.name} — HAPPY`;
  }

  private enqueue(trackIds: string[]): void {
    this.playback.enqueue(trackIds);
    showToast(`${this.queuedLabel(trackIds)} added to queue · ${this.queue.upcoming.length} up next`);
  }

  /** "Title" for one track, "3 tracks" for more. */
  private queuedLabel(trackIds: string[]): string {
    if (trackIds.length !== 1) return `${trackIds.length} tracks`;
    return `“${this.library.getTrack(trackIds[0])?.title ?? 'Track'}”`;
  }

  /** Deletes a playlist from Jellyfin after the user confirms; the queue keeps its entries. */
  private async deletePlaylist(playlistId: string, name: string): Promise<void> {
    if (!window.confirm(`Delete the playlist “${name}”? It is removed from Jellyfin, for all apps. The media itself stays.`)) return;
    try {
      await deleteJellyfinPlaylist(playlistId);
    } catch (err) {
      const refused = err instanceof JellyfinRequestError && (err.status === 401 || err.status === 403);
      showToast(refused ? `Jellyfin did not let you delete “${name}”` : `Could not delete “${name}”`);
      console.error('[playlists] delete failed', err);
      return;
    }
    this.library.removePlaylist(playlistId);
    // A queue started from it keeps playing; the panel just no longer names it.
    notifyQueueChanged();
    showToast(`Deleted “${name}”`);
  }

  /** Stores the whole queue as a Jellyfin playlist; the queue then counts as that playlist. */
  private async saveQueue(request: QueueSave): Promise<string> {
    const ids = this.queue.trackIds;
    if (!ids.length) throw new Error('The queue is empty.');
    const tracksById = new Map(this.allMedia().map((track) => [track.id, track]));
    let playlist: PlaylistInfo;
    try {
      if (request.mode === 'overwrite') {
        const source = this.queue.source;
        const current = source.type === 'playlist' ? this.library.getPlaylist(source.id) : undefined;
        if (!current) throw new Error('This queue did not come from a playlist.');
        const saved = await updateJellyfinPlaylist(current, { trackIds: ids }, tracksById);
        if (!saved) {
          throw new Error('This playlist holds media HAPPY does not show, changed elsewhere, or is not yours to edit. '
            + 'Save the queue as a new playlist instead.');
        }
        playlist = saved;
      } else {
        const name = request.name.trim();
        if (!name) throw new Error('Give the playlist a name.');
        playlist = await createJellyfinPlaylist(name, ids, tracksById);
      }
    } catch (err) {
      if (err instanceof JellyfinRequestError) throw new Error(`Jellyfin did not save the playlist (HTTP ${err.status}).`);
      throw err;
    }
    this.library.upsertPlaylist(playlist);
    this.queue.markSaved({ type: 'playlist', id: playlist.id });
    return `Saved “${playlist.name}” (${playlist.entries.length} media).`;
  }

  /** Stores what edit mode changed; a refused save leaves the page in edit mode with the changes intact. */
  private async savePlaylist(playlist: PlaylistInfo, changes: PlaylistChanges): Promise<void> {
    const tracksById = new Map(this.allMedia().map((track) => [track.id, track]));
    let saved: PlaylistInfo | null;
    try {
      saved = await updateJellyfinPlaylist(playlist, changes, tracksById);
    } catch (err) {
      const refused = err instanceof JellyfinRequestError && (err.status === 401 || err.status === 403);
      showToast(refused ? `Jellyfin did not let you edit “${playlist.name}”` : `Could not save “${playlist.name}”`);
      console.error('[playlists] save failed', err);
      return;
    }
    if (!saved) {
      showToast(`“${playlist.name}” holds media HAPPY does not show, changed elsewhere, or is not yours to edit`);
      return;
    }
    this.library.upsertPlaylist(saved);
    // The queue panel shows the playlist's name.
    notifyQueueChanged();
    showToast(`Saved “${saved.name}”`);
    if (this.detail.isShowing(saved.id)) {
      this.detail.showPlaylist(saved);
      document.title = `${saved.name} — HAPPY`;
    }
  }

  /** Play/Shuffle on an album or playlist page: the queue is replaced and its first track's page opens. */
  private async playCollection(source: QueueSource, shuffle: boolean): Promise<void> {
    await this.playback.playCollection(source, { shuffle });
    const id = this.queue.currentId;
    if (id) await this.openTrack(id, true);
  }

  private async openTrack(trackId: string, pushState: boolean, source?: QueueSource, autoplay = false, index?: number): Promise<void> {
    this.rememberLibraryScroll();
    const track = this.allMedia().find((item) => item.id === trackId);
    if (!track) {
      this.navigateTo(buildUrl('library'));
      return;
    }
    // pushState stores the page's scroll position for Back, so it has to come before the reset.
    if (pushState) history.pushState({ trackId }, '', trackHref(trackId));
    resetScrollPosition();
    this.libraryView?.classList.add('d-none');
    this.playerView?.classList.remove('d-none');
    this.detailView?.classList.add('d-none');
    this.library.setViewToggleVisible(false);
    document.title = `${track.title} — HAPPY`;

    this.currentTrackId = track.id;
    this.renderPlayerTags(track);
    // Browsing only previews: the footer, queue and haptics stay with whatever
    // is playing until the user presses play on this page's player.
    this.playback.browse(track.id, source, index);

    await this.loadTrackAssets(track);
    if (this.currentTrackId !== track.id) return;
    if (autoplay) await this.playback.activate(track.id, source, index);
  }

  /** Another file took over playback: repoint haptics and the OS media controls. */
  private async onActiveTrackChanged(track: TrackInfo | null): Promise<void> {
    const generation = ++this.activeGeneration;
    this.activeScripts = [];
    for (const engine of this.syncEngines) engine.clearScripts();
    if (!track) return;
    this.applyMediaSessionMetadata(track);
    // A queue step swaps the media under the file page, so the page (URL, tags,
    // description) has to follow it. Only when a file page is what's on screen.
    if (this.currentTrackId && this.currentTrackId !== track.id) {
      await this.openTrack(track.id, true);
    }
    // Each script joins the running engines as soon as it loads, so a slow Auto script
    // neither delays nor interrupts the others.
    const scripts = this.trackScripts(track);
    for (const { loaded } of scripts) {
      void loaded.then((script) => {
        if (!script || this.activeGeneration !== generation) return;
        this.activeScripts = [...this.activeScripts, script];
        for (const engine of this.syncEngines) engine.addScript(script);
      });
    }
    await settled(scripts.filter((script) => script.channel.type !== 'auto'));
    if (this.activeGeneration !== generation) return;
    this.publishChannels(this.activeScripts.map((script) => script.channel));
    for (const engine of this.syncEngines) engine.resyncNow();
  }

  private renderTrackDescription(markdown: string): void {
    if (!this.descriptionEl || !this.descriptionSection) return;
    const html = markdown.trim() ? Markdown.render(markdown, this.settings.descriptionHeadingLimit) : '';
    this.descriptionEl.innerHTML = html;
    this.descriptionSection.classList.toggle('d-none', html === '');
  }

  /**
   * Renders the description and funscript timelines of the browsed track. Timelines start as
   * placeholders and fill in as their scripts load; resolves once the funscript files loaded
   * (not the Auto script, which may still be generated).
   */
  private async loadTrackAssets(track: TrackInfo): Promise<void> {
    this.renderTrackDescription(track.description);
    const scripts = this.trackScripts(track);
    this.funscriptsSection?.classList.toggle('d-none', scripts.length === 0);
    if (this.vizContainer) {
      this.viz.mount(this.vizContainer, scripts.map((script) => script.channel));
      this.viz.redraw();
    }
    this.publishChannels(scripts.map((script) => script.channel));
    for (const { channel, loaded } of scripts) {
      void loaded.then((script) => {
        if (this.currentTrackId === track.id) this.viz.setScript(channel, script?.prepared ?? null);
      });
    }

    await settled(scripts.filter((script) => script.channel.type !== 'auto'));
    void settled(scripts).then((loaded) => {
      if (this.currentTrackId !== track.id) return;
      this.funscriptsSection?.classList.toggle('d-none', loaded.length === 0);
      this.publishChannels(loaded.map((script) => script.channel));
    });
  }

  /** Tell the status badges and the assignment UI which channels this track carries. */
  private publishChannels(channels: HapticChannel[]): void {
    this.deviceStatus.setAvailableChannels(channels);
    for (const assignment of this.deviceAssignments) assignment.setAvailableChannels(channels);
  }

  /**
   * Starts loading a track's funscripts, once per track. Each entry knows its channel right away and
   * resolves on its own, so the page and the engines need not wait for the slowest (the Auto script
   * is generated on first request). Funscript chapters apply once the script files loaded.
   */
  private trackScripts(track: TrackInfo): PendingScript[] {
    const cached = this.scriptCache.get(track.id);
    if (cached) return cached;
    const chapterLists: RawChapter[][] = [];
    const scripts = trackFunscripts(track, this.settings.autoFunscriptEnabled).map((fsInfo): PendingScript => {
      const channel: HapticChannel = { type: fsInfo.type, ...(fsInfo.sub ? { sub: fsInfo.sub } : {}) };
      const loaded = fetchFunscript(track, fsInfo).then((funscript) => {
        chapterLists.push(parseFunscriptChapters(funscript));
        const script: LoadedScript = { channel, prepared: prepareScript(funscript.actions, this.settings.funscriptInterpolationMethod) };
        this.funscriptGraph.addScript(track.id, script);
        return script;
      }).catch((err: unknown) => {
        console.warn(`[player] Failed to load funscript ${fsInfo.filename}:`, err);
        return null;
      });
      return { channel, loaded };
    });
    void settled(scripts.filter((script) => script.channel.type !== 'auto'))
      .then(() => this.applyFunscriptChapters(track, chapterLists));
    this.scriptCache.set(track.id, scripts);
    return scripts;
  }

  /**
   * Funscript chapters are only known once the scripts are loaded. They replace the track's
   * chapters unless embedded chapters exist and come first in CHAPTER_SOURCE_PRIORITY.
   */
  private applyFunscriptChapters(track: TrackInfo, lists: RawChapter[][]): void {
    const priority = this.settings.chapterSourcePriority;
    const funscriptRank = priority.indexOf('funscript');
    if (funscriptRank < 0) return;
    if (track.chaptersSource === 'embedded' && priority.indexOf('embedded') < funscriptRank) return;
    const found = lists.filter((list) => list.length > 0);
    if (found.length === 0) return;
    if (found.length > 1) console.warn(`[chapters] ${track.filename}: ${found.length} funscripts define chapters; merging them`);
    const chapters = normalizeChapters(mergeChapters(found), track.durationSeconds);
    if (chapters.length === 0) return;
    track.chapters = chapters;
    track.chaptersSource = 'funscript';
    this.session.updateChapters(track.id, chapters, chaptersVttUrl(track));
  }

  /** OS-level media controls always describe the playing file, not the browsed one. */
  private applyMediaSessionMetadata(track: TrackInfo): void {
    if (!('mediaSession' in navigator)) return;
    const artwork: MediaImage[] = track.hasArtwork
      ? [{ src: artworkUrl(track.id, track.artworkTag), type: 'image/jpeg' }]
      : [];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album,
      artwork,
    });
  }

  private navigateTo(url: string): void {
    this.router.navigateTo(url);
  }
}

/** One funscript of a track: its channel is known at once, the script arrives later (null if it failed). */
interface PendingScript {
  channel: HapticChannel;
  loaded: Promise<LoadedScript | null>;
}

/** Waits for every script to finish loading and resolves to the ones that loaded. */
async function settled(scripts: readonly PendingScript[]): Promise<LoadedScript[]> {
  const loaded = await Promise.all(scripts.map((script) => script.loaded));
  return loaded.filter((script): script is LoadedScript => script !== null);
}

/**
 * "Jump to Jellyfin": the item's page in Jellyfin's web client, in a new tab so playback here goes
 * on. Opened straight from the click, which popup blockers allow.
 */
function openInJellyfin(itemId: string): void {
  window.open(jellyfinItemUrl(itemId), '_blank', 'noopener');
}

function whenIdle(fn: () => void): void {
  if ('requestIdleCallback' in window) requestIdleCallback(fn, { timeout: 2000 });
  else setTimeout(fn, 0);
}

/** Ends the current task so the browser can paint and handle input before continuing. */
function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function main(): Promise<void> {
  settleImagePlaceholders();
  const slotA = qs<HTMLElement>('#player-slot-a');
  const slotB = qs<HTMLElement>('#player-slot-b');
  if (!slotA || !slotB) return;
  const app = await App.create([slotA, slotB]);
  await app.init();
}

document.addEventListener('DOMContentLoaded', () => { void main(); });
