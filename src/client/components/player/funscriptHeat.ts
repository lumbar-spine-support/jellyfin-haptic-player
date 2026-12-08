import { setFunscriptHeat, type FunscriptHeatCue } from '@/components/videojs/features/funscript-heat';
import { heatLevelColor, heatRuns, mergeProfiles, speedProfile } from '../../../shared/heat';
import { channelKey } from '../../../shared/haptics';
import type { PreparedScript } from '../../../shared/interpolation';
import type { LoadedScript } from '../funscriptSync';
import type { HapticBackend } from '../haptic/backend';
import type { PlaybackSession } from './session';

/**
 * Slices per profile. Finer than the heat colours can show on any slider, and coarse enough that
 * merging profiles on every connect or assignment change takes microseconds.
 */
const PROFILE_SLICES = 600;

type HeatHaptics = Pick<HapticBackend, 'hasFeaturesFor' | 'onStateChange' | 'onDevicesChange' | 'onAssignmentsChange'>;

/**
 * Colours each player's time slider by the funscripts that drive a connected toy: per slice, the
 * hottest of those scripts. Without such a script the slider keeps its plain look.
 *
 * Each script's speed profile is computed once per media duration and kept; a change of toys or
 * assignments only merges the kept profiles again, so no combination needs computing ahead.
 */
export class FunscriptHeat {
    private enabled = true;
    private readonly scripts = new Map<string, LoadedScript[]>();
    private readonly profiles = new WeakMap<PreparedScript, { durationMs: number; profile: Float32Array }>();
    /** What each slot's track was last built from, so unrelated store updates cost a string compare. */
    private readonly shown: string[] = [];

    constructor(private readonly session: PlaybackSession, private readonly haptics: HeatHaptics) {
        const refresh = (): void => this.refresh();
        session.onChange(refresh);
        haptics.onStateChange(refresh);
        haptics.onDevicesChange(refresh);
        haptics.onAssignmentsChange(refresh);
    }

    setEnabled(enabled: boolean): void {
        this.enabled = enabled;
        this.refresh();
    }

    /** A script of `trackId` finished loading. */
    addScript(trackId: string, script: LoadedScript): void {
        const list = this.scripts.get(trackId) ?? [];
        if (list.some((known) => known.prepared === script.prepared)) return;
        this.scripts.set(trackId, [...list, script]);
        this.refresh();
    }

    private refresh(): void {
        for (const [slot, store] of this.session.stores.entries()) {
            const trackId = this.session.trackIdAt(slot);
            const duration = store.state.duration;
            const scripts = this.enabled && trackId && duration > 0
                ? (this.scripts.get(trackId) ?? []).filter((script) => this.haptics.hasFeaturesFor(script.channel))
                : [];
            const key = scripts.length === 0
                ? ''
                : `${trackId}|${duration}|${scripts.map((script) => channelKey(script.channel)).join(',')}`;
            if (key === (this.shown[slot] ?? '')) continue;
            this.shown[slot] = key;
            setFunscriptHeat(store, key ? this.cues(scripts, duration) : null);
        }
    }

    private cues(scripts: readonly LoadedScript[], duration: number): FunscriptHeatCue[] {
        const durationMs = duration * 1000;
        const merged = mergeProfiles(scripts.map(({ prepared }) => this.profile(prepared, durationMs)));
        return heatRuns(merged, duration).map(({ startTime, endTime, level }) => ({
            startTime,
            endTime,
            value: { color: heatLevelColor(level) },
        }));
    }

    private profile(script: PreparedScript, durationMs: number): Float32Array {
        const cached = this.profiles.get(script);
        if (cached?.durationMs === durationMs) return cached.profile;
        const profile = speedProfile(script, durationMs, PROFILE_SLICES);
        this.profiles.set(script, { durationMs, profile });
        return profile;
    }
}
