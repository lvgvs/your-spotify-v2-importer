export const spotifyId = /^[A-Za-z0-9]{22}$/;
export const norm = s => typeof s==='string' ? s.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase() : '';
export function validDay(value){
 if(!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value))return false;
 const d=new Date(value+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===value;
}
export function closeTrackPairs(events,windowMs=60000){
 const sorted=[...events].sort((a,b)=>Date.parse(a.played_at)-Date.parse(b.played_at)||a.id.localeCompare(b.id));
 const last=new Map(),pairs=[];
 for(const e of sorted){const prev=last.get(e.id),delta=prev?Date.parse(e.played_at)-Date.parse(prev.played_at):Infinity;if(delta<windowMs)pairs.push({id:e.id,a:prev.played_at,b:e.played_at,deltaMs:delta,startupRisk:delta<30000});last.set(e.id,e);}
 return pairs;
}
// General duplicate rules (DECISIONS D56), applied identically to every archive:
// 1. Same track at the same instant with differing rows: keep the longest ms_played
//    (ties: first in file order); others stay in staging as 'conflict-superseded'.
// 2. Same track again <30000ms after the previous play of that track: mirror pinned
//    V2 Database.deletePossibleDuplicates (keeps the earlier, compares each play with
//    the immediately previous one even if that was removed); later play stays in
//    staging as 'v2-near-duplicate'. Nothing written can then be deleted by V2 cleanup.
export const V2_DUPLICATE_WINDOW_MS=30000;
export function readHistory(files,{copyOriginals=true}={}) {
 const errors=[],seen=new Map(),staging=[];
 const counts={total:0,nonmusic:0,short:0,overlap:0,invalid:0,conflictSuperseded:0,nearDuplicate:0};
 for(const file of files) {
  if(!Array.isArray(file.rows)) throw Error(`${file.name}: expected JSON array`);
  for(const [index,r] of file.rows.entries()) {
   counts.total++;
   const at={file:file.name,index},stage={...at,original:copyOriginals?structuredClone(r):r,disposition:'invalid'};staging.push(stage);
   const invalid=reason=>{errors.push({...at,reason});counts.invalid++;};
   if(!r || typeof r!=='object' || Array.isArray(r)){invalid('invalid event');continue;}
   const uri=r.spotify_track_uri;
   if(uri===null || (typeof uri==='string' && /^(spotify:(episode|local):)/.test(uri))){counts.nonmusic++;stage.disposition='nonmusic';continue;}
   const match=typeof uri==='string' && /^spotify:track:([A-Za-z0-9]{22})$/.exec(uri);
   if(!match || !Number.isSafeInteger(r.ms_played) || r.ms_played<0){invalid('invalid URI or ms_played');continue;}
   if(r.ms_played<30000){counts.short++;stage.disposition='short';continue;}
   const date=typeof r.ts==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(r.ts) ? new Date(r.ts) : new Date(NaN);
   if(!Number.isFinite(+date)||!validDay(r.ts.slice(0,10))||!/^\d{4}-\d\d-\d\dT([01]\d|2[0-3]):[0-5]\d:[0-5]\d/.test(r.ts)){invalid('invalid timestamp; timezone required');continue;}
   const e={id:match[1],played_at:date.toISOString(),ms_played:r.ms_played,name:r.master_metadata_track_name,artist:r.master_metadata_album_artist_name,album:r.master_metadata_album_album_name};
   const key=`${e.id}/${e.played_at}`;stage.key=key;
   const current=seen.get(key);
   if(current) {
    if(JSON.stringify(current.event)===JSON.stringify(e)){counts.overlap++;stage.disposition='overlap';continue;}
    counts.conflictSuperseded++;
    if(e.ms_played>current.event.ms_played){current.stage.disposition='conflict-superseded';stage.disposition='eligible';seen.set(key,{event:e,stage});}
    else stage.disposition='conflict-superseded';
    continue;
   }
   seen.set(key,{event:e,stage});stage.disposition='eligible';
  }
 }
 const ordered=[...seen.values()].sort((a,b)=>a.event.played_at.localeCompare(b.event.played_at)||a.event.id.localeCompare(b.event.id));
 const previous=new Map(),events=[];
 for(const x of ordered){
  const prev=previous.get(x.event.id);previous.set(x.event.id,x.event);
  if(prev&&Date.parse(x.event.played_at)-Date.parse(prev.played_at)<V2_DUPLICATE_WINDOW_MS){x.stage.disposition='v2-near-duplicate';counts.nearDuplicate++;continue;}
  events.push(x.event);
 }
 return {events,errors,counts,closePairs:closeTrackPairs(events),staging};
}
