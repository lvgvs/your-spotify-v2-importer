import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Catalog, documentsFromTrack, minimalTrack, TransientError, SpotifyAuthError } from '../src/app/catalog.js';
import { Jobs } from '../src/app/jobs.js';
import { verifyPlan } from '../src/plan.js';

const id = c => c.repeat(22);
const [T1, T2, T3, T4, T5, AL, AR] = ['A', 'B', 'C', 'D', 'E', 'L', 'R'].map(id);
const images = [{ url: 'https://i.scdn.co/image/fixture', width: 640, height: 640 }];
const artist = () => ({ id: AR, uri: 'spotify:artist:' + AR, name: 'Artist', images });
const raw = tid => ({
  id: tid, uri: 'spotify:track:' + tid, name: 'Song ' + tid[0], type: 'track',
  duration_ms: 200000, explicit: false, disc_number: 1, track_number: 1, is_local: false,
  artists: [artist()], album: { id: AL, uri: 'spotify:album:' + AL, name: 'Album',
    album_type: 'album', release_date: '2020-01-01', release_date_precision: 'day',
    total_tracks: 5, artists: [artist()], images },
});
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const dbFor = (tids, photos = true) => {
  const bundles = tids.map(tid => documentsFromTrack(minimalTrack(raw(tid), tid)));
  const data = { tracks: bundles.map(b => b.track), albums: [bundles[0]?.album].filter(Boolean),
    artists: [{ id: AR, name: 'Artist', images: photos ? images : [] }] };
  return { collection: name => ({ find: query => ({ toArray: async () =>
    structuredClone((data[name] ?? []).filter(d => query.id.$in.includes(d.id))) }) }) };
};
async function fixture(t, { tids = [T1], mongo, oauth, route, configured = true } = {}) {
  const dir = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'app-jobs-d60-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [], waits = [], logs = [];
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const now = () => clock;
  const sleep = async ms => { waits.push(ms); clock += ms; };
  const fetchImpl = async (url, options) => {
    const u = new URL(url); calls.push(u.pathname + u.search);
    const custom = await route?.(u, options);
    if (custom) return custom;
    if (u.pathname === '/api/token') return json({ access_token: 'fixture-token', expires_in: 3600 });
    if (u.pathname === '/v1/tracks' || u.pathname === '/v1/artists') return json({}, 403);
    if (u.pathname.startsWith('/v1/tracks/')) return json(raw(u.pathname.split('/').at(-1)));
    if (u.pathname.startsWith('/v1/artists/')) return json(artist());
    if (u.pathname.startsWith('/v1/me/')) return json(u.pathname === '/v1/me/following' ? { artists: { items: [], next: null } } : { items: [], next: null });
    throw Error('Unexpected mock Spotify request: ' + u.pathname + u.search);
  };
  const catalog = await Catalog.open({ dir: join(dir, 'catalog'), fetchImpl, now, sleep, paceMs: 0,
    credentials: async () => configured ? { clientId: 'fixture', clientSecret: 'fixture' } : null });
  const jobs = await Jobs.open({ dir: join(dir, 'jobs'), catalog, mongo, oauth, now, sleep,
    log: (...args) => logs.push(args) });
  const job = await jobs.create({ owner: 'a'.repeat(24), username: 'fixture', account: 'fixture' });
  await jobs.addFile('*', job.id, 'history.json', Buffer.from(JSON.stringify(tids.map((tid, i) => ({
    ts: `2021-01-${String(i + 1).padStart(2, '0')}T00:00:00Z`, ms_played: 200000,
    spotify_track_uri: 'spotify:track:' + tid, master_metadata_track_name: 'Song ' + tid[0],
    master_metadata_album_artist_name: 'Artist', master_metadata_album_album_name: 'Album',
  })))));
  const analyze = () => jobs.analyze('*', job.id);
  const run = async () => {
    const j = await jobs.get('*', job.id); j.state = 'fetching'; j.fetch = {}; await jobs._write(j);
    await jobs._fetchJob(job.id);
    return jobs.get('*', job.id);
  };
  return { jobs, catalog, job, calls, waits, logs, analyze, run };
}

test('V2 pre-read during analysis reuses complete graph without Spotify calls', async t => {
  const f = await fixture(t, { mongo: async () => dbFor([T1]) });
  const j = await f.analyze();
  assert.equal(j.analysis.v2Reused, 1);
  assert.equal(j.analysis.toLookUp, 0);
  const done = await f.run();
  assert.equal(done.state, 'ready');
  assert.equal(done.prepared.artistsWithPicture, 1);
  assert.deepEqual(f.calls, []);
});

test('fetch phase pre-reads newly available V2 tracks but fetches missing artist photos', async t => {
  let db = dbFor([]);
  const f = await fixture(t, { mongo: async () => db });
  assert.equal((await f.analyze()).analysis.toLookUp, 1);
  db = dbFor([T1], false);
  const j = await f.run();
  assert.equal(j.state, 'ready');
  assert.equal(j.prepared.artistsWithPicture, 1);
  assert.deepEqual(f.calls, ['/api/token', '/v1/artists/' + AR]);
});

for (const unmatched of [false, true]) test(`album bulk fetching uses exact IDs${unmatched ? ' with edition fallback' : ''}`, async t => {
  const tids = unmatched ? [T1, T2, T3, T4, T5] : [T1, T2, T3, T4];
  const f = await fixture(t, { tids, route: u => {
    if (u.pathname === `/v1/albums/${AL}/tracks`) {
      assert.equal(u.searchParams.get('limit'), '50');
      assert.equal(u.searchParams.has('market'), false);
      return json({ items: [T1, T2, T3, T4].map(tid => { const tr = raw(tid); delete tr.album; return tr; }), next: null });
    }
  } });
  await f.analyze();
  const j = await f.run();
  assert.equal(j.state, 'ready');
  assert.equal(j.prepared.tracks, tids.length);
  assert.equal(j.prepared.artistsWithPicture, 1);
  assert.deepEqual(f.calls.filter(c => c.startsWith('/v1/tracks/')), [T1, ...(unmatched ? [T5] : [])].map(tid => '/v1/tracks/' + tid));
  assert.equal(f.calls.filter(c => c.startsWith('/v1/albums/')).length, 1);
  assert.equal(f.calls.filter(c => c === '/api/token').length, 1);
  assert.equal(j.fetch.tracksDone, tids.length);
});

const oauth = { getAccessToken: async () => 'user-fixture-token', getUserId: () => 'fixture-user' };
test('optional OAuth pre-warms tracks and followed artist photos, then falls back for remaining tracks', async t => {
  const f = await fixture(t, { tids: [T1, T2], oauth, route: (u, opts) => {
    if (u.pathname === '/v1/me/tracks') {
      assert.equal(opts.headers.authorization, 'Bearer user-fixture-token');
      return json({ items: [{ track: raw(T1) }], next: null });
    }
    if (u.pathname === '/v1/me/following') return json({ artists: { items: [artist()], next: null } });
  } });
  await f.analyze();
  const j = await f.run();
  assert.equal(j.state, 'ready');
  assert.equal(j.fetch.libraryTracksMatched, 1);
  assert.equal(j.fetch.libraryArtistsMatched, 1);
  assert.equal(j.prepared.tracks, 2);
  assert.equal(j.prepared.artistsWithPicture, 1);
  assert.deepEqual(f.calls.filter(c => c.startsWith('/v1/tracks/')), ['/v1/tracks/' + T2]);
  assert(!f.calls.some(c => c.startsWith('/v1/artists/')));
});

for (const failure of ['expired', 'network', 'token']) test(`optional OAuth ${failure} failure cannot block Client Credentials fallback`, async t => {
  const f = await fixture(t, { oauth: failure === 'token' ? { ...oauth, getAccessToken: async () => { throw Error('expired'); } } : oauth,
    route: u => { if (u.pathname === '/v1/me/tracks') { if (failure === 'network') throw Error('offline'); return json({}, 401); } } });
  await f.analyze();
  const j = await f.run();
  assert.equal(j.state, 'ready');
  assert.equal(j.prepared.tracks, 1);
  assert.equal(j.prepared.artistsWithPicture, 1);
  assert.equal(f.calls.filter(c => c === '/api/token').length, 1);
  assert(f.calls.includes('/v1/tracks/' + T1));
  if (failure !== 'token') assert(f.calls.includes('/v1/me/tracks?limit=50'));
});

test('one cover refresh updates three seeds and all phases reuse a single token', async t => {
  const f = await fixture(t, { tids: [T1, T2, T3, T4] });
  for (const tid of [T1, T2, T3]) {
    const docs = documentsFromTrack(minimalTrack(raw(tid), tid)); docs.album.images = [];
    await f.catalog.putSeed(tid, docs, 'fixture-seed');
  }
  await f.analyze();
  const j = await f.run();
  assert.equal(j.state, 'ready');
  assert.equal(j.prepared.artistsWithPicture, 1);
  assert.equal(j.prepared.albumsWithCover, 1);
  assert.equal(j.fetch.coversTotal, 1);
  assert.deepEqual(f.calls, ['/api/token', '/v1/tracks/' + T4, '/v1/tracks/' + T1, '/v1/artists/' + AR]);
  for (const tid of [T1, T2, T3]) assert.deepEqual((await f.catalog.getTrackRecord(tid)).documents.album.images, images);
});

for (const library of [false, true]) test(`quota wait reason persists and injected sleep resumes ${library ? 'library' : 'track'} lookup`, async t => {
  let once = true;
  const f = await fixture(t, { oauth: library ? oauth : null, route: u => {
    if (u.pathname === (library ? '/v1/me/tracks' : '/v1/tracks/' + T1) && once) {
      once = false;
      return json({ error: { reason: 'QUOTA_EXCEEDED' } }, 429, { 'retry-after': '1' });
    }
    if (library && u.pathname === '/v1/me/tracks') return json({ items: [{ track: raw(T1) }], next: null });
    if (library && u.pathname === '/v1/me/following') return json({ artists: { items: [artist()], next: null } });
  } });
  const originalSleep = f.jobs.sleep;
  f.jobs.sleep = async ms => {
    const j = await f.jobs.get('*', f.job.id);
    assert.equal(j.fetch.waitingReason, 'QUOTA_EXCEEDED');
    assert(j.fetch.waitingUntil);
    assert(ms <= 60000);
    await originalSleep(ms);
  };
  await f.analyze();
  const j = await f.run();
  assert.equal(j.state, 'ready');
  assert.deepEqual(f.waits, [60000, 1000]);
  assert.equal(j.fetch.waitingReason, undefined);
  assert.equal(j.fetch.waitingUntil, undefined);
});

test('optional V2 DB errors are logged and do not block Spotify fallback', async t => {
  const f = await fixture(t, { mongo: async () => { throw Error('fixture db offline'); } });
  const j = await f.analyze();
  assert.equal(j.analysis.v2Reused, 0);
  assert.equal((await f.run()).state, 'ready');
  assert.equal(f.logs.filter(([message]) => message === 'v2 pre-read skipped').length, 2);
});

for (const grouped of [false, true]) test(`retry and blocking semantics are shared by ${grouped ? 'group' : 'single'} calls`, async t => {
  const f = await fixture(t, { tids: grouped ? [T1, T2, T3] : [T1] });
  await f.analyze();
  let attempts = 0;
  f.catalog.fetchTrack = async () => { attempts++; throw new TransientError(503); };
  const j = await f.run();
  assert.equal(j.state, 'fetch_blocked');
  assert.equal(j.error.code, 'SPOTIFY_UNAVAILABLE');
  assert.equal(attempts, 51);
  assert.equal(f.waits.length, 50);
  assert(f.waits.every(ms => ms === 5000));
  f.catalog.fetchTrack = async () => { throw new SpotifyAuthError('SPOTIFY_ACCESS_DENIED'); };
  const blocked = await f.run();
  assert.equal(blocked.state, 'fetch_blocked');
  assert.equal(blocked.error.code, 'SPOTIFY_ACCESS_DENIED');
});

for (const library of [false, true]) test(`pause during ${library ? 'library' : 'track'} cooldown does not resume requests`, async t => {
  const f = await fixture(t, { oauth: library ? oauth : null, route: u => {
    if (u.pathname !== '/api/token') return json({}, 429, { 'retry-after': '1' });
  } });
  await f.analyze();
  f.jobs.sleep = async () => { await f.jobs.pause('*', f.job.id); };
  const j = await f.run();
  assert.equal(j.state, 'paused');
  assert.equal(j.prepared, undefined);
  assert.equal(f.calls.length, library ? 1 : 2);
});

test('_plan filters <30s near-existing DB plays before readHistory so verifyPlan passes', async t => {
  // Existing play in DB is 5 seconds after T1's history play (2021-01-01T00:00:00Z)
  const existingInfos = [{ id: T1, played_at: new Date('2021-01-01T00:00:05Z') }];
  const baseDb = dbFor([T1, T2]);
  const mongo = async () => ({
    collection: name => name === 'infos'
      ? { find: () => ({ toArray: async () => existingInfos }) }
      : baseDb.collection(name),
  });
  const f = await fixture(t, { tids: [T1, T2], mongo });
  await f.analyze();
  const ready = await f.jobs.prepare('*', f.job.id);
  assert.equal(ready.state, 'ready');
  assert.equal(ready.prepared.plays, 1); // T1 filtered as <30s near-existing, T2 kept
  const { plan, nearExistingSkipped } = await f.jobs._plan(ready, {});
  assert.equal(nearExistingSkipped, 1);
  assert.equal(verifyPlan(plan), true);
  assert.equal(plan.digest, ready.prepared.planDigest);
});

test('batch GET /v1/tracks?ids= and GET /v1/artists?ids= fetch all tracks and artist photos in 1+1 calls', async t => {
  const AR2 = id('S');
  const f = await fixture(t, { tids: [T1, T2, T3, T4], route: u => {
    if (u.pathname === '/v1/tracks') {
      const ids = u.searchParams.get('ids').split(',');
      return json({ tracks: ids.map((tid, i) => i === 0 ? { ...raw(tid), artists: [artist(), { id: AR2, uri: 'spotify:artist:' + AR2, name: 'Artist 2', images }] } : raw(tid)) });
    }
    if (u.pathname === '/v1/artists') {
      const ids = u.searchParams.get('ids').split(',');
      return json({ artists: ids.map(aid => ({ id: aid, uri: 'spotify:artist:' + aid, name: 'Artist ' + aid[0], images })) });
    }
  } });
  await f.analyze();
  const j = await f.run();
  assert.equal(j.state, 'ready');
  assert.equal(j.prepared.tracks, 4);
  assert.equal(j.prepared.artistsWithPicture, 2);
  assert.deepEqual(f.calls.map(c => c.split('?')[0]), ['/api/token', '/v1/tracks', '/v1/artists']);
});
