import test from 'node:test';
import assert from 'node:assert/strict';
import {
    RESUME_KEY,
    clearResumePoint,
    readResumePoint,
    rememberPlayback,
    resumePosition,
    writeResumePoint,
} from '../../src/client/components/player/resume';

const TAG = '[client:resume]';

function memoryStorage() {
    const map = new Map<string, string>();
    let writes = 0;
    return {
        getItem: (key: string) => map.get(key) ?? null,
        setItem: (key: string, value: string) => { writes++; map.set(key, value); },
        removeItem: (key: string) => { map.delete(key); },
        get writes() { return writes; },
        raw: map,
    };
}

function fakeSession() {
    const listeners: Array<() => void> = [];
    const session = {
        activeTrackId: null as string | null,
        activeStore: { state: { paused: true, currentTime: 0, duration: 600 } },
        onChange(listener: () => void) { listeners.push(listener); },
        /** Applies a state change and notifies, like the store subscription does. */
        set(change: Partial<{ trackId: string | null; paused: boolean; currentTime: number; duration: number }>) {
            if (change.trackId !== undefined) session.activeTrackId = change.trackId;
            const { trackId: _ignored, ...state } = change;
            Object.assign(session.activeStore.state, state);
            for (const listener of listeners) listener();
        },
    };
    return session;
}

test(`${TAG} a written point reads back; clearing removes it`, () => {
    const storage = memoryStorage();
    assert.equal(readResumePoint(storage), null);
    writeResumePoint(storage, { trackId: 't1', position: 42.5 });
    assert.deepEqual(readResumePoint(storage), { trackId: 't1', position: 42.5 });
    clearResumePoint(storage);
    assert.equal(readResumePoint(storage), null);
});

test(`${TAG} malformed values are dropped from storage`, () => {
    for (const raw of ['not json', 'null', '{"trackId":"","position":3}', '{"trackId":"t1","position":-1}', '{"trackId":"t1"}', '{"trackId":1,"position":3}']) {
        const storage = memoryStorage();
        storage.raw.set(RESUME_KEY, raw);
        assert.equal(readResumePoint(storage), null, raw);
        assert.equal(storage.raw.has(RESUME_KEY), false, raw);
    }
});

test(`${TAG} blocked storage is ignored`, () => {
    const blocked = {
        getItem: () => { throw new Error('blocked'); },
        setItem: () => { throw new Error('blocked'); },
        removeItem: () => { throw new Error('blocked'); },
    };
    assert.equal(readResumePoint(blocked), null);
    assert.doesNotThrow(() => writeResumePoint(blocked, { trackId: 't1', position: 1 }));
    assert.doesNotThrow(() => clearResumePoint(blocked));
});

test(`${TAG} barely started or (almost) finished files reopen from the top`, () => {
    assert.equal(resumePosition(3, 600), 0);
    assert.equal(resumePosition(120, 600), 120);
    assert.equal(resumePosition(595, 600), 0);
    assert.equal(resumePosition(600, 600), 0);
    // Without a known duration the position is kept.
    assert.equal(resumePosition(120, Number.NaN), 120);
    assert.equal(resumePosition(120, 0), 120);
    assert.equal(resumePosition(Number.NaN, 600), 0);
});

test(`${TAG} a cued track that never played does not overwrite its own point`, () => {
    const storage = memoryStorage();
    writeResumePoint(storage, { trackId: 't1', position: 300 });
    const session = fakeSession();
    const flush = rememberPlayback(session, storage);
    // Restored paused: the slot is still loading, so it reports zero.
    session.set({ trackId: 't1', currentTime: 0 });
    flush();
    assert.deepEqual(readResumePoint(storage), { trackId: 't1', position: 300 });
});

test(`${TAG} playback is saved every few seconds, on pause and on flush`, () => {
    const storage = memoryStorage();
    const session = fakeSession();
    const flush = rememberPlayback(session, storage);
    session.set({ trackId: 't1', paused: false, currentTime: 10 });
    assert.deepEqual(readResumePoint(storage), { trackId: 't1', position: 10 });

    const before = storage.writes;
    session.set({ currentTime: 11 });
    session.set({ currentTime: 13 });
    assert.equal(storage.writes, before, 'throttled while playing');
    session.set({ currentTime: 15.5 });
    assert.deepEqual(readResumePoint(storage), { trackId: 't1', position: 15.5 });

    session.set({ currentTime: 17 });
    session.set({ paused: true });
    assert.deepEqual(readResumePoint(storage), { trackId: 't1', position: 17 });

    // A seek while paused is a jump, so it is saved too.
    session.set({ currentTime: 200 });
    assert.deepEqual(readResumePoint(storage), { trackId: 't1', position: 200 });

    session.activeStore.state.currentTime = 201;
    flush();
    assert.deepEqual(readResumePoint(storage), { trackId: 't1', position: 201 });
});

test(`${TAG} another file taking over replaces the point; a finished file reopens from the top`, () => {
    const storage = memoryStorage();
    const session = fakeSession();
    rememberPlayback(session, storage);
    session.set({ trackId: 't1', paused: false, currentTime: 100 });
    session.set({ trackId: 't2', currentTime: 0, duration: 300 });
    assert.deepEqual(readResumePoint(storage), { trackId: 't2', position: 0 });
    session.set({ currentTime: 300, paused: true });
    assert.deepEqual(readResumePoint(storage), { trackId: 't2', position: 0 });
});
