import test from 'node:test';
import assert from 'node:assert/strict';
import { isCinemaHotkey, type HotkeyEventLike } from '../../src/client/components/player/cinema';

const TAG = '[client:cinema]';

function key(overrides: Partial<HotkeyEventLike> = {}): HotkeyEventLike {
    return {
        key: 't',
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        defaultPrevented: false,
        target: { tagName: 'BODY', isContentEditable: false } as unknown as EventTarget,
        ...overrides,
    };
}

test(`${TAG} t toggles cinema mode, with or without shift`, () => {
    assert.equal(isCinemaHotkey(key()), true);
    assert.equal(isCinemaHotkey(key({ key: 'T' })), true);
    assert.equal(isCinemaHotkey(key({ target: null })), true);
});

test(`${TAG} other keys, modifiers and repeats are ignored`, () => {
    assert.equal(isCinemaHotkey(key({ key: 'f' })), false);
    assert.equal(isCinemaHotkey(key({ ctrlKey: true })), false);
    assert.equal(isCinemaHotkey(key({ metaKey: true })), false);
    assert.equal(isCinemaHotkey(key({ altKey: true })), false);
    assert.equal(isCinemaHotkey(key({ repeat: true })), false);
    assert.equal(isCinemaHotkey(key({ defaultPrevented: true })), false);
});

test(`${TAG} typing into a field never toggles it`, () => {
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) {
        assert.equal(isCinemaHotkey(key({ target: { tagName } as unknown as EventTarget })), false, tagName);
    }
    const editable = { tagName: 'DIV', isContentEditable: true } as unknown as EventTarget;
    assert.equal(isCinemaHotkey(key({ target: editable })), false);
});
