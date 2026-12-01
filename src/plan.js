import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateBundle, sanitizeDocument } from './metadata.js';
import { closeTrackPairs, readHistory } from './history.js';
import { jsonChunks } from './json.js';
import { buildHistoricalDisplay, digestHistoricalDisplay } from './historical-display.js';
export const digest=x=>{const hash=createHash('sha256');if(typeof x==='string')hash.update(x);else for(const chunk of jsonChunks(x))hash.update(chunk);return hash.digest('hex');};
export const contextKey=e=>digest([e.id,e.name,e.artist,e.album]);
export function makePlan(history,bundles,target,inputs){
 if(!/^[a-fA-F0-9]{24}$/.test(target.user??'')||!target.account||typeof target.account!=='string')throw Error('explicit user ObjectId and Spotify account required');
 const graph={tracks:{},albums:{},artists:{}},events=[],unresolved=[],errors=[...history.errors];
 const provenance={};
 for(const e of history.events){
  const b=bundles[contextKey(e)]??bundles[e.id];
  const problems=validateBundle(b,e);
  if(problems.length){unresolved.push({event:e,problems});continue;}
  for(const [collection,type,docs] of [['tracks','track',[b.track]],['albums','album',[b.album]],['artists','artist',b.artists]])for(const original of docs){
   const d=sanitizeDocument(original,type);
   const old=graph[collection][d.id];
   if(old&&JSON.stringify(old)!==JSON.stringify(d))errors.push({reason:`conflicting ${collection} graph`,id:d.id});
   else graph[collection][d.id]=d;
  }
  provenance[contextKey(e)]=b.provenance??{source:'supplied-unattributed'};
  events.push({id:e.id,played_at:e.played_at,albumId:b.track.album,primaryArtistId:b.track.artists[0],artistIds:b.track.artists,durationMs:b.track.duration_ms});
 }
 const closePairs=closeTrackPairs(history.events);
 const compatibility={blockers:closePairs.filter(x=>x.startupRisk).map(pair=>({code:'same-track-under-30s',...pair,review:'originals retained; unsafe write cannot be acknowledged away'}))};
 if(!Array.isArray(history.staging)||history.staging.length!==history.counts.total)errors.push({reason:'missing original staging'});
 const p={format:2,target,inputs,staging:history.staging??[],compatibility,contexts:history.events,counts:history.counts,errors,unresolved,closePairs,graph,provenance,events,historicalNamePolicy:'identity-v1',historicalDisplayDigest:digestHistoricalDisplay(buildHistoricalDisplay(history.staging??[])),summary:{eligible:history.events.length,resolved:events.length,uniqueTracks:Object.keys(graph.tracks).length,actualMsPlayed:history.events.reduce((s,e)=>s+e.ms_played,0),catalogDurationMs:events.reduce((s,e)=>s+e.durationMs,0),albumsWithoutArtwork:Object.values(graph.albums).filter(a=>!a.images?.length).map(a=>a.id)},ready:errors.length===0&&unresolved.length===0&&compatibility.blockers.length===0};
 // historicalNamePolicy/historicalDisplayDigest are inside the plan digest body
 // (legacy plans lack them, so old digests still verify unchanged).
 return {...p,digest:digest(p)};
}
export function verifyPlan(p){
 const historicalNames=p.historicalNamePolicy==='identity-v1'?'identity':'strict';
 const {digest:hash,...body}=p;if(hash!==digest(body))throw Error('plan digest mismatch');if(p.format!==2)throw Error('unsupported plan format; regenerate from original history');
 if(p.historicalNamePolicy!==undefined||p.historicalDisplayDigest!==undefined){
  if(p.historicalNamePolicy!=='identity-v1')throw Error(`unknown historical name policy; fail closed: ${p.historicalNamePolicy??'missing'}`);
  if(!/^[a-fA-F0-9]{64}$/.test(p.historicalDisplayDigest??''))throw Error('missing/invalid historical display digest');
  if(digestHistoricalDisplay(buildHistoricalDisplay(p.staging))!==p.historicalDisplayDigest)throw Error('historical display sidecar digest mismatch');
 }
 if(!Array.isArray(p.staging)||p.staging.length!==p.counts.total)throw Error('plan semantic staging missing');
 const files=new Map();
 for(const stage of p.staging){if(!files.has(stage.file))files.set(stage.file,[]);const rows=files.get(stage.file);if(stage.index!==rows.length)throw Error('plan semantic staging order');rows.push(stage.original);}
 const replay=readHistory([...files].map(([name,rows])=>({name,rows})),{copyOriginals:false});
 if(p.ready&&replay.errors.length)throw Error('plan semantic source errors hidden by ready status');
 if(replay.events.length!==p.contexts.length||replay.staging.length!==p.staging.length||JSON.stringify(replay.counts)!==JSON.stringify(p.counts))throw Error('plan semantic staging/eligibility mismatch');
 for(let i=0;i<replay.events.length;i++)if(JSON.stringify(replay.events[i])!==JSON.stringify(p.contexts[i]))throw Error('plan semantic staging/eligibility mismatch');
 for(let i=0;i<replay.staging.length;i++){const actual=replay.staging[i],saved=p.staging[i];if(actual.file!==saved.file||actual.index!==saved.index||actual.key!==saved.key||actual.disposition!==saved.disposition)throw Error('plan semantic staging/eligibility mismatch');}
 const risk=closeTrackPairs(p.contexts).filter(x=>x.startupRisk);
 if(p.ready&&risk.length)throw Error('plan semantic same-track under 30s startup cleanup risk');
 if(!/^[a-fA-F0-9]{24}$/.test(p.target.user)||typeof p.target.account!=='string'||!p.target.account)throw Error('plan semantic target');
 const contexts=new Map(p.contexts.map(e=>[`${e.id}/${e.played_at}`,e])),seen=new Set();
 const referenced={tracks:new Set(),albums:new Set(),artists:new Set()};
 for(const e of p.events){
  const key=`${e.id}/${e.played_at}`,ctx=contexts.get(key),t=p.graph.tracks[e.id],a=p.graph.albums[e.albumId];
  if(!ctx||seen.has(key)||!t||!a)throw Error('plan semantic event/graph');seen.add(key);
  const problems=validateBundle({track:t,album:a,artists:[...new Set([...(t.artists??[]),...(a.artists??[])])].map(id=>p.graph.artists[id]).filter(Boolean)},ctx,{historicalNames});
  if(problems.length||e.durationMs!==t.duration_ms||e.albumId!==t.album||e.primaryArtistId!==t.artists[0]||JSON.stringify(e.artistIds)!==JSON.stringify(t.artists))throw Error('plan semantic relationship/duration');
  referenced.tracks.add(t.id);referenced.albums.add(a.id);
  for(const id of [...t.artists,...a.artists])referenced.artists.add(id);
  if(!Number.isFinite(Date.parse(e.played_at))||new Date(e.played_at).toISOString()!==e.played_at)throw Error('plan semantic timestamp');
  if(Object.keys(e).some(k=>!['id','played_at','albumId','primaryArtistId','artistIds','durationMs'].includes(k)))throw Error('plan semantic unexpected event fields');
 }
 if(Object.keys(p.graph).sort().join(',')!=='albums,artists,tracks')throw Error('plan semantic unexpected graph collections');
 for(const [collection,type] of [['tracks','track'],['albums','album'],['artists','artist']])for(const [id,doc] of Object.entries(p.graph[collection])){
  if(id!==doc.id||!referenced[collection].has(id)||!isDeepStrictEqual(doc,sanitizeDocument(doc,type)))throw Error('plan semantic noncanonical or unrelated metadata graph');
 }
 if(p.ready&&(p.unresolved.length||p.errors.length||p.summary.eligible!==p.events.length||p.contexts.length!==p.events.length))throw Error('plan semantic incomplete');
 return true;
}
