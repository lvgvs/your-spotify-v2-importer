import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { spotifyId } from '../history.js';
import { minimalTrack, RateLimited, SpotifyAuthError, TransientError } from './catalog.js';

export const OAUTH_SCOPES = 'user-library-read playlist-read-private playlist-read-collaborative user-follow-read user-top-read';

export class SpotifyOAuth {
  constructor({ credentials = async () => null, fetchImpl = globalThis.fetch, now = () => Date.now(), redirectUri = 'http://127.0.0.1:8888/callback' } = {}) {
    Object.assign(this, { credentials, fetchImpl, now, redirectUri });
    this._pending = new Map();
    this._session = null;
    this._generation = 0;
  }

  status() {
    return { connected: Boolean(this._session?.accessToken), user: this._session?.user ? { ...this._session.user } : null };
  }

  async start({ redirectUri } = {}) {
    const c = await this.credentials();
    if (!c?.clientId) throw new SpotifyAuthError('SPOTIFY_NOT_CONFIGURED');
    for (const [key, pending] of this._pending) if (pending.expiresAt <= this.now()) this._pending.delete(key);
    while (this._pending.size >= 20) this._pending.delete(this._pending.keys().next().value);
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const state = randomBytes(24).toString('hex');
    const uri = redirectUri ?? this.redirectUri;
    this._pending.set(state, { verifier, redirectUri: uri, clientId: c.clientId, expiresAt: this.now() + 10 * 60_000 });
    const url = new URL('https://accounts.spotify.com/authorize');
    url.search = new URLSearchParams({ response_type: 'code', client_id: c.clientId, scope: OAUTH_SCOPES, redirect_uri: uri, state, code_challenge_method: 'S256', code_challenge: challenge }).toString();
    return { authorizeUrl: url.href, state, redirectUri: uri };
  }

  async _token(body) {
    let res;
    try {
      res = await this.fetchImpl('https://accounts.spotify.com/api/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString(), signal: AbortSignal.timeout(20000) });
    } catch { throw new TransientError(0); }
    if ([400, 401, 403].includes(res.status)) throw new SpotifyAuthError('SPOTIFY_OAUTH_EXPIRED');
    if (res.status === 429) throw new RateLimited(90000);
    if (!res.ok) throw new TransientError(res.status);
    let data;
    try { data = await res.json(); } catch { throw new TransientError(res.status); }
    if (typeof data?.access_token !== 'string' || !data.access_token) throw new TransientError(res.status);
    return data;
  }

  async complete({ callbackUrl, code, state } = {}) {
    if (callbackUrl !== undefined) {
      let url;
      try { url = new URL(callbackUrl); } catch { throw new SpotifyAuthError('OAUTH_BAD_CALLBACK'); }
      if (url.searchParams.has('error')) throw new SpotifyAuthError('OAUTH_DENIED');
      code = url.searchParams.get('code'); state = url.searchParams.get('state');
    }
    if (typeof code !== 'string' || !code.trim() || typeof state !== 'string' || !state.trim()) throw new SpotifyAuthError('OAUTH_INVALID_STATE');
    let pending;
    const supplied = Buffer.from(state, 'utf8');
    for (const [key, value] of this._pending) {
      const candidate = Buffer.from(key, 'utf8');
      if (candidate.length === supplied.length && timingSafeEqual(candidate, supplied)) {
        this._pending.delete(key);
        pending = value;
        break;
      }
    }
    if (!pending || pending.expiresAt <= this.now()) throw new SpotifyAuthError('OAUTH_INVALID_STATE');
    const generation = this._generation;
    const body = await this._token({ grant_type: 'authorization_code', code, redirect_uri: pending.redirectUri, client_id: pending.clientId, code_verifier: pending.verifier });
    let res;
    try { res = await this.fetchImpl('https://api.spotify.com/v1/me', { headers: { authorization: 'Bearer ' + body.access_token }, signal: AbortSignal.timeout(20000) }); }
    catch { throw new TransientError(0); }
    if ([401, 403].includes(res.status)) throw new SpotifyAuthError('SPOTIFY_OAUTH_EXPIRED');
    if (!res.ok) throw new TransientError(res.status);
    let me;
    try { me = await res.json(); } catch { throw new SpotifyAuthError('OAUTH_BAD_CALLBACK'); }
    if (typeof me?.id !== 'string' || !me.id) throw new SpotifyAuthError('OAUTH_BAD_CALLBACK');
    if (generation !== this._generation) throw new SpotifyAuthError('OAUTH_INVALID_STATE');
    this._session = { accessToken: body.access_token, refreshToken: body.refresh_token, expiresAt: this._expiresAt(body), clientId: pending.clientId, user: { id: me.id, displayName: me.display_name ?? me.id } };
    return { ok: true, user: { ...this._session.user } };
  }

  _expiresAt(body) {
    const seconds = Number(body.expires_in);
    return this.now() + (Number.isFinite(seconds) && seconds >= 0 ? seconds : 3600) * 1000;
  }

  async getAccessToken() {
    const session = this._session;
    if (!session) return null;
    if (session.expiresAt > this.now() + 60_000) return session.accessToken;
    if (!session.refreshToken) { this._session = null; return null; }
    let body;
    try { body = await this._token({ grant_type: 'refresh_token', refresh_token: session.refreshToken, client_id: session.clientId }); }
    catch (error) {
      if (error instanceof SpotifyAuthError) {
        if (this._session === session) this._session = null;
        return null;
      }
      throw error;
    }
    // A disconnect or a newer connection must not be undone by an in-flight refresh.
    if (this._session !== session) return null;
    this._session = { ...session, accessToken: body.access_token, refreshToken: body.refresh_token ?? session.refreshToken, expiresAt: this._expiresAt(body) };
    return this._session.accessToken;
  }

  getUserId() { return this._session?.user?.id ?? null; }
  disconnect() { this._generation++; this._session = null; this._pending.clear(); }
}

export async function prewarmFromUserLibrary({ accessToken, meId, catalog, neededTrackIds, neededArtistIds = new Set(), fetchImpl = globalThis.fetch, now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)), paceMs = 350, onProgress = () => {}, shouldStop = () => false, log = () => {} }) {
  let tracksMatched = 0, artistsMatched = 0, requests = 0, lastRequest = null;
  const origin = 'https://api.spotify.com';
  function checkedUrl(value) {
    let url;
    try { url = new URL(value); } catch { throw new Error('Unexpected Spotify pagination URL'); }
    if (url.origin !== origin || url.protocol !== 'https:' || !url.pathname.startsWith('/v1/') || url.username || url.password || url.hash) throw new Error('Unexpected Spotify pagination URL');
    return url.href;
  }
  async function apiGet(value) {
    if (shouldStop()) return null;
    const url = checkedUrl(value);
    if (catalog.cooldown > now()) throw new RateLimited(catalog.cooldown - now(), catalog.cooldownReason ?? 'RATE_LIMIT');
    if (lastRequest !== null) {
      const wait = lastRequest + paceMs - now();
      if (wait > 0) await sleep(wait);
    }
    if (shouldStop()) return null;
    if (catalog.cooldown > now()) throw new RateLimited(catalog.cooldown - now(), catalog.cooldownReason ?? 'RATE_LIMIT');
    lastRequest = now(); requests++;
    let res;
    try { res = await fetchImpl(url, { headers: { authorization: 'Bearer ' + accessToken }, signal: AbortSignal.timeout(20000), redirect: 'error' }); }
    catch { throw new TransientError(0); }
    if (res.status === 401 || res.status === 403) throw new SpotifyAuthError('SPOTIFY_OAUTH_EXPIRED');
    if (res.status === 429) {
      if (typeof catalog.recordRateLimit === 'function') {
        const { waitMs, reason } = await catalog.recordRateLimit(res);
        throw new RateLimited(waitMs, reason);
      }
      throw new RateLimited(90000);
    }
    if (res.status >= 500) throw new TransientError(res.status);
    if (!res.ok) return null;
    try { return await res.json(); } catch { throw new TransientError(res.status); }
  }
  async function tryAcceptTrack(rawTrack) {
    if (!rawTrack || typeof rawTrack.id !== 'string' || !neededTrackIds.has(rawTrack.id) || rawTrack.uri !== 'spotify:track:' + rawTrack.id || rawTrack.is_local === true) return;
    let minimal;
    try { minimal = minimalTrack(rawTrack, rawTrack.id); } catch { return; }
    await catalog.putOfficialTrack(rawTrack.id, minimal);
    neededTrackIds.delete(rawTrack.id); tracksMatched++;
    for (const a of [...minimal.artists, ...minimal.album.artists]) neededArtistIds.add(a.id);
  }
  async function tryAcceptArtist(rawArtist) {
    if (!rawArtist || typeof rawArtist.id !== 'string' || !neededArtistIds.has(rawArtist.id) || rawArtist.uri !== 'spotify:artist:' + rawArtist.id || typeof rawArtist.name !== 'string' || !rawArtist.name.trim()) return;
    const written = await catalog.putArtist(rawArtist.id, { name: rawArtist.name, images: rawArtist.images ?? [] }, 'spotify-api');
    neededArtistIds.delete(rawArtist.id);
    if (written) artistsMatched++;
  }
  async function pages(endpoint, needed, accept, wrapped = false) {
    let url = origin + '/v1/' + endpoint;
    const seen = new Set();
    while (url && needed.size > 0 && !shouldStop()) {
      url = checkedUrl(url);
      if (seen.has(url)) throw new Error('Repeated Spotify pagination URL');
      seen.add(url);
      const body = await apiGet(url);
      if (!body) break;
      const page = wrapped ? body.artists : body;
      for (const item of page?.items ?? []) {
        if (shouldStop() || needed.size === 0) break;
        await accept(item);
      }
      onProgress({ endpoint, tracksMatched, artistsMatched, requests });
      // Validate every supplied next URL, even when this page completed the need.
      url = page?.next == null ? null : checkedUrl(page.next);
    }
  }
  await pages('me/tracks?limit=50', neededTrackIds, item => tryAcceptTrack(item?.track));
  await pages('me/albums?limit=50', neededTrackIds, async entry => {
    for (const tr of entry?.album?.tracks?.items ?? []) {
      if (shouldStop() || !neededTrackIds.size) break;
      await tryAcceptTrack({ ...tr, album: entry.album });
    }
  });
  await pages('me/playlists?limit=50', neededTrackIds, async p => {
    if (!p || typeof p.id !== 'string' || !spotifyId.test(p.id) || !(p.owner?.id === meId || p.collaborative === true)) return;
    await pages(`playlists/${p.id}/items?limit=50`, neededTrackIds, async entry => {
      const tr = entry?.track ?? entry?.item;
      if (tr?.type === 'track' || tr?.uri?.startsWith('spotify:track:')) await tryAcceptTrack(tr);
    });
  });
  for (const range of ['long_term', 'medium_term', 'short_term']) {
    await pages(`me/top/tracks?limit=50&time_range=${range}`, neededTrackIds, tryAcceptTrack);
  }
  await pages('me/following?type=artist&limit=50', neededArtistIds, tryAcceptArtist, true);
  for (const range of ['long_term', 'medium_term', 'short_term']) {
    await pages(`me/top/artists?limit=50&time_range=${range}`, neededArtistIds, tryAcceptArtist);
  }
  return { tracksMatched, artistsMatched, requests, stopped: Boolean(shouldStop()) };
}
