import { norm } from '../history.js';

// Key separator that cannot appear in a normalized album/artist string
// (norm() collapses whitespace and lowercases, so NUL is unambiguous).
const KEY_SEP = '\0';

const iterable = value => value && typeof value[Symbol.iterator] === 'function';

/**
 * Group uncached track IDs by normalized (album, artist) so a single lookup
 * can serve every track on the same album. Groups of at least `minGroupSize`
 * IDs are batched; everything else is handled one track at a time.
 *
 * `events` is readHistory().events ({ id, artist, album }); `uncachedIds` is a
 * Set or any iterable of IDs still needing lookup. The first observed
 * non-empty (album, artist) pair wins for an ID — later conflicting rows for
 * the same ID never rewrite it. Output order is deterministic: groups follow
 * first-seen key order, IDs inside a group and `singles` follow the first-seen
 * order of `uncachedIds`. Every uncached ID appears exactly once across
 * `groups` (flattened) + `singles`.
 */
export function groupTracksByAlbum(events, uncachedIds, { minGroupSize = 3 } = {}) {
  const groups = [];
  const singles = [];
  if (!iterable(events) || !iterable(uncachedIds)) return { groups, singles };

  const uncached = new Set(uncachedIds);
  const firstPair = new Map(); // id -> { album, artist }, first observed non-empty pair

  for (const e of events) {
    const id = e?.id;
    if (typeof id !== 'string' || !uncached.has(id)) continue; // already cached
    if (firstPair.has(id)) continue;
    const album = norm(e.album);
    const artist = norm(e.artist);
    if (!album || !artist) continue;
    firstPair.set(id, { album, artist });
  }

  const buckets = new Map(); // `${normAlbum}\0${normArtist}` -> ids[]
  for (const id of uncached) {
    const pair = firstPair.get(id);
    if (!pair) continue; // missing/empty album or artist -> singles
    const key = `${pair.album}${KEY_SEP}${pair.artist}`;
    let bucket = buckets.get(key);
    if (!bucket) buckets.set(key, bucket = []);
    bucket.push(id);
  }

  for (const bucket of buckets.values()) {
    if (bucket.length >= minGroupSize) groups.push(bucket);
  }

  // Singles in first-seen order of `uncached`, so small groups and unpaired
  // IDs interleave in the same order the IDs were supplied.
  for (const id of uncached) {
    const pair = firstPair.get(id);
    if (!pair) { singles.push(id); continue; }
    const bucket = buckets.get(`${pair.album}${KEY_SEP}${pair.artist}`);
    if (bucket.length < minGroupSize) singles.push(id);
  }

  return { groups, singles };
}

/**
 * Collapse catalog track records that need a cover refresh: one entry per
 * album, seeded by the first matching track, listing every track on that album
 * so a single artwork lookup refreshes all of them. Only `ok` records from a
 * non-`spotify-api` source with no existing album cover and a usable album id
 * qualify; repeated track IDs are deduplicated.
 */
export function dedupeCoverRefreshTracks(trackRecords) {
  const byAlbum = new Map(); // albumId -> { albumId, representativeTrackId, trackIds }
  const seenTrackIds = new Set();
  if (!iterable(trackRecords)) return [];

  for (const entry of trackRecords) {
    const trackId = entry?.trackId;
    const record = entry?.record;
    if (typeof trackId !== 'string' || trackId.length === 0) continue;
    if (record?.status !== 'ok') continue;
    if (record.source === 'spotify-api') continue;
    const album = record.documents?.album;
    if (!album) continue;
    if (album.images?.length) continue; // cover already present
    if (typeof album.id !== 'string' || album.id.length === 0) continue;
    if (seenTrackIds.has(trackId)) continue;
    seenTrackIds.add(trackId);

    let group = byAlbum.get(album.id);
    if (!group) byAlbum.set(album.id, group = {
      albumId: album.id,
      representativeTrackId: trackId,
      trackIds: [],
    });
    group.trackIds.push(trackId);
  }

  return [...byAlbum.values()];
}
