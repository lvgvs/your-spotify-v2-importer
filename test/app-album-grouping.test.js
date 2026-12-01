import test from 'node:test';
import assert from 'node:assert/strict';
import { groupTracksByAlbum, dedupeCoverRefreshTracks } from '../src/app/album-grouping.js';

const id = c => c.repeat(22);
const T1 = id('A'), T2 = id('B'), T3 = id('C'), T4 = id('D'), T5 = id('E'), T6 = id('F'), T7 = id('G');
const AL1 = id('L'), AL2 = id('M');

test('groupTracksByAlbum: groups >= 3 uncached tracks with normalized album+artist and puts smaller groups in singles', () => {
  const events = [
    { id: T1, album: '  My   Album ', artist: 'Artist One' },
    { id: T2, album: 'my album', artist: '  artist  one ' },
    { id: T3, album: 'MY ALBUM', artist: 'ARTIST ONE' },
    { id: T4, album: 'Small Album', artist: 'Artist One' },
    { id: T5, album: 'Small Album', artist: 'Artist One' },
    { id: T6, album: '', artist: 'Artist One' },
    { id: T7, album: 'No Artist Album', artist: null },
  ];
  const { groups, singles } = groupTracksByAlbum(events, [T1, T2, T3, T4, T5, T6, T7]);
  assert.deepEqual(groups, [[T1, T2, T3]]);
  assert.deepEqual(singles, [T4, T5, T6, T7]);
});

test('groupTracksByAlbum: excludes cached tracks, separates same album name by different artists, supports custom minGroupSize', () => {
  const events = [
    { id: T1, album: 'Greatest Hits', artist: 'Band A' },
    { id: T2, album: 'Greatest Hits', artist: 'Band A' },
    { id: T3, album: 'Greatest Hits', artist: 'Band B' },
    { id: T4, album: 'Greatest Hits', artist: 'Band B' },
    { id: T5, album: 'Greatest Hits', artist: 'Band A' },
  ];
  // T5 is already cached, so Band A only has 2 uncached tracks
  const r1 = groupTracksByAlbum(events, new Set([T1, T2, T3, T4]));
  assert.deepEqual(r1.groups, []);
  assert.deepEqual(r1.singles, [T1, T2, T3, T4]);

  const r2 = groupTracksByAlbum(events, new Set([T1, T2, T3, T4]), { minGroupSize: 2 });
  assert.deepEqual(r2.groups, [[T1, T2], [T3, T4]]);
  assert.deepEqual(r2.singles, []);
});

test('dedupeCoverRefreshTracks: collapses seed tracks missing covers per unique albumId and skips api/covered/non-ok', () => {
  const records = [
    { trackId: T1, record: { status: 'ok', source: 'seed', documents: { album: { id: AL1, images: [] } } } },
    { trackId: T2, record: { status: 'ok', source: 'v2-db', documents: { album: { id: AL1, images: [] } } } },
    { trackId: T2, record: { status: 'ok', source: 'v2-db', documents: { album: { id: AL1, images: [] } } } },
    { trackId: T3, record: { status: 'ok', source: 'spotify-api', documents: { album: { id: AL1, images: [] } } } },
    { trackId: T4, record: { status: 'ok', source: 'seed', documents: { album: { id: AL2, images: [{ url: 'https://i.scdn.co/x' }] } } } },
    { trackId: T5, record: { status: 'not_found', source: 'seed' } },
    { trackId: T6, record: { status: 'ok', source: 'seed', documents: { album: { id: AL2, images: [] } } } },
  ];
  const result = dedupeCoverRefreshTracks(records);
  assert.deepEqual(result, [
    { albumId: AL1, representativeTrackId: T1, trackIds: [T1, T2] },
    { albumId: AL2, representativeTrackId: T6, trackIds: [T6] },
  ]);
});
