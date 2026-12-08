import { segmentSpeed, type PreparedScript } from './interpolation';

/**
 * Heat colours of a funscript: its movement speed (|d pos / dt|), mapped from blue (slow) to red (fast).
 * The funscript timeline and the time slider's heat markers share these, so both read alike.
 */

/** Speed (position units per second) at which the heat scale saturates. */
export const HEAT_MAX_SPEED = 500;
/** Number of distinct heat colours; neighbouring speeds share one, so drawing can batch them. */
export const HEAT_LEVELS = 32;

/** Heat level (0 … HEAT_LEVELS - 1) of a speed. */
export function heatLevel(speed: number): number {
    const t = Math.min(1, Math.max(0, speed / HEAT_MAX_SPEED));
    return Math.round(t * (HEAT_LEVELS - 1));
}

/** Colour of a heat level. */
export function heatLevelColor(level: number): string {
    return `hsl(${Math.round(240 * (1 - level / (HEAT_LEVELS - 1)))}, 90%, 55%)`;
}

/** Heat colour for a speed, quantised so neighbouring segments can share one stroke. */
export function heatColor(speed: number): string {
    return heatLevelColor(heatLevel(speed));
}

/**
 * Highest speed of a script in each of `buckets` equal slices of [0, durationMs]; NaN where the
 * script has no actions. Linear and step segments have one speed; a PCHIP segment's speed peaks at
 * a slice edge or at the vertex of its quadratic derivative, so the maximum is exact without sampling.
 */
export function speedProfile(script: PreparedScript, durationMs: number, buckets: number): Float32Array {
    const profile = new Float32Array(buckets).fill(Number.NaN);
    const { actions, method } = script;
    if (actions.length < 2 || !(durationMs > 0) || buckets <= 0) return profile;
    const bucketMs = durationMs / buckets;

    for (let k = 0; k < actions.length - 1; k++) {
        const a = actions[k]!.at;
        const b = actions[k + 1]!.at;
        if (b <= a) continue;
        const from = Math.max(0, a);
        const to = Math.min(durationMs, b);
        if (from >= to) continue;
        const vertex = vertexMs(script, k);
        const first = Math.floor(from / bucketMs);
        const last = Math.min(buckets - 1, Math.ceil(to / bucketMs) - 1);
        for (let i = first; i <= last; i++) {
            const start = Math.max(from, i * bucketMs);
            const end = Math.min(to, (i + 1) * bucketMs);
            let speed = segmentSpeed(script, k, start);
            if (method === 'pchip') {
                speed = Math.max(speed, segmentSpeed(script, k, end));
                if (vertex > start && vertex < end) speed = Math.max(speed, segmentSpeed(script, k, vertex));
            }
            const current = profile[i]!;
            if (!(current >= speed)) profile[i] = speed;
        }
    }
    return profile;
}

/** Media time (ms) where segment `k`'s quadratic derivative turns, or NaN when it has none. */
function vertexMs(script: PreparedScript, k: number): number {
    const c2 = script.coeffs[k * 4 + 2]!;
    const c3 = script.coeffs[k * 4 + 3]!;
    if (c3 === 0) return Number.NaN;
    return script.actions[k]!.at - c2 / (3 * c3);
}

/** Element-wise maximum of equally long profiles; a slice is NaN only where every profile is. */
export function mergeProfiles(profiles: readonly Float32Array[]): Float32Array {
    const merged = new Float32Array(profiles[0]?.length ?? 0).fill(Number.NaN);
    for (const profile of profiles) {
        for (let i = 0; i < merged.length; i++) {
            const speed = profile[i]!;
            // NaN compares false, so an empty slice takes any speed and an empty profile changes nothing.
            if (!Number.isNaN(speed) && !(merged[i]! >= speed)) merged[i] = speed;
        }
    }
    return merged;
}

/** A span of media time (seconds) with one heat level. */
export interface HeatRun {
    startTime: number;
    endTime: number;
    level: number;
}

/** Joins neighbouring slices of equal heat level into runs; unscripted slices are left out. */
export function heatRuns(profile: Float32Array, durationSec: number): HeatRun[] {
    const runs: HeatRun[] = [];
    const sliceSec = durationSec / profile.length;
    let current: HeatRun | null = null;
    for (let i = 0; i < profile.length; i++) {
        const speed = profile[i]!;
        if (Number.isNaN(speed)) {
            current = null;
            continue;
        }
        const level = heatLevel(speed);
        const endTime = (i + 1) * sliceSec;
        if (current && current.level === level) {
            current.endTime = endTime;
        } else {
            current = { startTime: i * sliceSec, endTime, level };
            runs.push(current);
        }
    }
    return runs;
}
