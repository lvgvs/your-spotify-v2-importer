import { sanitizeDocument, validateBundle } from '../metadata.js';
import { spotifyId } from '../history.js';

const validId = value => typeof value === 'string' && spotifyId.test(value);

export async function preReadFromV2(db, catalog, trackIds, { batchSize = 1000 } = {}) {
  const result = { tracksReused: 0, artistsReused: 0 };
  if (!db || typeof db.collection !== 'function') return result;
  const ids = [...new Set(trackIds)].filter(validId);
  if (!ids.length) return result;
  if (!Number.isSafeInteger(batchSize) || batchSize <= 0) {
    throw new RangeError('batchSize must be a positive safe integer');
  }

  async function read(collection, requestedIds) {
    const index = new Map();
    for (let offset = 0; offset < requestedIds.length; offset += batchSize) {
      const batch = requestedIds.slice(offset, offset + batchSize);
      const documents = await db.collection(collection).find({ id: { $in: batch } }).toArray();
      for (const doc of documents) {
        if (validId(doc?.id) && batch.includes(doc.id)) index.set(doc.id, doc);
      }
    }
    return index;
  }

  const trackMap = await read('tracks', ids);
  const albumIds = [...new Set([...trackMap.values()].map(t => t.album).filter(validId))];
  const albumMap = await read('albums', albumIds);
  const artistIds = [...new Set([...trackMap.values(), ...albumMap.values()]
    .flatMap(doc => Array.isArray(doc.artists) ? doc.artists.filter(validId) : []))];
  const artistMap = await read('artists', artistIds);

  for (const t of trackMap.values()) {
    if (t.is_local === true) continue;
    const a = albumMap.get(t.album);
    if (!a || !Array.isArray(t.artists) || !t.artists.length
      || !Array.isArray(a.artists) || !a.artists.length) continue;
    const referencedIds = [...new Set([...t.artists, ...a.artists])];
    if (!referencedIds.every(id => artistMap.has(id))) continue;

    const track = sanitizeDocument(t, 'track');
    const album = sanitizeDocument(a, 'album');
    const artists = referencedIds.map(id => sanitizeDocument(artistMap.get(id), 'artist'));
    const errors = validateBundle({ track, album, artists }, {
      id: track.id, name: track.name, album: album.name,
      artist: artists.find(ar => ar.id === track.artists[0])?.name,
    });
    if (errors.length) continue;

    if (await catalog.putSeed(track.id, {
      track, album, artists: artists.map(ar => ({ id: ar.id, name: ar.name })),
    }, 'v2-db') === true) result.tracksReused++;

    for (const ar of artists) {
      // Empty photos must remain a cache miss for Spotify artist enrichment.
      if (typeof catalog.putArtist === 'function' && Array.isArray(ar.images)
        && ar.images.length > 0
        && ar.images.every(i => typeof i?.url === 'string' && i.url.startsWith('https://'))) {
        if (await catalog.putArtist(ar.id, { name: ar.name, images: ar.images }, 'v2-db') === true) {
          result.artistsReused++;
        }
      }
    }
  }
  return result;
}
