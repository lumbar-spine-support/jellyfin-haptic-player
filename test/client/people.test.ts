import test from 'node:test';
import assert from 'node:assert/strict';
import type { JellyfinItemDto } from '../../src/client/jellyfin/dto';
import { buildLibrary, creditsOf, type MapOptions } from '../../src/client/jellyfin/mapper';
import { loadFavoritePeople, loadItem, loadServerId, type JellyfinApi } from '../../src/client/jellyfin/library';
import { jellyfinWebUrl } from '../../src/client/jellyfin/urls';
import { buildAlbums, buildSeasons } from '../../src/shared/albums';
import { buildPeople, roleLabel } from '../../src/shared/people';
import { DEFAULT_FUNSCRIPT_SUFFIXES } from '../../src/shared/funscriptNames';
import type { TrackInfo } from '../../src/shared/types';

const TAG = '[client:people]';
const OPTIONS: MapOptions = { funscriptSuffixes: DEFAULT_FUNSCRIPT_SUFFIXES, chapterSourcePriority: [] };

const MOVIE: JellyfinItemDto = {
    Id: 'm1',
    Name: 'The Movie',
    Type: 'Movie',
    MediaType: 'Video',
    Path: '/movies/The Movie.mkv',
    People: [
        { Id: 'p-nolan', Name: 'Christopher Nolan', Type: 'Director', PrimaryImageTag: 'img-n' },
        { Id: 'p-bale', Name: ' Christian Bale ', Type: 'Actor', PrimaryImageTag: 'img-b' },
        // The same person twice (actor and producer) counts once, in their first role.
        { Id: 'p-bale', Name: 'Christian Bale', Type: 'Producer' },
        { Name: 'No Id', Type: 'Actor' },
    ],
};

const SONG: JellyfinItemDto = {
    Id: 's1',
    Name: 'Song',
    Type: 'Audio',
    MediaType: 'Audio',
    Path: '/music/Song.mp3',
    Album: 'Record',
    AlbumId: 'alb-1',
    Artists: ['Band'],
    AlbumArtist: 'Band',
    ArtistItems: [{ Id: 'ar-band', Name: 'Band' }],
    AlbumArtists: [{ Id: 'ar-band', Name: 'Band' }],
};

test(`${TAG} credits list people with their role and picture, then music artists, each name once`, () => {
    assert.deepEqual(creditsOf(MOVIE), [
        { id: 'p-nolan', name: 'Christopher Nolan', role: 'Director', imageTag: 'img-n' },
        { id: 'p-bale', name: 'Christian Bale', role: 'Actor', imageTag: 'img-b' },
    ]);
    assert.deepEqual(creditsOf(SONG), [{ id: 'ar-band', name: 'Band', role: 'Artist', imageTag: null }]);
    assert.deepEqual(creditsOf({ Id: 'x', Type: 'Audio' }), []);
});

test(`${TAG} tracks carry their credits and Jellyfin album id; the library gathers the people`, () => {
    const library = buildLibrary([MOVIE, SONG, { ...SONG, Id: 's2', Name: 'Song 2' }], {}, [], OPTIONS, new Set(['p-bale']));
    const [movie] = library.videos;
    assert.equal(movie.people?.length, 2);
    assert.equal(library.tracks[0].albumId, 'alb-1');
    assert.equal(library.albums[0].jellyfinId, 'alb-1');
    assert.deepEqual(library.people.map((p) => [p.name, p.isFavorite, p.trackIds]), [
        ['Band', false, ['s1', 's2']],
        ['Christian Bale', true, ['m1']],
        ['Christopher Nolan', false, ['m1']],
    ]);
});

function track(id: string, overrides: Partial<TrackInfo>): TrackInfo {
    return {
        id, type: 'video', title: id, filename: `${id}.mp4`, description: '', artist: '', artists: [], album: '', year: '',
        trackNumber: null, hasArtwork: false, artworkTag: null, durationSeconds: 1, funscripts: [], tags: [], isFavorite: false,
        ...overrides,
    };
}

test(`${TAG} people merge by name, keep a picture, rank roles and list what their filter finds`, () => {
    const media = [
        track('a', { people: [{ id: 'artist-x', name: 'X', role: 'Artist', imageTag: null }] }),
        track('b', { people: [{ id: 'person-x', name: 'x', role: 'Actor', imageTag: 'tag' }] }),
        track('c', { people: [{ id: 'person-x', name: 'X', role: 'Actor', imageTag: 'tag' }] }),
        // Found by the artist filter through `artists`, without a credit of its own.
        track('d', { artists: ['X'] }),
        track('e', { people: [{ id: 'y', name: 'Y', role: 'GuestStar', imageTag: null }] }),
    ];
    const [x, y] = buildPeople(media, new Set(['artist-x']));
    assert.equal(x.id, 'person-x', 'the item with a picture wins');
    assert.equal(x.imageTag, 'tag');
    assert.equal(x.isFavorite, true, 'a favorite under either id counts');
    assert.deepEqual(x.roles, ['Actor', 'Artist']);
    assert.deepEqual(x.trackIds, ['a', 'b', 'c', 'd']);
    assert.equal(y.mayHaveImage, false, 'a person without an image tag has no picture to ask for');
    assert.equal(roleLabel(y.roles[0]), 'Guest star');
});

test(`${TAG} music albums take Jellyfin's album id only when all tracks share it; seasons their season`, () => {
    const music = [
        track('a', { type: 'audio', album: 'One', artist: 'Z', albumId: 'j1' }),
        track('b', { type: 'audio', album: 'One', artist: 'Z', albumId: 'j1' }),
        track('c', { type: 'audio', album: 'Two', artist: 'Z', albumId: 'j2' }),
        track('d', { type: 'audio', album: 'Two', artist: 'Z' }),
    ];
    const [one, two] = buildAlbums(music);
    assert.equal(one.jellyfinId, 'j1');
    assert.equal(two.jellyfinId, undefined);
    const episode = { seriesId: 'ser', seriesName: 'Show', seasonId: 'sea', seasonName: '', season: 1, episode: 1, seriesArtworkTag: null };
    const [season] = buildSeasons([track('e', { kind: 'episode', episode })]);
    assert.equal(season.jellyfinId, 'sea');
});

function fakeApi(routes: Record<string, unknown>): JellyfinApi & { paths: string[] } {
    const paths: string[] = [];
    return {
        userId: 'user 1',
        paths,
        async request(path: string) {
            paths.push(path);
            const prefix = Object.keys(routes).find((key) => path.startsWith(key));
            return prefix ? new Response(JSON.stringify(routes[prefix])) : new Response('', { status: 500 });
        },
    };
}

test(`${TAG} favorite people come from Persons and Artists, trusting only the favorite flag`, async () => {
    const api = fakeApi({
        '/Persons?': { Items: [{ Id: 'p1', UserData: { IsFavorite: true } }, { Id: 'p2', UserData: { IsFavorite: false } }] },
        '/Artists?': { Items: [{ Id: 'a1', UserData: { IsFavorite: true } }] },
    });
    assert.deepEqual([...await loadFavoritePeople(api)].sort(), ['a1', 'p1']);
    assert.ok(api.paths.every((path) => path.includes('isFavorite=true') && path.includes('userId=user%201')));
});

test(`${TAG} a failing favorites request leaves the others`, async (t) => {
    t.mock.method(console, 'warn', () => { });
    const api = fakeApi({ '/Artists?': { Items: [{ Id: 'a1', UserData: { IsFavorite: true } }] } });
    assert.deepEqual([...await loadFavoritePeople(api)], ['a1']);
});

test(`${TAG} a person's item and the server id come from Jellyfin`, async () => {
    const api = fakeApi({ '/Items/p%201?userId=user%201': { Id: 'p 1', Type: 'Person', Overview: 'Bio' }, '/System/Info/Public': { Id: 'srv' } });
    assert.equal((await loadItem(api, 'p 1')).Overview, 'Bio');
    assert.equal(await loadServerId(api), 'srv');
});

test(`${TAG} Jellyfin web links point at the item's details page`, () => {
    assert.equal(jellyfinWebUrl('https://jf.example/base', 'abc', 'srv'), 'https://jf.example/base/web/#/details?id=abc&serverId=srv');
    assert.equal(jellyfinWebUrl('https://jf.example', 'abc', ''), 'https://jf.example/web/#/details?id=abc');
});
