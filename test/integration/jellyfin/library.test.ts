import test from 'node:test';
import assert from 'node:assert/strict';

import { login, skip, type JellyfinSession } from './session';
import { loadFavoritePeople, loadItem, loadLibrary, loadServerId, setFavorite } from '../../../src/client/jellyfin/library';
import { imageUrl, streamUrl, trickplaySheetUrl, trickplayVtt } from '../../../src/client/jellyfin/urls';
import { DEFAULT_FUNSCRIPT_SUFFIXES } from '../../../src/shared/funscriptNames';
import type { LibraryResponse, TrackInfo } from '../../../src/shared/types';

let session: JellyfinSession;
let library: LibraryResponse;
let media: TrackInfo[];

test.before(async () => {
    if (skip) return;
    session = await login('library');
    library = await loadLibrary(session, {
        funscriptSuffixes: DEFAULT_FUNSCRIPT_SUFFIXES,
        chapterSourcePriority: ['embedded', 'funscript'],
    });
    media = [...library.tracks, ...library.videos];
});

test.after(async () => {
    await session?.logout();
});

const serverUrl = (): string => String(process.env.HAPPY_JELLYFIN_URL).replace(/\/+$/, '');

test('[jellyfin-library] maps every playable item to a well-formed track', { skip }, () => {
    assert.ok(media.length > 0, 'the test user sees at least one playable item');
    for (const track of media) {
        assert.match(track.id, /^[0-9a-f]{32}$/);
        assert.ok(track.type === 'audio' || track.type === 'video');
        assert.ok(track.title.length > 0);
        assert.ok(track.filename.length > 0, 'Path is visible to the user, so VR detection works');
        assert.ok(track.durationSeconds > 0);
        assert.equal(track.hasArtwork, track.artworkTag !== null);
        for (const chapter of track.chapters ?? []) assert.ok(chapter.end >= chapter.start);
    }
    console.log(`# ${library.tracks.length} audio, ${library.videos.length} video, ${library.albums.length} albums, `
        + `${library.playlists.length} playlists, ${media.filter((t) => t.funscripts.length).length} with funscripts, `
        + `${media.filter((t) => t.trickplay).length} with trickplay`);
});

test('[jellyfin-library] albums and playlists only reference known tracks', { skip }, () => {
    const ids = new Set(media.map((track) => track.id));
    for (const album of library.albums) {
        assert.ok(album.trackIds.length > 0);
        for (const id of album.trackIds) assert.ok(ids.has(id));
    }
    for (const playlist of library.playlists) {
        for (const entry of playlist.entries) assert.ok(ids.has(entry.trackId));
    }
});

test('[jellyfin-library] funscripts are typed and downloadable', { skip }, async (t) => {
    const track = media.find((candidate) => candidate.funscripts.length > 0);
    if (!track) return t.skip('no funscripts in the libraries visible to the test user');
    for (const script of media.flatMap((candidate) => candidate.funscripts)) {
        assert.match(script.key, /^[0-9a-f]{16}$/);
        assert.ok(['stroker', 'buttplug', 'vibrator', 'estim', 'machine', 'unknown'].includes(script.type));
    }
    const res = await session.request(`/Happy/Items/${track.id}/Funscripts/${track.funscripts[0].key}`);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(((await res.json()) as { actions?: unknown }).actions));
});

for (const type of ['audio', 'video'] as const) {
    test(`[jellyfin-library] ${type} streams answer range requests`, { skip }, async (t) => {
        const track = media.find((candidate) => candidate.type === type);
        if (!track) return t.skip(`no ${type} items visible to the test user`);
        const url = streamUrl({ serverUrl: serverUrl(), token: session.token }, track);
        const res = await fetch(url, { headers: { Range: 'bytes=0-1023' } });
        await res.body?.cancel();
        assert.equal(res.status, 206);
        assert.match(String(res.headers.get('content-range')), /^bytes 0-1023\//);
    });
}

test('[jellyfin-library] every artist of a track is listed on its own', { skip }, () => {
    for (const track of media) {
        assert.ok(track.artists.every((artist) => artist.length > 0 && artist === artist.trim()));
        assert.equal(new Set(track.artists).size, track.artists.length, 'each artist once');
        assert.equal(track.artists.length > 0, track.artist.length > 0);
    }
});

test('[jellyfin-library] people are well-formed and each finds the media they are credited on', { skip }, (t) => {
    if (library.people.length === 0) return t.skip('no people credited on media visible to the test user');
    const ids = new Set(media.map((track) => track.id));
    const names = new Set<string>();
    for (const person of library.people) {
        assert.match(person.id, /^[0-9a-f]{32}$/);
        assert.ok(person.name.length > 0 && person.name === person.name.trim());
        assert.ok(!names.has(person.name.toLowerCase()), 'each name once');
        names.add(person.name.toLowerCase());
        assert.ok(person.roles.length > 0);
        assert.ok(person.trackIds.length > 0 && person.trackIds.every((id) => ids.has(id)));
    }
    console.log(`# ${library.people.length} people`);
});

test('[jellyfin-library] a person loads as an item, with a picture when Jellyfin has one', { skip }, async (t) => {
    const person = library.people.find((candidate) => candidate.imageTag) ?? library.people[0];
    if (!person) return t.skip('no people credited on media visible to the test user');
    const item = await loadItem(session, person.id);
    assert.equal(item.Id, person.id);
    assert.equal(typeof (item.Overview ?? ''), 'string');
    if (!person.imageTag) return;
    const res = await fetch(imageUrl(serverUrl(), person.id, person.imageTag));
    await res.body?.cancel();
    assert.equal(res.status, 200);
});

test('[jellyfin-library] favorite people and the server id load', { skip }, async () => {
    const favorites = await loadFavoritePeople(session);
    assert.ok([...favorites].every((id) => /^[0-9a-f]{32}$/.test(id)));
    assert.match(await loadServerId(session), /^[0-9a-f]{32}$/);
});

// Jellyfin keeps the authors of an audiobook as people; its artist fields may join them or keep only the first.
test('[jellyfin-library] each author of an audiobook is a separate artist', { skip }, async (t) => {
    const params = new URLSearchParams({ Recursive: 'true', IncludeItemTypes: 'AudioBook', Fields: 'People' });
    const res = await session.request(`/Users/${session.userId}/Items?${params}`);
    assert.equal(res.status, 200);
    const { Items } = (await res.json()) as { Items: { Id: string; People?: { Name?: string; Type?: string }[] }[] };
    const tracksById = new Map(media.map((track) => [track.id, track]));
    let checked = 0;
    for (const item of Items) {
        const authors = [...new Set((item.People ?? []).filter((p) => p.Type === 'Author').map((p) => p.Name?.trim() ?? '').filter(Boolean))];
        const track = tracksById.get(item.Id);
        if (authors.length < 2 || !track) continue;
        assert.deepEqual(track.artists, authors);
        checked++;
    }
    if (checked === 0) return t.skip('no audiobook with several authors visible to the test user');
    console.log(`# ${checked} audiobooks with several authors`);
});

test('[jellyfin-library] cover art loads without a token', { skip }, async (t) => {
    const track = media.find((candidate) => candidate.hasArtwork);
    if (!track) return t.skip('no items with artwork');
    const res = await fetch(imageUrl(serverUrl(), track.id, track.artworkTag));
    await res.body?.cancel();
    assert.equal(res.status, 200);
    assert.match(String(res.headers.get('content-type')), /^image\//);
});

test('[jellyfin-library] trickplay sheets are reachable', { skip }, async (t) => {
    const track = media.find((candidate) => candidate.trickplay);
    if (!track?.trickplay) return t.skip('trickplay has not been generated for any visible video');
    const res = await fetch(trickplaySheetUrl({ serverUrl: serverUrl(), token: session.token }, track.id, track.trickplay, 0));
    await res.body?.cancel();
    assert.equal(res.status, 200);
    assert.match(String(res.headers.get('content-type')), /^image\//);
});

test('[jellyfin-library] the storyboard VTT points at sheets the browser can load', { skip }, async (t) => {
    const track = media.find((candidate) => candidate.trickplay);
    if (!track?.trickplay) return t.skip('trickplay has not been generated for any visible video');
    const vtt = trickplayVtt({ serverUrl: serverUrl(), token: session.token }, track);
    assert.ok(vtt);
    const cues = vtt.trimEnd().split('\n\n').slice(1);
    assert.equal(cues.length, Math.min(track.trickplay.count, Math.ceil(track.durationSeconds / track.trickplay.intervalSeconds)));
    const [, target] = cues[0].split('\n');
    const [sheet, fragment] = target.split('#');
    assert.match(fragment, /^xywh=0,0,\d+,\d+$/);
    const res = await fetch(sheet);
    await res.body?.cancel();
    assert.equal(res.status, 200, 'the token in the sheet URL is accepted');
    assert.match(String(res.headers.get('content-type')), /^image\//);
});

test('[jellyfin-library] favorites round-trip through Jellyfin', { skip }, async (t) => {
    const track = media[0];
    if (!track) return t.skip('no playable items visible to the test user');
    const original = track.isFavorite;
    assert.equal(typeof original, 'boolean');
    try {
        assert.equal(await setFavorite(session, track.id, !original), !original);
        const reloaded = await loadLibrary(session, { funscriptSuffixes: DEFAULT_FUNSCRIPT_SUFFIXES, chapterSourcePriority: ['embedded'] });
        const again = [...reloaded.tracks, ...reloaded.videos].find((candidate) => candidate.id === track.id);
        assert.equal(again?.isFavorite, !original, 'the library sees the new state');
    } finally {
        assert.equal(await setFavorite(session, track.id, original), original, 'restores the original state');
    }
});
