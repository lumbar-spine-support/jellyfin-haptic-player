import { setFunscriptGraph, type FunscriptGraphCue } from '@/components/videojs/features/funscript-graph';
import { intensityProfile, mergeProfiles } from '../../../shared/heat';
import { channelKey } from '../../../shared/haptics';
import type { PreparedScript } from '../../../shared/interpolation';
import type { LoadedScript } from '../funscriptSync';
import type { HapticBackend } from '../haptic/backend';
import type { PlaybackSession } from './session';

/** Points of the graph: smooth at any slider width, and merging them on a toy change takes microseconds. */
const PROFILE_SLICES = 300;

type GraphHaptics = Pick<HapticBackend, 'hasFeaturesFor' | 'onStateChange' | 'onDevicesChange' | 'onAssignmentsChange'>;

/**
 * Draws the funscript graph above each player's time slider from the scripts that drive a connected
 * toy: per slice, the highest intensity of those scripts (`shared/heat.ts`). Without such a script
 * there is no graph.
 *
 * Each script's profile is computed once per media duration and kept; a change of toys or
 * assignments only merges the kept profiles again, so no combination needs computing ahead.
 */
export class FunscriptGraph {
    private enabled = true;
    private readonly scripts = new Map<string, LoadedScript[]>();
    private readonly profiles = new WeakMap<PreparedScript, { durationMs: number; profile: Float32Array }>();
    /** What each slot's graph was last built from, so unrelated store updates cost a string compare. */
    private readonly shown: string[] = [];

    constructor(private readonly session: PlaybackSession, private readonly haptics: GraphHaptics) {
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
            setFunscriptGraph(store, key ? this.cues(scripts, duration) : null);
        }
    }

    private cues(scripts: readonly LoadedScript[], duration: number): FunscriptGraphCue[] {
        const merged = mergeProfiles(scripts.map((script) => this.profile(script, duration * 1000)));
        const sliceSec = duration / merged.length;
        return Array.from(merged, (intensity, i) => ({
            startTime: i * sliceSec,
            endTime: (i + 1) * sliceSec,
            // Unscripted stretches sit at zero, so the line runs on along the track.
            value: { intensity: Number.isNaN(intensity) ? 0 : intensity },
        }));
    }

    private profile({ prepared, channel }: LoadedScript, durationMs: number): Float32Array {
        const cached = this.profiles.get(prepared);
        if (cached?.durationMs === durationMs) return cached.profile;
        const profile = intensityProfile(prepared, channel, durationMs, PROFILE_SLICES);
        this.profiles.set(prepared, { durationMs, profile });
        return profile;
    }
}
