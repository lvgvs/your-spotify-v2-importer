import { createHash } from 'node:crypto';
import { jsonChunks } from './json.js';
// Standalone digest (same algorithm as plan digest) so this module stays free of
// the plan import cycle: plan.js imports this file, never the reverse.
export const digestHistoricalDisplay=x=>{const hash=createHash('sha256');if(typeof x==='string')hash.update(x);else for(const chunk of jsonChunks(x))hash.update(chunk);return hash.digest('hex');};
// Deterministic private display sidecar: exactly one record per staging row, in
// staging order. Only file/index/key/disposition references plus the literal
// historical ts, ms_played and the three master_metadata_* display names are
// copied. No device/IP/platform fields, no embedded original objects, no
// normalized strings; empty strings, unicode and original timezone offsets are
// preserved verbatim. Missing/non-object originals become explicit nulls.
const displayRecord=stage=>{
 const original=stage?.original;
 const object=original!==null&&typeof original==='object'&&!Array.isArray(original);
 const string=raw=>typeof raw==='string'?raw:null;
 return {
  file:string(stage?.file),
  index:Number.isSafeInteger(stage?.index)?stage.index:null,
  key:typeof stage?.key==='string'?stage.key:null,
  disposition:string(stage?.disposition),
  ts:string(original?.ts),
  msPlayed:object&&Number.isSafeInteger(original.ms_played)?original.ms_played:null,
  trackName:string(original?.master_metadata_track_name),
  albumArtistName:string(original?.master_metadata_album_artist_name),
  albumName:string(original?.master_metadata_album_album_name),
  originalDigest:digestHistoricalDisplay(original??null)
 };
};
export function buildHistoricalDisplay(staging){
 if(!Array.isArray(staging))throw Error('historical display requires staging array');
 return {format:1,records:staging.map(displayRecord)};
}
