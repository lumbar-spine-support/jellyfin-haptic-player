import type { HapticChannel } from './haptics';
import { segmentPosition, segmentSpeed, type PreparedScript } from './interpolation';

/**
 * Intensity of a funscript (0–1), which colours its timeline and draws the graph above the seek bar.
 *
 * By script type: strokers and machines move along their range, so what they feel like is their
 * speed, relative to the fast end of that script; everything else (vibrators, e-stim, …) is felt
 * as its position.
 */

/** Script types whose intensity is their speed rather than their position. */
const VELOCITY_TYPES: ReadonlySet<HapticChannel['type']> = new Set(['stroker', 'machine']);

/** Share of a script's segments slower than its reference speed; ignores the odd glitchy jump. */
const REFERENCE_PERCENTILE = 0.98;

/** Number of distinct intensity colours; neighbouring intensities share one, so drawing can batch them. */
export const HEAT_LEVELS = 32;

export function usesVelocity(channel: HapticChannel): boolean {
    return VELOCITY_TYPES.has(channel.type);
}

/** Colour of an intensity, from blue (0) to red (1), quantised to HEAT_LEVELS steps. */
export function intensityColor(intensity: number): string {
    const t = Math.min(1, Math.max(0, intensity));
    const level = Math.round(t * (HEAT_LEVELS - 1)) / (HEAT_LEVELS - 1);
    return `hsl(${Math.round(240 * (1 - level))}, 90%, 55%)`;
}

const referenceSpeeds = new WeakMap<PreparedScript, number>();

/** The speed (position units per second) a script counts as full intensity: the 98th percentile of its segment peaks. */
export function referenceSpeed(script: PreparedScript): number {
    const cached = referenceSpeeds.get(script);
    if (cached !== undefined) return cached;
    const peaks: number[] = [];
    for (let k = 0; k < script.actions.length - 1; k++) {
        const a = script.actions[k]!.at;
        const b = script.actions[k + 1]!.at;
        if (b > a) peaks.push(segmentPeakSpeed(script, k, a, b));
    }
    peaks.sort((x, y) => x - y);
    const reference = peaks.length > 0 ? peaks[Math.min(peaks.length - 1, Math.floor(REFERENCE_PERCENTILE * peaks.length))]! : 0;
    referenceSpeeds.set(script, reference);
    return reference;
}

/** Intensity of a script at a point with this position (0–100) and speed. */
export function pointIntensity(script: PreparedScript, channel: HapticChannel, pos: number, speed: number): number {
    if (!usesVelocity(channel)) return pos / 100;
    const reference = referenceSpeed(script);
    return reference > 0 ? Math.min(1, speed / reference) : 0;
}

/**
 * Highest intensity of a script in each of `slices` equal slices of [0, durationMs]; NaN where the
 * script has no actions.
 */
export function intensityProfile(
    script: PreparedScript,
    channel: HapticChannel,
    durationMs: number,
    slices: number,
): Float32Array {
    const velocity = usesVelocity(channel);
    const reference = velocity ? referenceSpeed(script) : 0;
    return sliceMaxima(script, durationMs, slices, (k, start, end) => {
        if (!velocity) {
            // Segments are monotone (PCHIP does not overshoot), so a slice peaks at one of its edges.
            return Math.max(segmentPosition(script, k, start), segmentPosition(script, k, end)) / 100;
        }
        return reference > 0 ? Math.min(1, segmentPeakSpeed(script, k, start, end) / reference) : 0;
    });
}

/** Per slice, the maximum of `value(k, start, end)` over the parts of segments `k` that fall in it. */
function sliceMaxima(
    script: PreparedScript,
    durationMs: number,
    slices: number,
    value: (k: number, start: number, end: number) => number,
): Float32Array {
    const profile = new Float32Array(Math.max(0, slices)).fill(Number.NaN);
    const { actions } = script;
    if (actions.length < 2 || !(durationMs > 0) || slices <= 0) return profile;
    const sliceMs = durationMs / slices;

    for (let k = 0; k < actions.length - 1; k++) {
        const a = actions[k]!.at;
        const b = actions[k + 1]!.at;
        if (b <= a) continue;
        const from = Math.max(0, a);
        const to = Math.min(durationMs, b);
        if (from >= to) continue;
        const first = Math.floor(from / sliceMs);
        const last = Math.min(slices - 1, Math.ceil(to / sliceMs) - 1);
        for (let i = first; i <= last; i++) {
            const v = value(k, Math.max(from, i * sliceMs), Math.min(to, (i + 1) * sliceMs));
            if (!(profile[i]! >= v)) profile[i] = v;
        }
    }
    return profile;
}

/**
 * Highest speed of segment `k` within [start, end]. Linear and step segments have one speed; a
 * PCHIP segment's speed peaks at an edge or at the vertex of its quadratic derivative.
 */
function segmentPeakSpeed(script: PreparedScript, k: number, start: number, end: number): number {
    let speed = segmentSpeed(script, k, start);
    if (script.method !== 'pchip') return speed;
    speed = Math.max(speed, segmentSpeed(script, k, end));
    const c2 = script.coeffs[k * 4 + 2]!;
    const c3 = script.coeffs[k * 4 + 3]!;
    if (c3 !== 0) {
        const vertex = script.actions[k]!.at - c2 / (3 * c3);
        if (vertex > start && vertex < end) speed = Math.max(speed, segmentSpeed(script, k, vertex));
    }
    return speed;
}

/** Element-wise maximum of equally long profiles; a slice is NaN only where every profile is. */
export function mergeProfiles(profiles: readonly Float32Array[]): Float32Array {
    const merged = new Float32Array(profiles[0]?.length ?? 0).fill(Number.NaN);
    for (const profile of profiles) {
        for (let i = 0; i < merged.length; i++) {
            const value = profile[i]!;
            // NaN compares false, so an empty slice takes any value and an empty profile changes nothing.
            if (!Number.isNaN(value) && !(merged[i]! >= value)) merged[i] = value;
        }
    }
    return merged;
}
