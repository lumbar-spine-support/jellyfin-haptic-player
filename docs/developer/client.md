[← Developer Guide](README.md)

# Client

The client is a single-page app bundled from [src/client/index.ts](../../src/client/index.ts). It uses no framework: plain TypeScript classes, Bootstrap for layout and Video.js 10 (`<video-player>`) for the players. The HAPPY Jellyfin plugin serves it at `<jellyfin>/Happy/Web/`, so it shares Jellyfin's origin. Signing in happens inside the app (the Jellyfin sign-in card).

## Object graph

`App` creates every long-lived object once at startup. The arrows point from owner to the thing it creates or subscribes to.

```mermaid
flowchart TD
  App["App<br/>client/index.ts"]

  subgraph playback["Playback"]
    Session["PlaybackSession<br/>two player slots"]
    Queue["PlaybackQueue"]
    Controller["PlaybackController"]
    Footer["player-footer element"]
    QueueUI["queue panel + add button<br/>in each video-player"]
  end

  subgraph haptics["Haptics"]
    Registry["HapticBackendRegistry"]
    BP["ButtplugClientManager<br/>Intiface"]
    Coyote["CoyoteBackend<br/>only if dglabEnabled"]
    SyncI["FunscriptSync<br/>for Intiface"]
    SyncD["FunscriptSync<br/>for DG-Lab"]
    Status["DeviceStatus"]
    AssignI["DeviceAssignment<br/>#intiface-devices"]
    AssignD["DeviceAssignment<br/>#dglab-devices"]
  end

  Viz["Visualization<br/>funscript timelines"]
  Lib["Library<br/>grid, list, filters, tags"]

  App --> Session & Queue & Controller & Registry & BP & Viz & Lib
  Controller --> Session & Queue & Lib
  Footer -. subscribes .-> Session
  QueueUI -. "QueueTarget<br/>(player/queueTarget.ts)" .-> Controller

  Registry --> BP & Coyote
  App --> SyncI & SyncD
  SyncI --> BP
  SyncD --> Coyote
  SyncI & SyncD -. "onChange" .-> Session
  Status --> Registry
  AssignI --> BP
  AssignD --> Coyote
  Viz -. "onChange" .-> Session
```

Note that each `FunscriptSync` engine and each `DeviceAssignment` list is bound to **one backend**, not to the registry, because each backend has its own delay slider and settings section. Only `DeviceStatus` and the `pagehide` → `stopAll()` handler use the registry.

## Theming

All colours come from `--happy-*` custom properties ("tokens"):

- [public/css/themes/_theme.scss](../../public/css/themes/_theme.scss) turns a palette map into tokens with `tokens($palette)`. It derives the button states, focus colours and the SVG glyphs (checkmark, switch knob, select chevron) the way Bootstrap derives them from `$primary`, so the OLED palette reproduces Bootstrap's compiled values exactly. `app.scss` emits the OLED palette as the defaults.
- Bootstrap is compiled once ([_bootstrap-theme.scss](../../public/css/scss/_bootstrap-theme.scss)). Sass bakes some colours into component rules, so [_bridge.scss](../../public/css/scss/_bridge.scss), emitted after Bootstrap, points the root variables (`--bs-body-bg`, `--bs-primary`, …) and those component rules (`.btn-primary`, focus states, `.form-check-input:checked`, `.form-range` thumbs, menus, `.table-dark`, cards, offcanvas, popovers) at the tokens. It repeats only properties Bootstrap set in the same selector.
- Use `bg-surface`, `bg-app` and `btn-surface` instead of `bg-dark`, `bg-black` and `btn-dark`.
- Text and scrims over video and artwork use the theme-independent `$scrim`/`$on-media` constants in `_variables.scss`.
- Canvases read their colours from CSS (`getComputedStyle`), except signal colours that carry meaning.

Themes are `public/css/themes/<name>.scss` files that only call `tokens()` with a palette; `npm run build:css` compiles them next to their sources. index.html links `theme.css` after `css/app.css`. The plugin answers it with the theme chosen in its settings, so the page has the right colours before any script runs, even on the sign-in card. Without the plugin, the request fails and the OLED defaults in `app.css` apply. The client mirrors the theme on `<html data-theme>` and copies `--happy-bg` into `<meta name="theme-color">`.

To add a theme: add `public/css/themes/<name>.scss`, add the name to `THEMES` (`src/shared/types.ts`) and `ClientSettings.Themes` (C#), add an `<option>` to `configPage.html` and describe it in `docs/configuration.md`. The theme test checks that these lists agree.

`test/scripts/themeColors.test.ts` fails on literal colours in `public/css/scss/` (outside `_variables.scss` and the Bootstrap theme) and on `bg-dark`/`bg-black`/`btn-dark` in the HTML.

### Player

The Video.js skin takes its look from Bootstrap's CSS variables. The mapping lives in [public/css/scss/_videojs.scss](../../public/css/scss/_videojs.scss):

- `:root` sets the accent color and font.
- An unlayered `.media-skin` block sets the control size (the height of a `.btn`), the radii (`--bs-border-radius*`) and the focus ring (`--bs-focus-ring-*`). It must stay unlayered so it overrides the skin's `@layer base.theme` defaults.

To restyle the player, change the theme tokens instead of the skin CSS.

## Bootstrap

```mermaid
sequenceDiagram
  autonumber
  participant M as main()
  participant PS as PlaybackSession
  participant A as App
  participant P as HAPPY plugin
  participant J as Jellyfin

  M->>PS: create([#player-slot-a, #player-slot-b])
  PS->>PS: await customElements.whenDefined('video-player')
  M->>A: new App(session)
  Note over A: constructor: registry.add(buttplug),<br/>Intiface sync engine, DeviceStatus,<br/>Visualization, Library, PlaybackController
  M->>A: init()
  A->>A: connectJellyfin(): jellyfinUrlFromPage(location)<br/>not under /Happy/Web/ → notice, stop
  opt no stored HAPPY session
    A->>J: ensureSignedIn: sign-in card →<br/>POST /Users/AuthenticateByName
    J-->>A: AccessToken, User
  end
  A->>P: GET /Happy/Config
  P-->>A: ClientSettings (built-in defaults if this fails)
  A->>A: useJellyfin(connection, suffixes, chapter priority)
  A->>A: seek step, artwork options, bind library,<br/>Intiface settings, toggles, timeline window
  A-->>P: when idle: GET /Happy/Info → version badge
  A->>A: mount Intiface DeviceAssignment, initHapticControls
  opt dglabEnabled
    A->>A: initDglab: new CoyoteBackend(token callback, dglabRelayUrl),<br/>sync engine, DeviceAssignment, bindPairingPanel
  end
  A->>A: playback.onActiveTrack(onActiveTrackChanged)
  A->>A: bindLogout()
  A->>J: loadLibrary(): GET /Items, /Happy/Funscripts, playlists
  J-->>A: items → buildLibrary() → LibraryResponse
  A->>A: restorePlayback(): happy-resume → playback.cue(id, position),<br/>rememberPlayback(session)
  A->>A: router.start()
  Note over A: listeners: popstate → route,<br/>pagehide → haptics.stopAll(), save resume point
```

The settings need a signed-in user, so `init()` signs in before it fetches them. User settings live in `localStorage` (all keys start with `happy-`). The plugin's values from `/Happy/Config` (edited on its dashboard page) are only **defaults** for keys that have no stored value. Simple values go through `storedSetting(key, fallback)` in `utils/storedSetting.ts`, which parses to the fallback's type.

The settings panel is wired by small modules instead of `App`: `components/settings/intiface.ts` (address, scheme, Connect), `components/settings/haptics.ts` (delay and update-rate sliders), `components/settings/toggle.ts` (blur, funscript heat and keep-screen-on switches) and `components/haptic/dglab/pairingPanel.ts` (DG-Lab relay and QR code).

Auto-reconnect: `happy-intiface-last-state` / `happy-dglab-last-state` become `connected` on a successful connection and `disconnected` only on an explicit Disconnect click. `happy-dglab-last-seen` is refreshed on every relay frame (heartbeats every 30 s) and on `pagehide`; DG-Lab reconnects only while it is younger than `DGLAB_DETACH_GRACE_MS` (`src/shared/dglab.ts`), otherwise the section stays *Disconnected*.

Intiface drops are retried by `bindIntifaceSettings()` with backoff (1 s doubling to 15 s) and on `visibilitychange`, but only after a connection made in the same page session and while `happy-intiface-last-state` is `connected`. Intiface pings only after 10 s without traffic and drops the client after the next 10 s without a pong, which happens when Android Chrome freezes the tab with the screen off. `keepScreenOnWhilePlaying()` (`utils/wakeLock.ts`) therefore holds a screen wake lock while the active player is playing and the page is visible, unless the `happy-keep-screen-on` toggle is off.

## Jellyfin data layer

[api.ts](../../src/client/api.ts) is still the only module the rest of the client calls for data. `useJellyfin()` points it at a signed-in `JellyfinConnection`; everything behind it lives in [src/client/jellyfin/](../../src/client/jellyfin/):

| File | Role |
| --- | --- |
| `serverUrl.ts` | `jellyfinUrlFromPage()`: Jellyfin's address is everything before `/Happy/Web/` in the page URL (case-insensitive), so a base URL such as `/jellyfin` is kept; `null` when the page comes from elsewhere |
| `connection.ts` | `JellyfinConnection`: sign-in, `localStorage` session keyed to the server URL, `MediaBrowser` authorization header with a stable `DeviceId` (from `crypto.getRandomValues`, since `randomUUID` is missing on plain-HTTP origins), `request()` that forgets the session and calls `onUnauthorized` (a reload) on `401`, sign-out via `POST /Sessions/Logout`. It never reads jellyfin-web's sign-in; a stored session from older versions that did (`borrowed: true`) is dropped on load without signing out on the server |
| `signIn.ts`, `signIn.html` | Full-screen sign-in card shown by `ensureSignedIn()` until a session exists; `showMissingServerNotice()` when the page is not served from `/Happy/Web/` |
| `library.ts` | `loadLibrary(api, options)`: one `/Items` request with `Fields=Path,Tags,Genres,Overview,Chapters,Trickplay,People` and `EnableUserData=true`, `/Happy/Funscripts` (404 = plugin missing → no funscripts), playlists and their entries, and the favorite people (`loadFavoritePeople()`: `/Persons` and `/Artists` with `isFavorite=true`, trusting only `UserData.IsFavorite`; a failure only warns). `loadItem()` fetches one item (a person's `Overview` for their page), `loadServerId()` the id from `/System/Info/Public` that links into Jellyfin's web client need. `setFavorite(api, id, favorite)`: `POST`/`DELETE /UserFavoriteItems/{id}`. Takes any `JellyfinApi` (`userId` + `request()`), so the integration tests drive it from Node |
| `mapper.ts` | Pure DTO → `TrackInfo`/`LibraryResponse` mapping: `MediaType` decides audio/video, tags = Tags ∪ Genres, description = Overview, embedded chapters (when `embedded` is in the priority), trickplay resolution closest to 320 px, `kind` (`movie`/`episode`) and `episode` from the item `Type` and series fields, artists = `Author` people (audiobooks), else `Artists`, else `AlbumArtist`, else directors (else producers) for films and episodes, each listed in `artists` and joined in `artist`, client-side albums and TV seasons (`shared/albums.ts`: `buildAlbums()`, `buildSeasons()`, with `jellyfinId` = the shared `AlbumId` of the tracks or the season id), `isFavorite` from `UserData.IsFavorite` of items and playlists, `people` = every `People` entry plus `ArtistItems`/`AlbumArtists` with an item id (`creditsOf()`), gathered by name into `LibraryResponse.people` (`shared/people.ts`: `buildPeople()`) |
| `urls.ts` | `streamUrl()` (`static=true&ApiKey=`), `imageUrl()` (tag, max 1000 px, no token), `trickplaySheetUrl()`, `trickplayVtt()` |
| `playback.ts` | `resolvePlayback()`: `POST /Items/{id}/PlaybackInfo` with the device profile (`utils/deviceProfile.ts`, built from `canPlayType`/`MediaSource.isTypeSupported`; MKV counts as playable in Chromium) and `SubtitleStreamIndex=-1` so nothing is burnt in. `toPlaybackSource()` keeps `streamUrl()` when `SupportsDirectPlay`, else Jellyfin's `TranscodingUrl` (token as `ApiKey`, `TranscodeReasons` parsed for the overlay). `stopTranscode()`, `pingTranscode()`, `fetchTranscodingInfo()` |
| `dto.ts` | The subset of Jellyfin's PascalCase shapes HAPPY reads |

`chaptersVttUrl()` and `storyboardVttUrl()` build WebVTT in the browser (`shared/webvtt.ts`) and return `blob:` URLs, cached per chapter list and per track. Blob URLs are same-origin, so `<track>` needs no CORS. Media and images come from the page's own origin. Both `<video>` elements in `public/index.html` and `loadImage()` (playlist collage) still use `crossorigin="anonymous"`, so WebGL (VR) and `canvas.toDataURL()` keep untainted frames even if media came from another origin.

The logout button (`bindLogout()`, bound after the sign-in) shows whenever there is a Jellyfin session; `logout()` signs out of Jellyfin and reloads, which shows the sign-in card. `initDglab()` runs after the sign-in as well: `CoyoteBackend` gets the token through a callback and offers it to the relay as the `jellyfin.<token>` WebSocket subprotocol, so the DG-Lab auto-reconnect never dials without one.

## Routing

All state that should survive a reload is in the query string. The `Router` in `router.ts` maps it onto handlers that `App` supplies. `router.navigateTo(url)` pushes history and calls `handleRouteChange()`, and so does the browser back button. Playlist and album pages are rendered by `DetailView` (`components/library/detail.ts`). Their track list is a `.media-table` like the library's list view and uses the same rows (`components/library/mediaRows.ts`, template `media-row.html`). Neither table has a header; the library sorts through its toolbar.

The pen button on a playlist page (`canDelete` playlists, like *Delete playlist*) puts `DetailView` in edit mode: `#detail-view[data-editing]` swaps the buttons marked `.detail-browse-only` and `.detail-edit-only`, and the rows come from `createEditTrackRow()`. Order, selection and name live in a `PlaylistDraft` (`components/library/playlistDraft.ts`, no DOM), whose entries have their own `uid` because a playlist can hold a track twice. Row elements are kept per `uid` and only moved, so a reorder keeps checkboxes and loaded art. Dragging uses `startRowDrag()` ([@/components/videojs/ui/row-drag.ts](../../@/components/videojs/ui/row-drag.ts)), shared with the queue panel. The header follows the draft; the cover is rebuilt only when the first four entries change. Save goes through `App.savePlaylist()` to `updateJellyfinPlaylist()`, which sends only what changed (`PlaylistDraft.changes`), then `Library.upsertPlaylist()` redraws the library, so its covers follow too. `applyPlaylistCover()` drops a collage that a newer request for the same image replaced. Jellyfin undoes updates sent right after `POST /Playlists` returns (see the integration test's `settle()`).

```mermaid
flowchart TD
  R(["handleRouteChange()"]) --> Tags{"?tag=… present?"}
  Tags -- yes --> SetTags["library.setActiveTags"] --> V
  Tags -- no --> V{"?view="}
  V -- docs --> Docs["showDocs(id or 'index')<br/>GET /Happy/Docs/:page → Markdown.renderDoc"]
  V -- "player + id" --> Track["openTrack(id)"]
  V -- "playlist + id" --> PL["showPlaylistDetail"]
  V -- "album + id" --> AL["showAlbumDetail"]
  V -- "person + id" --> PE["showPersonDetail"]
  V -- "none" --> LibV["showLibrary"]
```

`App` keeps the library's scroll position across views: `rememberLibraryScroll()` saves it when the grid is what's leaving the screen, and `showLibrary()` restores it. Scrolling between views is instant (`$enable-smooth-scroll: false` in `_bootstrap-theme.scss`). Two details make that work: `render()` rebuilds the library in batches, so `showLibrary()` calls `Library.renderUntilScrollable()` to make the page tall enough first, or the scroll would clamp to the first batch. And the browser's own restore on Back uses the position `pushState` stored, so `openTrack()` pushes before it resets the scroll.

| URL | View |
| --- | --- |
| `./` | Library grid or list, filters and sort in `localStorage` |
| `./?tag=a&tag=b` | Library filtered by tags |
| `./?view=album&id=…` | Album detail |
| `./?view=playlist&id=…` | Playlist detail |
| `./?view=person&id=<Jellyfin person or artist id>` | Person page |
| `./?view=player&id=<trackId>` | Track page |
| `./?view=docs&id=<page>` | In-app user documentation |

`Library.render()` builds one `LibraryRow` per album, playlist, track and video, sorts them once with `sortLibraryItems()` (`shared/libraryFiltering.ts`; for the *Shuffle* sort `shuffleLibraryItems()` ranks each row by a hash of its morph key and a seed, so filtering keeps the shuffled order and only the shuffle button picks a new seed), and renders the same order as cards (`buildCard`) and table rows (`buildRow`). The filter dropdowns are generated from `MEDIA_FILTERS` and from `ROLE_LABELS` (`components/haptic/icons.ts`), and the sort menu from `LIBRARY_SORT_MODES` (the fields plus `shuffle`). Adding a toy type or sort field only means adding an entry there. Filter state is kept as two `Set`s plus the `favoritesOnly` flag and saved as `{ [data-filter-type]: boolean, favorites: boolean }` under `happy-library-filters`; the sort order and shuffle seed are saved under `happy-library-sort`. Before the rows are built, `applyAlbumDisplay()` applies the *Album Display* setting (`happy-album-display`, bound with `bindSelect()` in `components/settings/toggle.ts`): `albums` drops the tracks and videos of albums with more than one track (`groupedTrackIds()`, from all albums, so filtering an album out does not bring its tracks back) and lets the album search match its track titles; `tracks` drops those albums. In every mode, albums of a single track are dropped (only their track shows), and `countMediaMatches()` does not count them as albums. TV seasons follow *TV Season Display* (`happy-season-display`) instead: `applyGroupDisplay()` runs `applyAlbumDisplay()` once for music albums and once for seasons. Each item belongs to one media filter (`trackCategory()`, `albumCategory()`); `bindMediaFilterMenu()` rebuilds the media dropdown after the library loads and offers *Movies* and *TV series* only when items of that kind exist (`OPTIONAL_MEDIA_FILTERS`), dropping saved selections of absent kinds. Episode titles are formatted by `trackTitle()` ([components/library/titles.ts](../../src/client/components/library/titles.ts), `S03E09 Name – Series`, the series name behind the `happy-episode-series-name` toggle) for cards, rows, sorting and the player; `TrackInfo.title` stays Jellyfin's name.

The tags view (`renderTagView()`) lists the tags that `reachableTags()` still allows, grouped by `groupTagsByLetter()` (`shared/libraryFiltering.ts`: first letter without accents, `#` for anything else, empty letters omitted). Each `.tag-letter-group` is a two-column grid; its `.tag-letter` is `position: sticky; top: 0`, so it stays on screen while its group scrolls and is pushed out by the group's end. An `IntersectionObserver` swaps `.tag-letter-group-pending` for `.tag-letter-group-shown` when a group enters the viewport, which pops its letter in (skipped with reduced motion). The letters are decorative (`aria-hidden`); each group is a `section` labelled with its letter.

Favorites are Jellyfin's per-user flag (`TrackInfo.isFavorite`, `PlaylistInfo.isFavorite`). Albums are client-side and have none; the favorites filter keeps an album when one of its tracks is a favorite (`albumHasFavorite()`). Every heart button goes through [components/library/favorites.ts](../../src/client/components/library/favorites.ts): `createFavoriteButton()` for cards and rows, `bindFavoriteButton()` to point the static button on the playlist page at the current playlist. `toggleFavorite()` flips the flag on the in-memory object at once, calls `setJellyfinFavorite()` and reverts when Jellyfin refuses; all buttons with the same `data-favorite-id` are redrawn and `notifyFavoriteChanged()` updates the player. In the player, `<media-favorite-button>` ([@/components/videojs/ui/favorite-button.ts](../../@/components/videojs/ui/favorite-button.ts), between loop and settings in the control bar) reads the track id from its own `<video-player>`'s `data-track-id` (set by `PlaybackSession.loadSlot()`), so each slot shows its own track. It asks the `FavoriteTarget` that `App` publishes with `setFavoriteTarget()` ([features/favorite.ts](../../@/components/videojs/features/favorite.ts)), the same pattern as the skip buttons. The library is not re-rendered, so an item that stops being a favorite stays in a filtered view until the next render. See [use case: mark a favorite](use-cases/favorite.md).

The people view (`renderPeople()`, a fourth `LibraryViewMode` stored like the others in `happy-view-mode`) shows a card per `PersonInfo` in `#people-grid`, which shares `#track-grid`'s CSS grid; the pictures are 2:3 (`.person-card`). It is only built while it is the current view. `countMediaByArtist()` (`shared/libraryFiltering.ts`) counts, in one pass over the library, what each name's artist filter would find next to the selected plain tags; people with nothing are hidden, and the search box matches names instead of offering suggestions. The artist filter matches `artistFilterNames()` = `artists` plus every `people` name, so a person's filter finds what their card counts, and `PersonInfo.trackIds` is what their page shuffles (`QueueSource` `{ type: 'person' }`). *Apply filter* (`Library.applyPersonFilter()`) adds `artist:<name>` and returns to the last media view (`happy-content-view-mode`); the tag view therefore shows artist chips too, and `countMediaMatches()`/`reachableTags()` honour them. The person page reuses `DetailView` (`showPerson()`): `setPersonLayout()` hides the rows, shuffle and enqueue buttons and shows `#detail-description` (the biography, fetched per visit and rendered with `Markdown.render()`), the funnel and the Jellyfin button; play shuffles. Every "⋯" menu (`createQueueMenu(options)`, `queueMenu.ts`) offers *Jump to Jellyfin* for items with a Jellyfin id: `App` opens `jellyfinItemUrl()` (`<jellyfin>/web/#/details?id=…&serverId=…`) in a new tab from the click itself, so the server id is fetched ahead (`prefetchServerId()`).

Grid cards start with `CARD_SQUARE_GRID_CLASSES`. When an album or track card's artwork loads, `classifyArtAspect()` (`client/utils/artAspect.ts`) checks its natural size. Art at a ratio of 1.2 or wider switches the card to `CARD_LANDSCAPE_GRID_CLASSES` with `.track-card-landscape`, which spans two columns and shows the image at 2:1 (only with `cardViewWideLandscapeArtwork`; otherwise it stays square). Art at a ratio of 1/1.2 or taller adds `.track-card-portrait` (with `cardViewLargePortraitArtwork`), which spans two columns and two rows. Its image is taken out of flow (absolute, full height, own width, centred), so the square cards of both rows set the height and the whole portrait shows. `#track-grid` is a CSS grid (2/4/6 columns at xs/sm/lg) with `grid-auto-flow: dense`, so smaller cards fill gaps left by wide or tall ones. Playlist cards and the fallback art stay square. If `cardViewForceSquareArtwork` is on, every card stays square.

Switching views on the library route goes through `Library.morphView()`, a [View Transition](https://developer.mozilla.org/docs/Web/API/View_Transition_API). `render()` stamps each card and row with `data-morph-key` (`album-`, `playlist-` or `track-` plus the id), and the templates mark the art with `data-morph`. Before the switch, only items on screen in the outgoing view get a `view-transition-name` (`morph-art-<n>`); after `applyView()` the items with the same keys in the incoming view get the same names, so their art morphs and everything else cross-fades. The first visible item is kept at the same scroll offset. Names are cleared when the transition ends. Without `document.startViewTransition`, or with `prefers-reduced-motion`, the switch is instant. The CSS (`view-transition-class` `morph-art`) is at the end of `_layout.scss`.

## The two-player model

There are two `<video-player>` elements. `PlaybackSession` decides which one does what:

- **active slot**: owns playback. The footer bar, the OS media controls and **haptics** follow it.
- **focused slot**: the one visible on the track page you are looking at.

Usually they are the same slot. They differ when you browse to another track while something is playing: the new track loads **stopped** into the other slot, and the playing one keeps going (in the footer). If you press play on the browsed track, that slot becomes active and the other one pauses. Nothing is reloaded or moved, so fullscreen and picture-in-picture survive the handoff.

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Idle
  Idle: Nothing played yet<br/>active = focused = slot 0

  Idle --> Same: browse(A), play
  Same: Watching the playing track<br/>focused = active

  Same --> Split: browse(B) while A plays
  Split: Browsing another track<br/>B loaded paused in the other slot,<br/>A keeps playing in the footer

  Split --> Same: press play on B<br/>promote(B): A pauses, B becomes active
  Split --> Same: browse(A) again<br/>focus returns to the active slot
  Same --> Same: track ends + autoplay<br/>controller.step(1) loads next into active slot
```

Everything that changes the active track goes through one path:

```mermaid
flowchart LR
  subgraph triggers["Triggers"]
    Play["user presses play<br/>on the focused player"]
    Step["player prev/next,<br/>queue panel jump"]
    Ended["track ended<br/>+ autoplay"]
    Detail["album/playlist<br/>Play / Shuffle"]
  end
  Play --> Promote["PlaybackSession.promote(slot)<br/>only if it was not active yet"]
  Step & Ended & Detail --> Activate["PlaybackController<br/>activate / step / jumpTo / playCollection<br/>queue updated first, then session.start"]
  Activate --> Promote
  Activate --> Emit
  Promote --> Emit["session emits onChange"]
  Emit --> CtrlChange["PlaybackController.onSessionChange<br/>active id changed?"]
  CtrlChange --> OnActive["App.onActiveTrackChanged(track)"]
  OnActive --> Engines["FunscriptSync engines:<br/>clearScripts → loadScripts → resyncNow"]
  OnActive --> MediaSession["navigator.mediaSession metadata"]
  OnActive --> Follow["if a track page is open for another id:<br/>openTrack(new id)"]
```

The detailed sequence is in [Browse and play a track](use-cases/browse-and-play.md).

### Resume after reload

`components/player/resume.ts` keeps the last played file and position in `localStorage['happy-resume']` (`{ trackId, position }`). `rememberPlayback(session, storage)` follows the session's `onChange`: while the active track plays it writes every 5 s of playback, and at once on pause, on a seek, on a track change and on `pagehide`/hidden (the returned `flush`). It only writes for a track that has played in this page, so a restored file that is still loading at zero never overwrites its own point. `resumePosition()` stores 0 for the first 5 s and the last 10 s. With `ClientSettings.resumePlayback` off (the plugin's *Resume the last played file*), `restorePlayback()` only clears the stored point and neither cues nor saves.

On start, `App.restorePlayback()` runs after the library loads and **before** `router.start()`: `PlaybackController.cue(id, position)` → `PlaybackSession.cue(request, position)` loads the file into the *active* slot, paused, with the stream loader's `startAt` (hls.js `startPosition`, otherwise a seek on `loadedmetadata`). The usual `onSessionChange` path then queues it alone and points haptics and the Media Session at it, without playing anything. Because the active slot already holds it, the router's `browse()` of that file's page reuses it instead of loading the second slot. A stored id that is no longer in the library is cleared.

### Funscripts on the client

`App.trackScripts(track)` starts downloading each script of `trackFunscripts(track, autoFunscriptEnabled)` (the files in `track.funscripts`, plus the generated Auto script when enabled) through the plugin and caches the result per track id in `scriptCache`. Each entry is a `PendingScript { channel, loaded }`: the channel is known at once, `loaded` resolves to a prepared `LoadedScript` (or `null` when it failed) on its own, because the Auto script can take far longer than the files:

- `Visualization.mount(container, channels)` draws one row per channel at once, as a glowing placeholder (Bootstrap `placeholder-glow`, on the canvas and the label, `aria-busy`); `setScript(channel, prepared)` fills a row in, or removes it when the script failed.
- Drawing stays cheap for long, dense scripts: `decimateCurve` (`visualization/geometry.ts`) reduces the polyline to first/min/max/last per device-pixel column before stroking, and a row only redraws its canvas when the visible window, size, colours or script changed; otherwise a frame just moves the cursor overlay (so the whole-track view is not stroked again during playback).
- For the active track, each script joins the running `FunscriptSync` engines with `addScript()` as it arrives, which does not stop the devices like `resyncNow()` would. `activeGeneration` drops scripts of a track that is no longer active.
- `openTrack()` waits for the script files (not the Auto script) before autoplay, as before.

Scripts are prepared once with `prepareScript()` from [shared/interpolation.ts](../../src/shared/interpolation.ts). See [haptics.md](haptics.md#funscript-pipeline).

The raw JSON also carries `metadata.chapters`. Once the script files of a track are loaded, `applyFunscriptChapters()` merges them (`parseFunscriptChapters`, `mergeChapters`, `normalizeChapters`) and, unless embedded chapters exist and come first in `chapterSourcePriority`, replaces `track.chapters` and calls `PlaybackSession.updateChapters()`, which swaps the chapter `<track>` of every slot showing that track without reloading the media.

The description on the track page is `track.description` (the Jellyfin overview), rendered with `Markdown.render`; a markdown-it core rule shifts its headings by the `descriptionHeadingLimit` setting (h1 → h<limit>, capped at h6). It and the tags render as soon as the page opens, without waiting for the scripts.

### Loading placeholders

Things still loading glow with Bootstrap's placeholders (`placeholders` is imported in `_bootstrap-theme.scss`):

- **Covers** in the grid, the list and the album/playlist header carry `placeholder` inside a `placeholder-glow` until they load. `settleImagePlaceholders()` ([utils/imagePlaceholders.ts](../../src/client/utils/imagePlaceholders.ts)) is one capture-phase `load`/`error` listener on the document that removes the class from any image; `markImageLoading()` sets it on a reused `<img>` only when its new source is not already shown (which would fire no `load`).
- **Description and tags** of a file page opened directly (`?view=player`) wait for the whole library; until it arrives `showPlayerPlaceholders()` fills them with glowing lines and chips ([templates/description-placeholder.html](../../src/client/templates/description-placeholder.html), [templates/tags-placeholder.html](../../src/client/templates/tags-placeholder.html)).
- **Funscript timelines** glow per row until their script loads (above).

## Video.js integration

The `@/components/videojs/` folder holds the ejected Video.js skin and small feature add-ons:

| Feature | File | Used by |
| --- | --- | --- |
| Loop (repeat one) | `features/loop.ts` | `PlaybackSession.setLoop` |
| Repeat mode | `features/repeat.ts` | `PlaybackController.applyRepeat`, `advance` |
| Skip prev/next | `features/skip.ts` | `PlaybackController` registers itself with `setSkipTarget` |
| Chapters & thumbnails | `features/chapters.ts` | `PlaybackSession.loadSlot` → `setMediaChapters` / `setMediaStoryboard` replace default `<track kind="chapters">` and `<track kind="metadata" label="thumbnails">` elements pointing at the client-generated `blob:` WebVTT (chapters; trickplay thumbnails with `#xywh=` cues into Jellyfin's sheets, cropped to one eye for VR180). `<media-time-slider-chapters>`, `<media-time-slider-chapter-title>` and `<media-slider-thumbnail>` render them natively; `ui/chapter-snap.ts` snaps slider presses to `chaptersCues` |
| VR180 view | `features/vr.ts`, `ui/vr-buttons.ts` | Reacts to `data-vr-format` set by `PlaybackSession.loadSlot` |
| Funscript graph | `features/funscript-graph.ts`, `ui/funscript-graph.ts` | `FunscriptGraph` (`components/player/funscriptGraph.ts`) replaces each slot's `funscript-graph` app text track (`store.addTextTrack`) with one cue per slice (300) carrying the intensity, from the scripts assigned to a connected toy (`haptics.hasFeaturesFor`), or from all the track's scripts while none is, merged by maximum. `<media-funscript-graph>` reads those cues from the store (`selectTextCues`, `watchTextCues`) and draws a smooth SVG line with a fading fill above the time slider; the slider itself is untouched. Intensity is per script type (`shared/heat.ts`): speed relative to the script's 98th-percentile speed for `stroker`/`machine`, position otherwise; the timelines colour by it too. Each script's profile is kept per duration, so a toy or assignment change only re-merges |

## VR180 playback

`parseVrFormat()` ([src/shared/vrFormat.ts](../../src/shared/vrFormat.ts)) detects VR180 from the filename; `PlaybackController` stores it in `PlaybackRequest.vr` and `PlaybackSession.loadSlot` mirrors it as `data-vr-format` (`180-sbs` / `180-tb`) on `<video-player>`. Each slot keeps its own VR state.

Rendering lives in [src/client/components/vr/](../../src/client/components/vr/) and has no Video.js imports:

| File | Role |
| --- | --- |
| `camera.ts` | Pure math: perspective/rotation matrices, drag → yaw/pitch, clamping to the front hemisphere, device orientation → yaw/pitch |
| `projection.ts` | WebGL2 fullscreen-triangle shader that turns a camera ray into equirect UVs of one eye; takes arbitrary projection/rotation matrices so WebXR views can reuse it |
| `types.ts` | `VrMode` (`flat` / `inline` / `immersive`) and the `VrView` start/stop contract |
| `inline.ts` | `InlineVrView`: canvas over the (transparent) `<video>`, pointer drag, pinch/wheel zoom, optional gyroscope, `requestVideoFrameCallback` uploads |
| `dragGuard.ts` | Capture-phase `pointerup` filter on `<media-container>` so a drag on the VR canvas does not trigger the skin's tap/double-tap gestures |

`features/vr.ts` keeps one controller per media element: it observes `data-vr-format`, defaults VR tracks to `inline`, resets on `loadstart`, and exposes `setVrMode`, `toggleVrGyro` and `resetVrView` through `selectVr`. The gyro button only shows on coarse-pointer devices in a secure context.

The test fixtures were generated with:

```bash
ffmpeg \
  -f lavfi -i "color=c=0x402020:s=960x480:r=30:d=30,drawgrid=w=120:h=120:t=2:c=white@0.35,drawgrid=w=30:h=30:t=1:c=white@0.12,drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf:text='LEFT EYE':fontcolor=white:fontsize=64:x=(w-text_w)/2:y=(h-text_h)/2,drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf:text='VR180 SBS  •  960x480':fontcolor=white:fontsize=24:x=(w-text_w)/2:y=h-50" \
  -f lavfi -i "color=c=0x202040:s=960x480:r=30:d=30,drawgrid=w=120:h=120:t=2:c=white@0.35,drawgrid=w=30:h=30:t=1:c=white@0.12,drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf:text='RIGHT EYE':fontcolor=white:fontsize=64:x=(w-text_w)/2:y=(h-text_h)/2,drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf:text='VR180 SBS  •  960x480':fontcolor=white:fontsize=24:x=(w-text_w)/2:y=h-50" \
  -filter_complex "[0:v][1:v]hstack=inputs=2" \
  -t 30 \
  -c:v libvpx-vp9 -b:v 1M -crf 30 \
  -pix_fmt yuv420p \
  -metadata:s:v stereo_mode=left_right \
  vr180-sbs-test-480p.webm

ffmpeg \
  -f lavfi -i "color=c=0x402020:s=960x480:r=30:d=30,drawgrid=w=120:h=120:t=2:c=white@0.35,drawgrid=w=30:h=30:t=1:c=white@0.12,drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf:text='TOP / LEFT EYE':fontcolor=white:fontsize=64:x=(w-text_w)/2:y=(h-text_h)/2,drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf:text='VR180 TB  •  960x480':fontcolor=white:fontsize=24:x=(w-text_w)/2:y=h-50" \
  -f lavfi -i "color=c=0x202040:s=960x480:r=30:d=30,drawgrid=w=120:h=120:t=2:c=white@0.35,drawgrid=w=30:h=30:t=1:c=white@0.12,drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf:text='BOTTOM / RIGHT EYE':fontcolor=white:fontsize=64:x=(w-text_w)/2:y=(h-text_h)/2,drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf:text='VR180 TB  •  960x480':fontcolor=white:fontsize=24:x=(w-text_w)/2:y=h-50" \
  -filter_complex "[0:v][1:v]vstack=inputs=2" \
  -t 30 \
  -c:v libvpx-vp9 -b:v 1M -crf 30 \
  -pix_fmt yuv420p \
  -metadata:s:v stereo_mode=top_bottom \
  vr180-tb-test-480p.webm
``` 

## Code map

| Topic | Files |
| --- | --- |
| App, routing, views | [src/client/index.ts](../../src/client/index.ts), [router.ts](../../src/client/router.ts), [components/library/detail.ts](../../src/client/components/library/detail.ts) |
| Settings panel | [components/settings/](../../src/client/components/settings/), [haptic/dglab/pairingPanel.ts](../../src/client/components/haptic/dglab/pairingPanel.ts), [utils/storedSetting.ts](../../src/client/utils/storedSetting.ts) |
| Playback | [player/session.ts](../../src/client/components/player/session.ts), [player/controller.ts](../../src/client/components/player/controller.ts), [player/queue.ts](../../src/client/components/player/queue.ts), [player/footer.ts](../../src/client/components/player/footer.ts), [player/stream.ts](../../src/client/components/player/stream.ts), [player/playbackInfo.ts](../../src/client/components/player/playbackInfo.ts) |
| Library UI | [components/library/index.ts](../../src/client/components/library/index.ts), [shared/libraryFiltering.ts](../../src/shared/libraryFiltering.ts) |
| Data facade, Jellyfin | [api.ts](../../src/client/api.ts), [jellyfin/](../../src/client/jellyfin/library.ts), [shared/albums.ts](../../src/shared/albums.ts), [shared/funscriptNames.ts](../../src/shared/funscriptNames.ts), [shared/webvtt.ts](../../src/shared/webvtt.ts) |
| Timelines | [haptic/visualization/index.ts](../../src/client/components/haptic/visualization/index.ts) |
| Video.js | [@/components/videojs/player.ts](../../@/components/videojs/player.ts), `@/components/videojs/features/` |
| VR180 | [components/vr/](../../src/client/components/vr/), [shared/vrFormat.ts](../../src/shared/vrFormat.ts), `@/components/videojs/features/vr.ts` |

## Stream loading and playback info

`PlaybackSession` attaches media through a `StreamLoader` ([player/stream.ts](../../src/client/components/player/stream.ts)); the app passes `jellyfinLoader`, tests the default `directLoader` (just `src`). For a video, `jellyfinLoader` clears the element, asks `resolveMediaSource()` (`api.ts` → `jellyfin/playback.ts`) and then sets the direct URL, or plays Jellyfin's HLS through hls.js (`public/vendor/hls/hls.light.min.js`, copied by `scripts/copy-vendor-assets.js` and loaded on first use, so it stays out of `app.js`) or natively where MSE is missing. `start()` awaits the stream's `ready` before playing. A transcode is pinged every 30 s and stopped (`DELETE /Videos/ActiveEncodings`) when its slot loads another track or the page unloads. If `PlaybackInfo` fails, the original file plays as before.

`jellyfinLoader` creates one `JellyfinStream` per loaded video. It also switches streams: `select({ audio, subtitle })` keeps text subtitles client-side (a `<track data-jellyfin-subtitle>` with Jellyfin's `/Videos/{id}/{mediaSourceId}/Subtitles/{index}/0/Stream.vtt`), while another audio stream (`AudioStreamIndex`, direct play off, since the file plays only its own default) or an image subtitle (`SubtitleStreamIndex`, burnt in) asks `PlaybackInfo` again and reloads at the same position and play state, stopping the previous transcode. On a media error or a fatal hls.js error it retries once: direct play falls back to Jellyfin's stream, a copied video to a re-encoded one (`AllowVideoStreamCopy=false`). The device profile's `CodecProfiles` (HEVC/AV1/VP9 `VideoRangeType`, H.264 profile and 8-bit only, Dolby Vision only where `dvh1` decodes) keep Jellyfin from copying streams the browser cannot parse, as its own web client does. *Audio track* and *Subtitles* in the settings menu ([player/trackMenus.ts](../../src/client/components/player/trackMenus.ts), `data-track-menu` in `skin.html`) show for movies and episodes (`PlaybackRequest.kind`) and list `StreamInfo.audioTracks`/`subtitleTracks` under Jellyfin's `DisplayTitle`.

*Playback info* in each player's settings menu (`data-playback-info-toggle` in `skin.html`, stored as `happy-playback-info`) shows `.media-playback-info` over the video: method and `TranscodeReasons`, source container and streams from `PlaybackInfo`, target codecs and encoder speed from the session's live `TranscodingInfo` (polled every 3 s while transcoding), and the element's size, dropped frames and buffer. [player/playbackInfo.ts](../../src/client/components/player/playbackInfo.ts) samples it every second while the overlay itself is visible (`<video-player>` is `display: contents`, so it has no box to test); the rows come from the pure `formatPlaybackInfo()` (`playbackInfoFormat.ts`).

The *Cinema mode* button in each player's top bar, between cast and PiP (`data-cinema-toggle` in `skin.html`, `bi-film` as the `cinema` icon, dimmed until `data-active`; its tooltip carries an authored `<media-tooltip-shortcut>` `T`, because the skin only fills label and shortcut in for its own buttons), and the `t` key ([player/cinema.ts](../../src/client/components/player/cinema.ts), stored as `happy-cinema`) only toggle `body.cinema`. `_videojs.scss` then widens the visible `.player-slot` to the window's full width (`--app-viewport-width`, the measured `clientWidth`, because `100vw` counts the always-shown scrollbar) and caps the video's height between the navbar and the footer bar. A slot whose `<video-player>` is `.audio-only` is left alone and hides the button, and the `t` key does nothing unless the visible slot holds a video. On touch-only devices (`CINEMA_UNSUPPORTED_QUERY`, `(hover: none) and (pointer: coarse)`, mirrored in `_videojs.scss`) the button is hidden and `body.cinema` is never set, without touching the stored choice; a `change` listener re-applies it when the query flips. `isCinemaHotkey()` ignores modifiers, key repeat and typing into fields.
