import test from 'node:test';
import assert from 'node:assert/strict';
import {
    intensityColor,
    intensityProfile,
    mergeProfiles,
    pointIntensity,
    referenceSpeed,
    usesVelocity,
} from '../../src/shared/heat';
import type { HapticChannel } from '../../src/shared/haptics';
import { prepareScript, segmentSpeed } from '../../src/shared/interpolation';

const TAG = '[shared:heat]';
const near = (actual: number, expected: number, epsilon = 1e-3): void => {
    assert.ok(Math.abs(actual - expected) < epsilon, `${actual} ≈ ${expected}`);
};
const stroker: HapticChannel = { type: 'stroker' };
const vibrator: HapticChannel = { type: 'vibrator' };

test(`${TAG} strokers and machines use speed, everything else position`, () => {
    assert.equal(usesVelocity(stroker), true);
    assert.equal(usesVelocity({ type: 'machine' }), true);
    assert.equal(usesVelocity(vibrator), false);
    assert.equal(usesVelocity({ type: 'estim' }), false);
    assert.equal(usesVelocity({ type: 'unknown' }), false);
});

test(`${TAG} intensity colours run from blue to red and clamp`, () => {
    assert.equal(intensityColor(0), 'hsl(240, 90%, 55%)');
    assert.equal(intensityColor(1), 'hsl(0, 90%, 55%)');
    assert.equal(intensityColor(3), intensityColor(1));
    assert.equal(intensityColor(-1), intensityColor(0));
});

test(`${TAG} the reference speed ignores the fastest 2% of segments`, () => {
    // 99 segments at 100 units/s, then one jump at 10 000 units/s.
    const actions = Array.from({ length: 100 }, (_, i) => ({ at: i * 1000, pos: (i % 2) * 100 }));
    actions.push({ at: 99_010, pos: 0 });
    const script = prepareScript(actions, 'linear');
    near(referenceSpeed(script), 100);
});

test(`${TAG} point intensity is relative speed for strokers and position otherwise`, () => {
    const script = prepareScript([{ at: 0, pos: 0 }, { at: 1000, pos: 100 }, { at: 3000, pos: 0 }], 'linear');
    near(referenceSpeed(script), 100);
    near(pointIntensity(script, stroker, 30, 50), 0.5);
    near(pointIntensity(script, stroker, 30, 400), 1);
    near(pointIntensity(script, vibrator, 30, 400), 0.3);
});

test(`${TAG} a position profile keeps each slice's highest position`, () => {
    const script = prepareScript([{ at: 0, pos: 0 }, { at: 1000, pos: 100 }, { at: 2000, pos: 20 }], 'linear');
    const profile = intensityProfile(script, vibrator, 4000, 4);
    near(profile[0]!, 1);
    near(profile[1]!, 1);
    assert.ok(Number.isNaN(profile[2]!));
    assert.ok(Number.isNaN(profile[3]!));
});

test(`${TAG} a velocity profile finds the PCHIP peak between slice edges`, () => {
    const actions = [{ at: 0, pos: 0 }, { at: 300, pos: 100 }, { at: 400, pos: 0 }, { at: 1000, pos: 100 }];
    const script = prepareScript(actions, 'pchip');
    const reference = referenceSpeed(script);
    const profile = intensityProfile(script, stroker, 1000, 5);
    for (let slice = 0; slice < 5; slice++) {
        let sampled = 0;
        for (let ms = slice * 200; ms <= (slice + 1) * 200; ms += 1) {
            let k = 0;
            while (k < actions.length - 2 && actions[k + 1]!.at <= ms) k++;
            sampled = Math.max(sampled, Math.min(1, segmentSpeed(script, k, ms) / reference));
        }
        assert.ok(profile[slice]! >= sampled - 1e-3, `slice ${slice}: ${profile[slice]} >= ${sampled}`);
        near(profile[slice]!, sampled, 0.01);
    }
});

test(`${TAG} merging keeps the highest intensity per slice`, () => {
    const a = Float32Array.from([0.1, Number.NaN, 0.5, Number.NaN]);
    const b = Float32Array.from([0.3, 0.2, Number.NaN, Number.NaN]);
    const merged = mergeProfiles([a, b]);
    near(merged[0]!, 0.3);
    near(merged[1]!, 0.2);
    near(merged[2]!, 0.5);
    assert.ok(Number.isNaN(merged[3]!));
    assert.equal(mergeProfiles([]).length, 0);
});
