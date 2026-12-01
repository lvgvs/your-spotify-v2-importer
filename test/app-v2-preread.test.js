import test from 'node:test';
import assert from 'node:assert/strict';
import { preReadFromV2 } from '../src/app/v2-preread.js';

const zero = { tracksReused: 0, artistsReused: 0 };
const id = n => String(n).padStart(22, '0');

function fixture() {
  return {
    tracks: [{ id: id(1), name: 'Track', album: id(2), artists: [id(3)],
      duration_ms: 180000, explicit: false, is_local: false, _id: 'private-track' }],
    albums: [{ id: id(2), name: 'Album', artists: [id(4)], album_type: 'album',
      release_date: '2024-02-29', release_date_precision: 'day', _id: 'private-album' }],
    artists: [3, 4].map(n => ({ id: id(n), name: `Artist ${n}`,
      images: [{ url: `https://images.example/${n}`, width: 100, height: 100 }],
      genres: ['do not copy'], genresFetchedAt: 'private-enrichment', _id: 'private-artist' })),
  };
}

function database(data) {
  const queries = [];
  return {
    queries,
    collection(name) {
      assert.ok(['tracks', 'albums', 'artists'].includes(name));
      return { find(query) {
        assert.deepEqual(Object.keys(query), ['id']);
        assert.deepEqual(Object.keys(query.id), ['$in']);
        queries.push({ name, ids: [...query.id.$in] });
        return { async toArray() {
          return structuredClone(data[name].filter(doc => query.id.$in.includes(doc.id)));
        } };
      } };
    },
  };
}

function catalog({ cachedTracks = [], cachedArtists = [] } = {}) {
  const seeds = [], artists = [];
  const trackIds = new Set(cachedTracks), artistIds = new Set(cachedArtists);
  return {
    seeds, artists,
    async putSeed(id, documents, source) {
      seeds.push({ id, documents, source });
      if (trackIds.has(id)) return false;
      trackIds.add(id);
      return true;
    },
    async putArtist(id, documents, source) {
      artists.push({ id, documents, source });
      if (artistIds.has(id)) return false;
      artistIds.add(id);
      return true;
    },
  };
}

test('reuses a complete graph, sanitizes it, and counts actual catalog writes', async () => {
  const data = fixture(), before = structuredClone(data);
  const db = database(data), cache = catalog();
  assert.deepEqual(await preReadFromV2(db, cache, [id(1)]), { tracksReused: 1, artistsReused: 2 });
  assert.deepEqual(db.queries, [
    { name: 'tracks', ids: [id(1)] }, { name: 'albums', ids: [id(2)] },
    { name: 'artists', ids: [id(3), id(4)] },
  ]);
  assert.equal(cache.seeds.length, 1);
  const seed = cache.seeds[0];
  assert.equal(seed.id, id(1));
  assert.equal(seed.source, 'v2-db');
  assert.equal(seed.documents.track.type, 'track');
  assert.equal(seed.documents.album.type, 'album');
  assert.equal(seed.documents.track.duration_ms, 180000);
  assert.equal(seed.documents.track.explicit, false);
  assert.equal(seed.documents.track._id, undefined);
  assert.equal(seed.documents.album._id, undefined);
  assert.deepEqual(seed.documents.artists, [{ id: id(3), name: 'Artist 3' }, { id: id(4), name: 'Artist 4' }]);
  assert.deepEqual(cache.artists, data.artists.map(ar => ({ id: ar.id,
    documents: { name: ar.name, images: ar.images }, source: 'v2-db' })));
  assert.deepEqual(data, before);
});

test('artists with empty or missing images stay uncached for Spotify photo fetching', async () => {
  for (const images of [[], undefined]) {
    const data = fixture(), cache = catalog();
    data.artists[0].images = images;
    assert.deepEqual(await preReadFromV2(database(data), cache, [id(1)]), { tracksReused: 1, artistsReused: 1 });
    assert.deepEqual(cache.artists.map(ar => ar.id), [id(4)]);
  }
});

test('HTTP and mixed-protocol artist photos are not cached', async () => {
  for (const images of [[{ url: 'http://images.example/3' }],
    [{ url: 'https://images.example/3' }, { url: 'http://images.example/3' }]]) {
    const data = fixture(), cache = catalog();
    data.artists[0].images = images;
    assert.deepEqual(await preReadFromV2(database(data), cache, [id(1)]), { tracksReused: 1, artistsReused: 1 });
    assert.deepEqual(cache.artists.map(ar => ar.id), [id(4)]);
  }
});

test('incomplete, local, or invalid graphs fail closed without catalog writes', async () => {
  const cases = [
    ['missing album', d => { d.albums = []; }],
    ['missing track artist', d => { d.artists.shift(); }],
    ['missing album-only artist', d => { d.artists.pop(); }],
    ...[0, -1, 1.5, '180000', NaN, undefined].map(value =>
      [`invalid duration ${value}`, d => { d.tracks[0].duration_ms = value; }]),
    ['missing explicit', d => { delete d.tracks[0].explicit; }],
    ['invalid explicit', d => { d.tracks[0].explicit = 'false'; }],
    ['local track', d => { d.tracks[0].is_local = true; }],
    ['invalid release date', d => { d.albums[0].release_date = '2023-02-29'; }],
    ['missing release date', d => { delete d.albums[0].release_date; }],
    ['invalid precision', d => { d.albums[0].release_date_precision = 'minute'; }],
    ['date precision mismatch', d => { d.albums[0].release_date_precision = 'year'; }],
    ['invalid album type', d => { d.albums[0].album_type = 'podcast'; }],
    ['missing album type', d => { delete d.albums[0].album_type; }],
    ['empty track artists', d => { d.tracks[0].artists = []; }],
    ['malformed track artists', d => { d.tracks[0].artists = id(3); }],
    ['empty album artists', d => { d.albums[0].artists = []; }],
    ['malformed album artists', d => { d.albums[0].artists = null; }],
    ['invalid artist reference', d => { d.tracks[0].artists.push('invalid'); }],
    ['duplicate track artists', d => { d.tracks[0].artists.push(id(3)); }],
    ['invalid album reference', d => { d.tracks[0].album = 'invalid'; }],
    ['missing artist name', d => { delete d.artists[0].name; }],
    ['invalid artist image', d => { d.artists[0].images = [{ url: 'file:///image' }]; }],
  ];
  for (const [label, mutate] of cases) {
    const data = fixture(), cache = catalog();
    mutate(data);
    assert.deepEqual(await preReadFromV2(database(data), cache, [id(1)]), zero, label);
    assert.deepEqual(cache.seeds, [], label);
    assert.deepEqual(cache.artists, [], label);
  }
});

test('already-cached tracks and artists do not increment reuse counts', async () => {
  const cache = catalog({ cachedTracks: [id(1)], cachedArtists: [id(3)] });
  assert.deepEqual(await preReadFromV2(database(fixture()), cache, [id(1)]), {
    tracksReused: 0, artistsReused: 1,
  });
  assert.equal(cache.seeds.length, 1);
  assert.equal(cache.artists.length, 2);
});

test('catalogs without putArtist still reuse track seeds', async () => {
  const cache = catalog();
  delete cache.putArtist;
  assert.deepEqual(await preReadFromV2(database(fixture()), cache, [id(1)]), {
    tracksReused: 1, artistsReused: 0,
  });
});

test('deduplicates valid requested IDs and ignores invalid IDs before querying', async () => {
  const db = database(fixture()), cache = catalog();
  assert.deepEqual(await preReadFromV2(db, cache, [id(1), id(1), null, 123,
    'invalid', 'x'.repeat(23), { toString: () => id(1) }]), { tracksReused: 1, artistsReused: 2 });
  assert.deepEqual(db.queries[0], { name: 'tracks', ids: [id(1)] });
  const emptyDb = database(fixture());
  for (const ids of [[], ['invalid', null, 123]]) {
    assert.deepEqual(await preReadFromV2(emptyDb, {}, ids), zero);
  }
  assert.deepEqual(emptyDb.queries, []);
});

test('batches tracks, albums, and artists with five tracks and batchSize two', async () => {
  const data = { tracks: [], albums: [], artists: [] };
  for (let n = 0; n < 5; n++) {
    const f = fixture();
    data.tracks.push({ ...f.tracks[0], id: id(100 + n), album: id(200 + n), artists: [id(300 + n)] });
    data.albums.push({ ...f.albums[0], id: id(200 + n), artists: [id(300 + n)] });
    data.artists.push({ ...f.artists[0], id: id(300 + n) });
  }
  const db = database(data), cache = catalog();
  assert.deepEqual(await preReadFromV2(db, cache, data.tracks.map(t => t.id), { batchSize: 2 }), {
    tracksReused: 5, artistsReused: 5,
  });
  for (const name of ['tracks', 'albums', 'artists']) {
    const queries = db.queries.filter(q => q.name === name);
    assert.deepEqual(queries.map(q => q.ids.length), [2, 2, 1]);
    assert.deepEqual(queries.flatMap(q => q.ids), data[name].map(doc => doc.id));
  }
});

test('shared graph documents are queried once and shared artist writes counted once', async () => {
  const data = fixture();
  data.tracks.push({ ...data.tracks[0], id: id(5) });
  const db = database(data), cache = catalog();
  assert.deepEqual(await preReadFromV2(db, cache, [id(1), id(5)]), { tracksReused: 2, artistsReused: 2 });
  assert.deepEqual(db.queries[1], { name: 'albums', ids: [id(2)] });
  assert.deepEqual(db.queries[2], { name: 'artists', ids: [id(3), id(4)] });
});

test('database and catalog errors propagate rather than claiming reuse', async () => {
  const failure = new Error('read failed');
  const db = { collection() { return { find() { return { async toArray() { throw failure; } }; } }; } };
  await assert.rejects(preReadFromV2(db, catalog(), [id(1)]), error => error === failure);
  const cache = catalog();
  cache.putSeed = async () => { throw failure; };
  await assert.rejects(preReadFromV2(database(fixture()), cache, [id(1)]), error => error === failure);
  assert.deepEqual(cache.artists, []);
});

test('invalid batchSize is rejected before querying', async () => {
  const db = database(fixture());
  for (const batchSize of [NaN, 0, -1, 1.5, Infinity, '2']) {
    await assert.rejects(preReadFromV2(db, catalog(), [id(1)], { batchSize }), RangeError);
  }
  assert.deepEqual(db.queries, []);
});

test('missing or malformed database returns zero without touching the catalog', async () => {
  for (const db of [null, undefined, {}, { collection: true }]) {
    assert.deepEqual(await preReadFromV2(db, {}, []), zero);
  }
});
