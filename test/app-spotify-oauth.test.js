import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SpotifyOAuth, OAUTH_SCOPES, prewarmFromUserLibrary } from '../src/app/spotify-oauth.js';

const response = (body, status = 200) => new Response(JSON.stringify(body), { status });
function oauthFixture() {
  let time = 1000;
  const calls = [], replies = [];
  const oauth = new SpotifyOAuth({ credentials: async () => ({ clientId: 'fixture-client' }), now: () => time,
    fetchImpl: async (url, opts) => { calls.push({ url, ...opts }); return replies.shift(); } });
  return { oauth, calls, replies, advance: ms => { time += ms; } };
}
const id = c => c.repeat(22);
const artist = (c = 'a') => ({ id: id(c), uri: 'spotify:artist:' + id(c), name: 'Artist', images: [{ url: 'https://images.example/photo', width: 64, height: 64 }] });
const track = (c = 't') => ({ id: id(c), uri: 'spotify:track:' + id(c), name: 'Track', duration_ms: 180000, type: 'track', artists: [artist()], album: { id: id('b'), uri: 'spotify:album:' + id('b'), name: 'Album', artists: [artist('z')], images: [] } });
function libraryFixture(ids = [id('t')], artistIds = []) {
  let time = 1000;
  const calls = [], tracks = [], artists = [], progress = [], sleeps = [];
  const catalog = { cooldown: 0, putOfficialTrack: async (...args) => { tracks.push(args); return true; }, putArtist: async (...args) => { artists.push(args); return true; }, recordRateLimit: async () => { catalog.cooldown = time + 95000; return { waitMs: 95000, reason: 'fixture-cooldown' }; } };
  const options = { accessToken: 'fixture-access', meId: 'user', catalog, neededTrackIds: new Set(ids), neededArtistIds: new Set(artistIds), now: () => time, sleep: async ms => { sleeps.push(ms); time += ms; }, onProgress: p => progress.push(p), fetchImpl: async (url, opts) => { calls.push({ url, ...opts }); return response({ items: [], next: null }); } };
  return { options, calls, tracks, artists, progress, sleeps, catalog };
}

async function connect(f, tokens = {}) {
  const { state } = await f.oauth.start();
  f.replies.push(response({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600, ...tokens }), response({ id: 'user', display_name: 'User' }));
  return f.oauth.complete({ code: 'code', state });
}

test('PKCE start, token exchange, identity and redacted status', async () => {
  const f = oauthFixture();
  const start = await f.oauth.start();
  const url = new URL(start.authorizeUrl);
  assert.equal(url.origin, 'https://accounts.spotify.com');
  assert.equal(url.pathname, '/authorize');
  for (const [key, value] of Object.entries({ response_type: 'code', client_id: 'fixture-client', scope: OAUTH_SCOPES, redirect_uri: start.redirectUri, state: start.state, code_challenge_method: 'S256' })) assert.equal(url.searchParams.get(key), value);
  f.replies.push(response({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 }), response({ id: 'user', display_name: 'User' }));
  assert.deepEqual(await f.oauth.complete({ callbackUrl: `${start.redirectUri}?code=code&state=${start.state}` }), { ok: true, user: { id: 'user', displayName: 'User' } });
  const body = new URLSearchParams(f.calls[0].body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code'), 'code');
  assert.equal(body.get('client_id'), 'fixture-client');
  assert.equal(body.get('redirect_uri'), start.redirectUri);
  assert.match(body.get('code_verifier'), /^[A-Za-z0-9_-]{43}$/);
  assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), url.searchParams.get('code_challenge'));
  assert.equal(f.calls[0].method, 'POST');
  assert.equal(f.calls[0].headers['content-type'], 'application/x-www-form-urlencoded');
  assert.equal(f.calls[1].headers.authorization, 'Bearer access');
  assert.equal(await f.oauth.getAccessToken(), 'access');
  assert.equal(f.oauth.getUserId(), 'user');
  const status = f.oauth.status(); status.user.id = 'changed';
  assert.deepEqual(f.oauth.status(), { connected: true, user: { id: 'user', displayName: 'User' } });
});

test('saved tracks prewarm exact IDs, grow artist needs and preserve artist photos', async () => {
  const f = libraryFixture();
  f.options.fetchImpl = async (url, opts) => {
    f.calls.push({ url, ...opts });
    if (url.includes('/me/tracks')) return response({ items: [{ track: track() }, { track: track() }], next: null });
    if (url.includes('/me/following')) return response({ artists: { items: [artist()], next: null } });
    return response({ items: [artist('z')], next: null });
  };
  assert.deepEqual(await prewarmFromUserLibrary(f.options), { tracksMatched: 1, artistsMatched: 2, requests: 3, stopped: false });
  assert.equal(f.options.neededTrackIds.size, 0);
  assert.equal(f.options.neededArtistIds.size, 0);
  assert.equal(f.tracks.length, 1);
  assert.deepEqual(f.artists[0], [id('a'), { name: 'Artist', images: artist().images }, 'spotify-api']);
  assert.equal(f.progress.length, 3);
  assert.deepEqual(f.sleeps, [350, 350]);
  for (const call of f.calls) { assert.equal(call.headers.authorization, 'Bearer fixture-access'); assert.ok(call.signal instanceof AbortSignal); }
});


test('OAuth requires configuration and supports explicit redirect URI', async () => {
  await assert.rejects(new SpotifyOAuth().start(), { code: 'SPOTIFY_NOT_CONFIGURED' });
  const f = oauthFixture();
  const start = await f.oauth.start({ redirectUri: 'http://127.0.0.1:9999/callback' });
  assert.equal(start.redirectUri, 'http://127.0.0.1:9999/callback');
  assert.equal(new URL(start.authorizeUrl).searchParams.get('redirect_uri'), start.redirectUri);
  assert.deepEqual(f.oauth.status(), { connected: false, user: null });
  assert.equal(await f.oauth.getAccessToken(), null);
});

test('OAuth rejects invalid callbacks, denial, missing code and unknown states', async () => {
  const f = oauthFixture();
  await assert.rejects(f.oauth.complete({ callbackUrl: 'bad url' }), { code: 'OAUTH_BAD_CALLBACK' });
  await assert.rejects(f.oauth.complete({ callbackUrl: 'http://localhost/?error=access_denied' }), { code: 'OAUTH_DENIED' });
  for (const args of [{}, { code: '', state: 'x' }, { code: 42, state: 'x' }, { code: 'c', state: 'x' }, { code: 'c', state: 'é'.repeat(24) }]) await assert.rejects(f.oauth.complete(args), { code: 'OAUTH_INVALID_STATE' });
  assert.equal(f.calls.length, 0);
});

test('OAuth states expire exactly at TTL and are single-use after success or exchange failure', async () => {
  const f = oauthFixture();
  const old = await f.oauth.start();
  f.advance(600000);
  await assert.rejects(f.oauth.complete({ code: 'c', state: old.state }), { code: 'OAUTH_INVALID_STATE' });
  const start = await f.oauth.start();
  f.replies.push(response({}, 400));
  await assert.rejects(f.oauth.complete({ code: 'c', state: start.state }), { code: 'SPOTIFY_OAUTH_EXPIRED' });
  await assert.rejects(f.oauth.complete({ code: 'c', state: start.state }), { code: 'OAUTH_INVALID_STATE' });
  const good = await f.oauth.start();
  f.replies.push(response({ access_token: 'a' }), response({ id: 'u' }));
  await f.oauth.complete({ code: 'c', state: good.state });
  await assert.rejects(f.oauth.complete({ code: 'c', state: good.state }), { code: 'OAUTH_INVALID_STATE' });
  assert.deepEqual(f.oauth.status().user, { id: 'u', displayName: 'u' });
});

test('OAuth prunes expired pending entries and caps pending states at twenty', async () => {
  const f = oauthFixture();
  const starts = [];
  for (let i = 0; i < 21; i++) starts.push(await f.oauth.start());
  assert.equal(f.oauth._pending.size, 20);
  await assert.rejects(f.oauth.complete({ code: 'c', state: starts[0].state }), { code: 'OAUTH_INVALID_STATE' });
  f.advance(600000);
  const fresh = await f.oauth.start();
  assert.deepEqual([...f.oauth._pending.keys()], [fresh.state]);
});

test('OAuth rejects failed exchanges, malformed tokens and missing identity without connecting', async () => {
  for (const [tokenResponse, meResponse] of [
    [response({}, 503)], [response({})], [response({ access_token: 4 })], [response({ access_token: '' })],
    [response({ access_token: 'a' }), response({ id: '' })], [response({ access_token: 'a' }), response({ id: 5 })],
    [response({ access_token: 'a' }), response({}, 403)], [response({ access_token: 'a' }), response({}, 500)]
  ]) {
    const f = oauthFixture(), start = await f.oauth.start();
    f.replies.push(tokenResponse, meResponse);
    await assert.rejects(f.oauth.complete({ code: 'c', state: start.state }));
    assert.deepEqual(f.oauth.status(), { connected: false, user: null });
  }
});

test('OAuth refreshes at sixty-second boundary and retains or rotates refresh token', async () => {
  const f = oauthFixture();
  await connect(f, { expires_in: 120 });
  f.advance(59999);
  assert.equal(await f.oauth.getAccessToken(), 'access');
  assert.equal(f.calls.length, 2);
  f.advance(1);
  f.replies.push(response({ access_token: 'new', expires_in: 60 }));
  assert.equal(await f.oauth.getAccessToken(), 'new');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(f.calls[2].body)), { grant_type: 'refresh_token', refresh_token: 'refresh', client_id: 'fixture-client' });
  f.replies.push(response({ access_token: 'newer', refresh_token: 'rotated', expires_in: 60 }));
  await f.oauth.getAccessToken();
  assert.equal(new URLSearchParams(f.calls[3].body).get('refresh_token'), 'refresh');
  f.replies.push(response({ access_token: 'last', expires_in: 120 }));
  await f.oauth.getAccessToken();
  assert.equal(new URLSearchParams(f.calls[4].body).get('refresh_token'), 'rotated');
});

test('OAuth clears rejected or unrefreshable sessions but preserves session on transient refresh failure', async () => {
  for (const status of [400, 401, 403]) {
    const f = oauthFixture(); await connect(f, { expires_in: 0 });
    f.replies.push(response({}, status));
    assert.equal(await f.oauth.getAccessToken(), null);
    assert.equal(f.oauth.getUserId(), null);
  }
  const f = oauthFixture(); await connect(f, { expires_in: 0, refresh_token: undefined });
  assert.equal(await f.oauth.getAccessToken(), null);
  assert.equal(f.calls.length, 2);
  const g = oauthFixture(); await connect(g, { expires_in: 0 });
  g.replies.push(response({}, 503));
  await assert.rejects(g.oauth.getAccessToken(), { code: 'TRANSIENT' });
  assert.equal(g.oauth.status().connected, true);
});

test('OAuth disconnect removes session and pending authorization states', async () => {
  const f = oauthFixture(); await connect(f);
  const pending = await f.oauth.start();
  f.oauth.disconnect();
  assert.deepEqual(f.oauth.status(), { connected: false, user: null });
  assert.equal(f.oauth.getUserId(), null);
  assert.equal(await f.oauth.getAccessToken(), null);
  await assert.rejects(f.oauth.complete({ code: 'c', state: pending.state }), { code: 'OAUTH_INVALID_STATE' });
});

test('disconnect during token exchange cannot resurrect a session', async () => {
  const f = oauthFixture(); const start = await f.oauth.start();
  let release;
  f.oauth.fetchImpl = async url => url.includes('/api/token') ? new Promise(resolve => { release = resolve; }) : response({ id: 'user' });
  const completion = f.oauth.complete({ code: 'c', state: start.state });
  f.oauth.disconnect();
  release(response({ access_token: 'a' }));
  await assert.rejects(completion, { code: 'OAUTH_INVALID_STATE' });
  assert.deepEqual(f.oauth.status(), { connected: false, user: null });
});

test('a stale failed refresh cannot clear a newer connection', async () => {
  const f = oauthFixture(); await connect(f, { expires_in: 0 });
  let release;
  const originalFetch = f.oauth.fetchImpl;
  f.oauth.fetchImpl = async () => new Promise(resolve => { release = resolve; });
  const refresh = f.oauth.getAccessToken();
  f.oauth.fetchImpl = originalFetch;
  await connect(f);
  release(response({}, 401));
  assert.equal(await refresh, null);
  assert.equal(await f.oauth.getAccessToken(), 'access');
  assert.equal(f.oauth.status().connected, true);
});

test('saved albums combine album metadata with simplified tracks', async () => {
  const f = libraryFixture();
  f.options.fetchImpl = async url => {
    if (url.includes('/me/albums')) {
      const tr = track(); const album = tr.album; delete tr.album;
      return response({ items: [{ album: { ...album, tracks: { items: [tr] } } }] });
    }
    return response({ items: [] });
  };
  const result = await prewarmFromUserLibrary(f.options);
  assert.equal(result.tracksMatched, 1);
  assert.equal(f.tracks[0][1].album.id, id('b'));
});

test('playlist discovery accepts only owned or collaborative valid IDs and handles both item shapes', async () => {
  const f = libraryFixture([id('t'), id('u'), id('v')]);
  const paths = [];
  f.options.fetchImpl = async url => {
    paths.push(new URL(url).pathname);
    if (url.includes('/me/playlists')) return response({ items: [
      null, { id: '../bad', owner: { id: 'user' } }, { id: id('n'), owner: { id: 'other' } },
      { id: id('o'), owner: { id: 'user' } }, { id: id('c'), owner: { id: 'other' }, collaborative: true }
    ] });
    if (url.includes('/playlists/' + id('o'))) return response({ items: [{ track: track('t') }, { item: { type: 'episode' } }] });
    if (url.includes('/playlists/' + id('c'))) return response({ items: [{ item: track('u') }] });
    if (url.includes('/me/top/tracks')) return response({ items: [track('v')] });
    return response({ items: [] });
  };
  assert.equal((await prewarmFromUserLibrary(f.options)).tracksMatched, 3);
  assert.deepEqual(paths.filter(p => p.startsWith('/v1/playlists/')), [`/v1/playlists/${id('o')}/items`, `/v1/playlists/${id('c')}/items`]);
  assert.deepEqual(paths.slice(0, 3), ['/v1/me/tracks', '/v1/me/albums', '/v1/me/playlists']);
});

test('prewarming rejects relinked, local, malformed and unneeded tracks without consuming needs', async () => {
  const f = libraryFixture();
  const relinked = { ...track('u'), linked_from: { id: id('t'), uri: 'spotify:track:' + id('t') } };
  f.options.fetchImpl = async () => response({ items: [
    { track: relinked }, { track: { ...track(), uri: 'spotify:track:' + id('u') } },
    { track: { ...track(), is_local: true } }, { track: { ...track(), album: {} } }, { track: null }
  ] });
  assert.equal((await prewarmFromUserLibrary(f.options)).tracksMatched, 0);
  assert.deepEqual([...f.options.neededTrackIds], [id('t')]);
  assert.equal(f.tracks.length, 0);
});

test('artists require exact identity and nonempty name, default images, and count only writes', async () => {
  const f = libraryFixture([], [id('a'), id('z')]);
  let writes = 0;
  f.catalog.putArtist = async (...args) => { f.artists.push(args); return writes++ === 0; };
  f.options.fetchImpl = async url => url.includes('/following') ? response({ artists: { items: [
    { ...artist(), uri: 'spotify:artist:' + id('x') }, { ...artist(), name: '  ' }, null, artist('x'), artist()
  ] } }) : response({ items: [{ ...artist('z'), images: undefined }] });
  assert.equal((await prewarmFromUserLibrary(f.options)).artistsMatched, 1);
  assert.equal(f.options.neededArtistIds.size, 0);
  assert.deepEqual(f.artists[1][1].images, []);
});

test('prewarming queries long_term, medium_term, and short_term for top tracks and top artists until satisfied', async () => {
  const f = libraryFixture([id('1'), id('2'), id('3')], [id('4'), id('5'), id('6')]);
  const seen = [];
  f.options.fetchImpl = async url => {
    seen.push(url);
    if (url.includes('/me/top/tracks?limit=50&time_range=long_term')) return response({ items: [track('1')] });
    if (url.includes('/me/top/tracks?limit=50&time_range=medium_term')) return response({ items: [track('2')] });
    if (url.includes('/me/top/tracks?limit=50&time_range=short_term')) return response({ items: [track('3')] });
    if (url.includes('/me/top/artists?limit=50&time_range=long_term')) return response({ items: [artist('4')] });
    if (url.includes('/me/top/artists?limit=50&time_range=medium_term')) return response({ items: [artist('5')] });
    if (url.includes('/me/top/artists?limit=50&time_range=short_term')) return response({ items: [artist('6')] });
    return response(url.includes('/following') ? { artists: { items: [] } } : { items: [] });
  };
  const out = await prewarmFromUserLibrary(f.options);
  assert.equal(out.tracksMatched, 3);
  assert.equal(out.artistsMatched, 3);
  assert.deepEqual(seen.filter(u => u.includes('/me/top/tracks')).map(u => new URL(u).searchParams.get('time_range')), ['long_term', 'medium_term', 'short_term']);
  assert.deepEqual(seen.filter(u => u.includes('/me/top/artists')).map(u => new URL(u).searchParams.get('time_range')), ['long_term', 'medium_term', 'short_term']);
});

test('prewarming paginates tracks and wrapped followed artists and reports every page', async () => {
  const f = libraryFixture(); const paths = [];
  f.options.fetchImpl = async url => {
    paths.push(url);
    if (url.includes('/me/tracks')) return url.includes('offset=') ? response({ items: [{ track: track() }] }) : response({ items: [], next: 'https://api.spotify.com/v1/me/tracks?limit=50&offset=50' });
    if (url.includes('/following')) return url.includes('after=') ? response({ artists: { items: [artist()] } }) : response({ artists: { items: [], next: 'https://api.spotify.com/v1/me/following?type=artist&limit=50&after=a' } });
    return response({ items: [artist('z')] });
  };
  const result = await prewarmFromUserLibrary(f.options);
  assert.equal(result.requests, 5);
  assert.equal(f.progress.length, 5);
  assert.deepEqual(f.progress.map(p => p.requests), [1, 2, 3, 4, 5]);
  assert.ok(paths[3].includes('after='));
});

test('prewarming refuses unexpected next URLs before exposing bearer token', async () => {
  for (const next of ['https://evil.example/v1/me/tracks', 'http://api.spotify.com/v1/me/tracks', 'https://api.spotify.com.evil.example/v1/me/tracks', 'https://api.spotify.com/not-v1', 'https://user:pass@api.spotify.com/v1/me/tracks', '/v1/me/tracks']) {
    const f = libraryFixture(); let calls = 0;
    f.options.fetchImpl = async () => { calls++; return response({ items: [], next }); };
    await assert.rejects(prewarmFromUserLibrary(f.options), /Unexpected Spotify pagination URL/);
    assert.equal(calls, 1);
  }
});

test('prewarming stops repeated pagination URLs rather than looping', async () => {
  const f = libraryFixture();
  f.options.fetchImpl = async () => response({ items: [], next: 'https://api.spotify.com/v1/me/tracks?limit=50' });
  await assert.rejects(prewarmFromUserLibrary(f.options), /Repeated Spotify pagination URL/);
});

test('prewarming propagates OAuth and transient failures, skips optional endpoint errors', async () => {
  for (const status of [401, 403, 500, 503]) {
    const f = libraryFixture();
    f.options.fetchImpl = async () => response({}, status);
    await assert.rejects(prewarmFromUserLibrary(f.options), { code: status < 500 ? 'SPOTIFY_OAUTH_EXPIRED' : 'TRANSIENT' });
  }
  const f = libraryFixture();
  f.options.fetchImpl = async url => url.includes('/top/tracks') ? response({ items: [track()] }) : response({}, 404);
  assert.equal((await prewarmFromUserLibrary(f.options)).tracksMatched, 1);
  const g = libraryFixture(); g.options.fetchImpl = async () => { throw Error('network detail'); };
  await assert.rejects(prewarmFromUserLibrary(g.options), { code: 'TRANSIENT', status: 0 });
});

test('prewarming records 429 cooldown and blocks subsequent requests; legacy fallback remains safe', async () => {
  const f = libraryFixture(); let calls = 0;
  f.options.fetchImpl = async () => { calls++; return response({}, 429); };
  await assert.rejects(prewarmFromUserLibrary(f.options), { code: 'RATE_LIMITED', waitMs: 95000 });
  assert.equal(f.catalog.cooldown, 96000);
  await assert.rejects(prewarmFromUserLibrary(f.options), { code: 'RATE_LIMITED', waitMs: 95000 });
  assert.equal(calls, 1);
  const g = libraryFixture(); delete g.catalog.recordRateLimit;
  g.options.fetchImpl = async () => response({}, 429);
  await assert.rejects(prewarmFromUserLibrary(g.options), { code: 'RATE_LIMITED', waitMs: 90000 });
});

test('prewarming stop is honored before requests, after pages and after pacing', async () => {
  const f = libraryFixture(); f.options.shouldStop = () => true;
  assert.deepEqual(await prewarmFromUserLibrary(f.options), { tracksMatched: 0, artistsMatched: 0, requests: 0, stopped: true });
  assert.equal(f.calls.length, 0);
  const g = libraryFixture(); let stopped = false;
  g.options.shouldStop = () => stopped;
  g.options.onProgress = () => { stopped = true; };
  assert.equal((await prewarmFromUserLibrary(g.options)).requests, 1);
  const h = libraryFixture(); let stopDuringSleep = false;
  h.options.shouldStop = () => stopDuringSleep;
  h.options.sleep = async () => { stopDuringSleep = true; };
  assert.deepEqual(await prewarmFromUserLibrary(h.options), { tracksMatched: 0, artistsMatched: 0, requests: 1, stopped: true });
});

test('empty needs produce no requests and failed persistence leaves needs intact', async () => {
  const f = libraryFixture([]);
  assert.deepEqual(await prewarmFromUserLibrary(f.options), { tracksMatched: 0, artistsMatched: 0, requests: 0, stopped: false });
  const g = libraryFixture();
  g.options.fetchImpl = async () => response({ items: [{ track: track() }] });
  g.catalog.putOfficialTrack = async () => { throw Error('disk failure'); };
  await assert.rejects(prewarmFromUserLibrary(g.options), /disk failure/);
  assert.ok(g.options.neededTrackIds.has(id('t')));
});
