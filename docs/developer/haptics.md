[← Developer Guide](README.md)

# Haptics

This page covers everything between "a funscript file exists" and "a toy moves". All of it runs in the browser. The Jellyfin plugin only lists and serves funscript files. It does **not** interpolate or modify them.

## Concepts

```mermaid
erDiagram
  TRACK ||--o{ FUNSCRIPT : "has, by filename stem"
  FUNSCRIPT ||--|| CHANNEL : "defines"
  CHANNEL ||--o{ FEATURE : "is assigned to"
  DEVICE ||--|{ FEATURE : "exposes"
  BACKEND ||--o{ DEVICE : "owns"

  TRACK {
    string id "base64url of the path"
  }
  FUNSCRIPT {
    string filename "song.estim.nipples.funscript"
  }
  CHANNEL {
    string channelKey "estim:nipples or vibrator"
  }
  FEATURE {
    string id "unique per backend, see table"
    string kind "scalar, rotate, linear, estim"
  }
  DEVICE {
    string name "unique display name"
  }
  BACKEND {
    string type "Intiface or DG-Lab"
  }
```

- A **channel** is `{ type, sub? }` ([shared/haptics.ts](../../src/shared/haptics.ts)). `channelKey()` turns it into the string used as map key, DOM attribute and stored value.
- A **feature** is one actuator. The user assigns features to channel keys, and each backend stores these assignments per feature id in `localStorage`.
- The **kind** of the feature decides how it is driven, not the funscript type. A vibrator script can drive a stroker, and one toy's two motors can follow two different scripts.

| Backend | Feature id format | Kinds | Stored in `localStorage` |
| --- | --- | --- | --- |
| Intiface (`ButtplugClientManager`) | device name, kind, feature index joined by `#` | `scalar`, `rotate`, `linear` | `happy-feature-assignments`, `happy-device-strengths`, `happy-stroker-ranges` |
| DG-Lab (`CoyoteBackend`) | `dglab`, slot id, channel 0/1 joined by `#` | `estim` | `happy-dglab-assignments`, `happy-dglab-strengths`, `happy-dglab-pulse-rate` |

## Backend interface

Every transport implements `HapticBackend` ([backend.ts](../../src/client/components/haptic/backend.ts)). The UI and the sync loop only use this interface.

```mermaid
classDiagram
  direction LR
  class HapticBackend {
    <<interface>>
    +connectionState
    +devices
    +onStateChange(listener)
    +onDevicesChange(listener)
    +onAssignmentsChange(listener)
    +getFeatures(device)
    +setFeatureChannel(featureId, channel)
    +getFeatureChannel(featureId)
    +getDeviceStrength(name)
    +setDeviceStrength(name, value)
    +hasFeaturesFor(channel)
    +hasLinearFor(channel)
    +sendContinuous(channel, intensity)
    +sendLinear(channel, position, durationMs)
    +getBatteryLevel(device)
    +stopAll()
    +getStrokerRange(name) optional
    +setStrokerRange(name, range) optional
    +getCarrierFrequency(name) optional
    +getDeviceBadge(name) optional
    +getDeviceAlerts(name) optional
    +getFeatureDetails(featureId) optional
    +getChannelHealth(channel) optional
    +onDeviceStateChange(listener) optional
  }

  class ButtplugClientManager {
    -client: ButtplugClient
    +connect(address)
    +disconnect()
  }
  class CoyoteBackend {
    -socket: DglabV4Socket
    +connect()
    +disconnect()
    +pairingUrl
    +relayAddress
    +appCount
  }
  class HapticBackendRegistry {
    -backends: HapticBackend[]
    +add(backend)
  }
  class DglabV4Socket {
    -kit: DglabSocket
    +connect(url)
    +setTempIntensity()
    +appendPulse()
    +resetIntensity()
    +clear()
    +refreshDevices()
    +targetId
    +devices
  }

  HapticBackend <|.. ButtplugClientManager
  HapticBackend <|.. CoyoteBackend
  HapticBackend <|.. HapticBackendRegistry
  HapticBackendRegistry o-- HapticBackend : fans out to
  CoyoteBackend *-- DglabV4Socket
  ButtplugClientManager ..> ButtplugClient : buttplug npm v5

  class FunscriptSync
  class DeviceAssignment
  class DeviceStatus
  FunscriptSync --> HapticBackend : one per backend
  DeviceAssignment --> HapticBackend : one per backend
  DeviceStatus --> HapticBackendRegistry
```

`HapticBackendRegistry` makes all backends look like one: devices are concatenated, the connection state is the "best" of all (`connected` > `connecting` > `error` > `disconnected`), per-device calls go to the owning backend, and per-channel calls fan out. Today only `DeviceStatus` and `stopAll()` on `pagehide` go through it. The sync engines and the device lists talk to their own backend directly.

### Channel status badges

`DeviceStatus` asks the registry for `getChannelHealth(channel)`: `total` assigned actuators, how many are `usable`, and the `DeviceAlert`s for them. The registry sums connected backends only; a backend without the method (Intiface) counts `hasFeaturesFor()` as 1/1 with no alerts. `CoyoteBackend` reports a `danger` alert (not usable) when the slot has no hardware (`hasDevice: false`) or the channel status is no circuit / damaged / masked, and a `warning` when the channel is muted or has no `intensityMax`.

| Badge | Condition |
| --- | --- |
| Disconnected (grey) | `total === 0` |
| Error (red) | `usable === 0` |
| Warning (yellow) | any alert |
| Connected (green) | otherwise |

`describeChannel()` maps health to label and popover text. The popover is Bootstrap's, taken from the globally loaded bundle (`window.bootstrap`, typed in `src/client/types/bootstrap.d.ts`) with `trigger: 'focus'`, so it closes on the next click. Its text is plain (`html: false`); popovers of badges removed by a track change are disposed on the next refresh.

## Funscript pipeline

```mermaid
flowchart LR
  subgraph jellyfin["Jellyfin + HAPPY plugin"]
    Files[("library folder<br/>song.mp3<br/>song.vibrator.funscript<br/>song.estim.nipples.funscript")]
    Index["FunscriptIndex<br/>longest stem prefix,<br/>same folder first"]
    Listing["GET /Happy/Funscripts<br/>item id → Key, FileName"]
    Raw["GET /Happy/Items/{id}/Funscripts/{key}<br/>raw JSON"]
    AutoRoute["GET /Happy/Items/{id}/AutoFunscript<br/>generated from the audio, 202 until ready"]
    Files --> Index --> Listing
    Index --> Raw
  end

  subgraph client["Browser"]
    Parse["buildLibrary(): parseFunscriptName()<br/>TrackInfo.funscripts[]<br/>key, filename, type, sub"]
    Fetch["App.trackScripts()<br/>trackFunscripts() + fetchFunscript()<br/>one promise per script, cached per track id"]
    Ch["applyFunscriptChapters()<br/>metadata.chapters"]
    Loaded["LoadedScript[]<br/>channel + prepared script"]
    VizPrep["Visualization"]
    SyncPrep["each FunscriptSync"]
    Fetch --> Loaded
    Fetch --> Ch
    Loaded -- "browsed track" --> VizPrep
    Loaded -- "active track" --> SyncPrep
  end

  Listing -- "loadLibrary()" --> Parse --> Fetch
  Raw --> Fetch
  AutoRoute -- "polled while 202" --> Fetch
```

The `auto` channel is the exception: while `autoFunscriptEnabled` is on, `trackFunscripts()` adds `AUTO_FUNSCRIPT` to every track and `fetchFunscript()` polls the plugin until it has generated the script (see [jellyfin-plugin.md](jellyfin-plugin.md#auto-funscripts)). It is an ordinary `FunscriptType` otherwise: assignable to device features (`assignableChannels()`), but left out of the library's haptics filter and card icons, since every file has one.

The plugin only matches files to items; type and subcategory are parsed in the browser with the `funscriptSuffixes` setting from `/Happy/Config`. See [jellyfin-plugin.md](jellyfin-plugin.md#matching).

`prepareScript(actions, method)` sorts the actions and precomputes one cubic polynomial per segment, so `positionAt(prepared, ms)` is a binary search plus a polynomial evaluation. The methods are:

| Method | Continuous output (vibrate, rotate, e-stim) | Linear output (stroker) |
| --- | --- | --- |
| `none` | holds each point until the next one | jumps to the point just reached, 50 ms move |
| `linear` (default) | straight line between points | moves to the next point, duration = time until it |
| `pchip` | smooth, overshoot-free curve | same as `linear` (the device interpolates the move itself) |

The method comes from `funscriptInterpolationMethod` (plugin settings, `/Happy/Config`). The app prepares each funscript once with `prepareScript()` when it is fetched and caches the result per track as `LoadedScript { channel, prepared }`; the sync engines and the timeline view share these prepared scripts.

## The sync loop

`FunscriptSync` ([funscriptSync.ts](../../src/client/components/funscriptSync.ts)) is a timer loop that reads the **active** player's time and writes to **one** backend. `App` creates one engine for Intiface and, if DG-Lab is enabled, a second one for the Coyote, so each can have its own delay.

```mermaid
stateDiagram-v2
  [*] --> Stopped
  Stopped --> Playing: active player unpaused<br/>start(): stopAll, tick
  Playing --> Stopped: active player paused<br/>pause(): stop timer, stopAll
  Playing --> Playing: tick every 1000/rate ms
  Playing --> Playing: seeking → resetScriptState
  Playing --> Playing: devices, assignments, delay,<br/>interpolation changed → resyncNow
  Playing --> Stopped: clearScripts (active track changed)
```

What one tick does:

```mermaid
flowchart TD
  T(["tick()"]) --> Time["t = MediaClock(activeStore.currentTime) × 1000 + delayMs<br/>clamped to [0, duration]"]
  Time --> Loop{{"for each loaded script"}}
  Loop --> Has{"backend.hasFeaturesFor(channel)?"}
  Has -- no --> Next["next script"]
  Has -- yes --> Pos["pos = positionAt(prepared, t)<br/>null outside the script → 0"]
  Pos --> Cont["backend.sendContinuous(channel, pos / 100)"]
  Cont --> Lin{"backend.hasLinearFor(channel)?"}
  Lin -- no --> Next
  Lin -- yes --> Locked{"previous move still running?<br/>now < moveLockedUntil"}
  Locked -- yes --> Next
  Locked -- no --> WP["nextStrokerWaypoint(t)"]
  WP --> SamePos{"same position as last sent?"}
  SamePos -- yes --> Next
  SamePos -- no --> SendLin["backend.sendLinear(channel, pos, durationMs)<br/>moveLockedUntil = now + durationMs"]
  SendLin --> Next
  Next --> Loop
  Loop -- done --> Sched["setTimeout(tick, 1000 / rate)"]
```

Continuous output is sent **every tick**, even if the value did not change. The backends deduplicate, and resending makes the output self-correcting: if one Bluetooth write is lost, the next tick fixes it. The update rate slider (10–240 Hz, default from `HAPTIC_FREQUENCY`) sets the tick interval for all engines.

The store's `currentTime` only moves on `timeupdate` (about every 250 ms), so the loop extrapolates it with the wall clock (`MediaClock`, shared with the visualization). Without this, consecutive Coyote look-ahead batches were sampled from a stale time and joined up to ~200 ms apart in script time.

## Backend output paths

### Intiface

```mermaid
flowchart LR
  SC["sendContinuous(channel, 0..1)"] --> Res["resolve(channel)<br/>assigned, supported features"]
  Res --> Kind{"kind"}
  Kind -- scalar --> Sc["value × device strength"]
  Kind -- rotate --> Rot["positionToRotate()<br/>speed tier + direction"]
  Kind -- linear --> Skip["skipped here"]
  Sc & Rot --> Gap{"within device<br/>messageTimingGap?"}
  Gap -- yes --> Drop["drop"]
  Gap -- no --> Dedup{"same step value<br/>as last time?"}
  Dedup -- yes --> Drop
  Dedup -- no --> Run["feature.runOutput(<br/>DeviceOutputCommand.createPercent)"]

  SL["sendLinear(channel, pos, ms)"] --> Scale["rescale pos into the device's<br/>stroker min/max range"]
  Scale --> Clamp["clamp duration to the<br/>device's durationRange"]
  Clamp --> RunL["runOutput(HwPositionWithDuration)"]
```

### DG-Lab Coyote

The Coyote has no position or speed. It emits pulses whose voltage comes from the channel strength and whose charge comes from the pulse width. Strength can only change once per 100 ms frame, but each frame carries four 25 ms width steps, so HAPPY **holds the strength** at the user's level and plays the funscript through the **pulse width**, planned ahead from the script. The DG-Lab app owns the safety limits, and HAPPY never asks for more than the ceiling the app reports.

```mermaid
flowchart LR
  SC["sendContinuous(channel, pos, lookahead)"] --> Res["resolve(channel)<br/>assigned slot + channel A/B"]
  Res --> Usable{"channel status OK<br/>and script has points<br/>now or 500 ms ahead?"}
  Usable -- no --> Zero["level = 0, no frames"]
  Usable -- yes --> Map["level = round(strength × intensityMax)<br/>mapIntensity(1, …)"]
  Zero & Map --> Str{"CoyoteChannelScheduler.strength<br/>changed and ≥100 ms since last,<br/>or unchanged and ≥500 ms"}
  Str -- send --> ST["SetTempIntensity(level, 1 s)<br/>expires by itself: dead-man switch"]
  Map --> Batch{"less than 500 ms queued?"}
  Batch -- yes --> AP["AppendPulseData, d = 1 s<br/>10 frames of 4 × 25 ms steps,<br/>width = lookahead(t) × 100,<br/>im: true only to prime, then appended"]
```

The sync loop passes `lookahead(offsetMs)`, the interpolated position that far ahead; Intiface ignores it. Frames are a continuous stream: the first batch primes the queue with `im: true`, then a 1 s batch (`BATCH_FRAMES`) is appended whenever less than 500 ms is queued (`BUFFER_MS`), sampled from where the previous frame ended. Each batch is one app task; long batches keep task hand-overs rare. The app loops a task's frames for `d` ms (`d: 0` loops forever), so `d` is exactly the batch's play time. Replacing the queue on every batch would restart playback at a jitter-dependent point and stutter. If the queue runs dry (for example a throttled tab), the next batch primes it again. Strength is refreshed only every 500 ms, because each refresh replaces the running `SetTempIntensity` task. Switching strength between 0 and active is never throttled, so `SetTempIntensity` always goes out before the first pulse frames. Every `device.op` reply (`completed`, `replaced`, `cleared`, …) is logged at debug level under `dglab:socket`.

#### Pulse frames

The V4 protocol carries Coyote 3.0 pulse frames unchanged (`ver: 3`), so the [Coyote V3 Bluetooth protocol](https://github.com/dungeonlab-open/dglab-bluetooth-protocol/blob/main/coyote/v3/README.md) and its [waveform explanation](https://github.com/dungeonlab-open/dglab-bluetooth-protocol/blob/main/coyote/README.md) define the format. A frame is 16 hex characters covering 100 ms: four 25 ms steps, each with a period byte and a pulse width byte. See also the [V4 Protocol Reference](https://github.com/dungeonlab-open/dglab-kit#v4-%E5%8D%8F%E8%AE%AE%E5%8F%82%E8%80%83)

| Byte | Range | Meaning | HAPPY setting |
| --- | --- | --- | --- |
| Period ("waveform frequency") | 10–240 | Pulse period in ms. 10–100 is literal; 101–1000 ms is compressed into 101–240. Out of range drops all four steps. | Pulse Frequency, 10–100 Hz (default 50), sent as `round(1000 / Hz)` |
| Waveform intensity | 0–100 | Relative pulse width. The pulse voltage comes from the channel strength. | Script position × 100; no setting, since a lower maximum width only scales the output like the strength slider |

`positionStep()` turns a position into one step; the period stays constant. `encodeFrame()` / `decodeFrame()` convert between frames and per-step `{ periodMs, width }`.

The timing decisions and frame building live in `CoyoteChannelScheduler` and `lookaheadFrames()` in `channelScheduler.ts`, together with `mapIntensity()`. It has no socket dependency: `CoyoteBackend` keeps one scheduler per channel and sends the commands it returns, and both sandboxes reuse it.

#### DG-Lab sandbox page

`?view=dglab-sandbox` (button under the DG-Lab device cards, `dglabSandboxEnabled`, only with `dglabEnabled`) plays a looping pattern from `patterns.ts` on one Coyote channel, so users can test strength and pulse settings without funscript media. `DglabSandbox` (`sandboxView.ts`) samples the pattern with `patternSampler()` (interpolation from `shared/interpolation.ts`) and calls `CoyoteBackend.sendToFeature()` at 30 Hz, the same path the sync loop takes. The canvas draws the position and the pulses each 25 ms step would play. Starting pauses media playback; leaving the route (`Router` `before` hook) or stopping calls `stopAll()`.

#### E-stim sandbox

`sandbox/` is a standalone debugging page that plots how a funscript becomes Coyote output: interpolated position, the commands sent, the decoded frame steps and the modelled output against an ideal curve. It imports `interpolation.ts`, `waveform.ts` and `channelScheduler.ts` directly; nothing from it ships with the app.

- Run `npm run sandbox` (esbuild serve with live reload on port 8100, `PORT` overrides), or the **E-stim Sandbox** launch config, which also opens a Chrome debug session.
- Bootstrap and Plotly come from a CDN.
- `strategies.ts` wraps the production scheduler. To compare an alternative, append an `EstimStrategy` to `STRATEGIES`.
- `appModel.ts` is an **assumption** about the DG-Lab app, not its code: it plays one queued frame and forwards the current strength every 100 ms, after a fixed latency. `SetTempIntensity` expires after its duration, and `im: true` replaces the queue from the next tick; other batches are appended.

`stopAll()` sends `device.op.clear` and resets both channel intensities to 0. The backend then holds all output until the app has replied to every reset, for at least 200 ms and at most 1 s. A `SetTempIntensity` sent right after the reset can land in the same 100 ms app tick and lose to it. Identical refreshes do not restore the strength afterwards, so the channel would stay at 0. See [Pair a DG-Lab Coyote](use-cases/coyote-pairing.md) for the connection side.

#### DG-Lab client

The wire protocol, device cache and patch merging come from [dglab-kit](https://github.com/dungeonlab-open/dglab-kit) (`DglabSocket`). Protocol types (`V4Channel`, `V4ActionType`, `V4DeviceInfo`, …) are imported from the kit directly; `Device` is `V4DeviceInfo` plus the app's untyped slot `id`. `DglabV4Socket` wraps it and adds what the kit leaves to the caller:

- Reconnects with backoff (1 s doubling to 15 s), except after the relay closes with `replaced` (another tab took over).
- Requests devices when an app attaches and every 30 s, since battery level only arrives with a full snapshot.
- Sends each operation only to the app that owns the slot.
- Sets `p: 1` and `ver: 3` explicitly, plus `im: true` on strength and on the first pulse batch; the kit leaves them out by default.
- Fire-and-forget: every operation's promise is caught. Timeouts and disconnects are ignored, and other errors are logged once per kind.
- Tracing via `localStorage['happy-log'] = 'dglab=debug'` or the plugin's `debugLogging` setting, including `custom.action` events. Client code logs through `createLogger(namespace)` in `src/client/utils/logger.ts`; levels are set per namespace with `setLogLevel()` or the `happy-log` override.

## Safety behaviour

| Situation | What stops the output |
| --- | --- |
| Pause | `FunscriptSync.pause()` → `backend.stopAll()` |
| Track changes | `clearScripts()` → `stop()` → `stopAll()` |
| Devices or assignments change | `resyncNow()` → `stopAll()` and immediately resend the current values |
| Tab closed or navigated away | `pagehide` → `HapticBackendRegistry.stopAll()` |
| Tab crashes or network drops (Coyote) | every strength command expires after 1 s |
| Script has no point at the current time | `positionAt()` returns null → 0 is sent |

## Possible e-stim improvements

Ideas for Coyote playback, taken from the [Restim stim theory wiki](https://github.com/diglet48/restim/wiki). None is implemented yet. Each one should be tried on real hardware before it becomes a default.

| Idea | Theory | Sketch | Caveat |
| --- | --- | --- | --- |
| Perceptual intensity curve | Perceived intensity grows as $M = \alpha I^{\beta}$ with $\beta \approx 1.5$–2.5 ([nerve activation](https://github.com/diglet48/restim/wiki/nerve-activation)). A linear mapping makes the lower half of a script feel almost empty. | In `mapIntensity()`: $out = floor + (1 - floor) \cdot pos^{\gamma}$ for $pos > 0$, with $\gamma \approx 0.5$ and a floor of about 15–25 %. Both per device. | The floor must stay below the ceiling the app reports. Position 0 must still send 0. |
| Onset ramp | A sudden jump in strength causes an onset spike that can hurt ([volume ramp](https://github.com/diglet48/restim/wiki/volume-ramp)). | Limit how fast strength can rise per update, and ramp up over a few seconds after play or seek. Decreases stay immediate. | The DG-Lab app has its own soft-start. Both together must not make fast scripts feel mushy. |
| Random pulse spacing | Randomising the gap between pulses (5–10 ms) slows numbing and softens sudden changes ([pulse rate](https://github.com/diglet48/restim/wiki/pulse-rate)). | Vary the period byte by about ±20 % per 25 ms step in `positionStep()`. Opt-in. | DG-Lab says periods longer than 25 ms, or periods that change between steps, are processed in an undocumented way. Only predictable at 40 Hz and above. |
| A/B position mode | Moving the sensation between electrodes; the Coyote can do the two simplest three-phase patterns ([three-phase effects](https://github.com/diglet48/restim/wiki/threephase-effects)). | Drive channel A with $f(pos)$ and channel B with $f(1 - pos)$ from one `estim` script. | Needs a new assignment option. It only makes sense when both channels share an electrode area. |
| Narrow pulses by default | Narrow pulses at higher voltage reach the same nerve activation with less charge and less heating ([nerve activation](https://github.com/diglet48/restim/wiki/nerve-activation), [safety](https://github.com/diglet48/restim/wiki/estim-safety)). | Consider a configurable maximum width again, tested on hardware (an earlier Pulse Width slider was removed because it behaved like strength). | A narrower pulse needs a higher strength, which the app caps. Users would have to raise their comfort limit. |
| Safety docs | One isolated channel per nipple. Keep electrodes below the waist otherwise ([safety](https://github.com/diglet48/restim/wiki/estim-safety)). | Add a note to the user docs for `estim:nipples`. | — |

## Code map

| Topic | Files |
| --- | --- |
| Channel model | [shared/haptics.ts](../../src/shared/haptics.ts), [shared/types.ts](../../src/shared/types.ts), [shared/funscriptNames.ts](../../src/shared/funscriptNames.ts) |
| Funscript source | [jellyfin-plugin/](../../jellyfin-plugin/Jellyfin.Plugin.Happy/Funscripts/FunscriptMatcher.cs), [client/api.ts](../../src/client/api.ts) (`fetchFunscript`) |
| Interpolation | [shared/interpolation.ts](../../src/shared/interpolation.ts) |
| Sync loop | [components/funscriptSync.ts](../../src/client/components/funscriptSync.ts) |
| Interface and registry | [haptic/backend.ts](../../src/client/components/haptic/backend.ts), [haptic/backendRegistry.ts](../../src/client/components/haptic/backendRegistry.ts) |
| Intiface | [haptic/buttplugClient.ts](../../src/client/components/haptic/buttplugClient.ts) |
| DG-Lab | [dglab/index.ts](../../src/client/components/haptic/dglab/index.ts) (debug tracing), [dglab/coyoteBackend.ts](../../src/client/components/haptic/dglab/coyoteBackend.ts), [dglab/channelScheduler.ts](../../src/client/components/haptic/dglab/channelScheduler.ts), [dglab/patterns.ts](../../src/client/components/haptic/dglab/patterns.ts), [dglab/sandboxView.ts](../../src/client/components/haptic/dglab/sandboxView.ts), [dglab/waveform.ts](../../src/client/components/haptic/dglab/waveform.ts), [dglab/v4/pairing.ts](../../src/client/components/haptic/dglab/v4/pairing.ts), [dglab/v4/socket.ts](../../src/client/components/haptic/dglab/v4/socket.ts) |
| E-stim sandbox | [sandbox/src/main.ts](../../sandbox/src/main.ts), [sandbox/src/strategies.ts](../../sandbox/src/strategies.ts), [sandbox/src/appModel.ts](../../sandbox/src/appModel.ts), [sandbox/src/simulate.ts](../../sandbox/src/simulate.ts), [sandbox/src/plot.ts](../../sandbox/src/plot.ts) |
| Device UI | [haptic/deviceAssignment.ts](../../src/client/components/haptic/deviceAssignment.ts), [haptic/deviceStatus.ts](../../src/client/components/haptic/deviceStatus.ts), [haptic/templates.ts](../../src/client/components/haptic/templates.ts) |
| Timelines | [haptic/visualization/index.ts](../../src/client/components/haptic/visualization/index.ts), [haptic/visualization/geometry.ts](../../src/client/components/haptic/visualization/geometry.ts) |
| Funscript intensity (timeline colours, seek-bar graph) | [shared/heat.ts](../../src/shared/heat.ts), [player/funscriptGraph.ts](../../src/client/components/player/funscriptGraph.ts) |
