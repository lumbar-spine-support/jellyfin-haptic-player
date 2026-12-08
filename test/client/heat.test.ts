import test from 'node:test';
import assert from 'node:assert/strict';
import {
    HEAT_LEVELS,
    HEAT_MAX_SPEED,
    heatColor,
    heatLevel,
    heatLevelColor,
    heatRuns,
    mergeProfiles,
    speedProfile,
} from '../../src/shared/heat';
import { prepareScript, segmentSpeed } from '../../src/shared/interpolation';

const TAG = '[shared:heat]';
const near = (actual: number, expected: number, epsilon = 1e-3): void => {
    assert.ok(Math.abs(actual - expected) < epsilon, `${actual} ≈ ${expected}`);
};

test(`${TAG} heat levels span blue to red`, () => {
    assert.equal(heatLevel(0), 0);
    assert.equal(heatLevel(HEAT_MAX_SPEED), HEAT_LEVELS - 1);
    assert.equal(heatLevel(HEAT_MAX_SPEED * 2), HEAT_LEVELS - 1);
    assert.equal(heatLevelColor(0), 'hsl(240, 90%, 55%)');
    assert.equal(heatColor(HEAT_MAX_SPEED / 2), heatLevelColor(heatLevel(HEAT_MAX_SPEED / 2)));
});

test(`${TAG} a linear script has one speed per segment and none outside its actions`, () => {
    const script = prepareScript([{ at: 0, pos: 0 }, { at: 1000, pos: 100 }], 'linear');
    const profile = speedProfile(script, 2000, 4);
    near(profile[0]!, 100);
    near(profile[1]!, 100);
    assert.ok(Number.isNaN(profile[2]!));
    assert.ok(Number.isNaN(profile[3]!));
});

test(`${TAG} a slice keeps the fastest of the segments it covers`, () => {
    const script = prepareScript([{ at: 0, pos: 0 }, { at: 400, pos: 20 }, { at: 500, pos: 100 }], 'linear');
    const [slice] = speedProfile(script, 500, 1);
    near(slice!, 800);
});

test(`${TAG} a PCHIP slice finds the peak speed between its edges`, () => {
    const actions = [{ at: 0, pos: 0 }, { at: 300, pos: 100 }, { at: 400, pos: 0 }, { at: 1000, pos: 100 }];
    const script = prepareScript(actions, 'pchip');
    const profile = speedProfile(script, 1000, 5);
    for (let slice = 0; slice < 5; slice++) {
        let sampled = 0;
        for (let ms = slice * 200; ms <= (slice + 1) * 200; ms += 1) {
            const k = actions.findLastIndex((a, i) => i < actions.length - 1 && a.at <= ms);
            sampled = Math.max(sampled, segmentSpeed(script, Math.min(k, actions.length - 2), ms));
        }
        assert.ok(profile[slice]! >= sampled - 1e-3, `slice ${slice}: ${profile[slice]} >= ${sampled}`);
        near(profile[slice]!, sampled, 2);
    }
});

test(`${TAG} merging keeps the hottest script per slice`, () => {
    const a = Float32Array.from([1, Number.NaN, 5, Number.NaN]);
    const b = Float32Array.from([3, 2, Number.NaN, Number.NaN]);
    const merged = mergeProfiles([a, b]);
    assert.deepEqual([...merged.slice(0, 3)], [3, 2, 5]);
    assert.ok(Number.isNaN(merged[3]!));
    assert.equal(mergeProfiles([]).length, 0);
});

test(`${TAG} runs join equal levels and skip unscripted slices`, () => {
    const fast = HEAT_MAX_SPEED;
    const profile = Float32Array.from([0, 1, fast, fast, Number.NaN, 0]);
    assert.deepEqual(heatRuns(profile, 6), [
        { startTime: 0, endTime: 2, level: 0 },
        { startTime: 2, endTime: 4, level: HEAT_LEVELS - 1 },
        { startTime: 5, endTime: 6, level: 0 },
    ]);
});
