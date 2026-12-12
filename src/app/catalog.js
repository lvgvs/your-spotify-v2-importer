// Official Spotify catalog lookups for the LAN importer app (D57/D58/D60).
// - Client-credentials app token (no user login, no scopes): catalog data only.
// - Development Mode rules: one GET /v1/tracks/{id} (and /v1/artists/{id}) per item,
//   sequential, Retry-After honoured, persistent cooldown survives restarts.
// - No market parameter: Spotify then returns the exact requested track without
//   relinking; a returned ID different from the requested one is never accepted.
// - Disk cache: one JSON file per track/artist under <dir>; writes are atomic.
import {mkdir,readFile,writeFile,rename,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {sanitizeDocument} from '../metadata.js';
import {spotifyId} from '../history.js';

const TRACK_KEYS=['id','uri','name','duration_ms','explicit','artists','album','disc_number','track_number','is_local','preview_url','type'];
const ALBUM_KEYS=['id','uri','name','album_type','release_date','release_date_precision','total_tracks','artists','images','type'];
export class RateLimited extends Error{constructor(ms,reason='RATE_LIMIT'){super('spotify rate limited');this.code='RATE_LIMITED';this.waitMs=ms;this.reason=reason;}}
export class SpotifyAuthError extends Error{constructor(code){super('spotify credentials rejected');this.code=code;}}
export class TransientError extends Error{constructor(status){super('spotify temporary failure');this.code='TRANSIENT';this.status=status;}}

async function atomicJSON(path,value){const tmp=`${path}.${randomUUID()}.tmp`;await writeFile(tmp,JSON.stringify(value),{mode:0o600});await rename(tmp,path);}
async function readJSON(path){try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
const pick=(o,keys)=>Object.fromEntries(keys.filter(k=>o?.[k]!==undefined).map(k=>[k,o[k]]));
const artistRef=a=>({id:a?.id,uri:a?.uri,name:a?.name});
const image=i=>({url:i?.url,width:i?.width??null,height:i?.height??null});
const httpsImages=images=>(images??[]).map(image).filter(i=>typeof i.url==='string'&&i.url.startsWith('https://'));

// Raw official track JSON -> minimal, validated record. Throws on identity problems.
export function minimalTrack(raw,requestedId){
 if(!raw||raw.id!==requestedId||raw.uri!=='spotify:track:'+requestedId)throw Error('returned track identity differs from requested ID');
 if(raw.is_local===true)throw Error('local track');
 const t=pick(raw,TRACK_KEYS),a=pick(raw.album,ALBUM_KEYS);
 if(!spotifyId.test(a.id??'')||a.uri!=='spotify:album:'+a.id)throw Error('album identity invalid');
 t.artists=(raw.artists??[]).map(artistRef);a.artists=(raw.album?.artists??[]).map(artistRef);a.images=(a.images??[]).map(image);
 for(const x of [...t.artists,...a.artists])if(!spotifyId.test(x.id??'')||x.uri!=='spotify:artist:'+x.id||typeof x.name!=='string'||!x.name.trim())throw Error('artist identity invalid');
 t.album=a;delete t.type;delete a.type;
 return t;
}
// Minimal record -> sanitized V2 documents (track, album, artist list).
export function documentsFromTrack(t){
 const track=sanitizeDocument({id:t.id,name:t.name,album:t.album.id,artists:t.artists.map(a=>a.id),duration_ms:t.duration_ms,explicit:t.explicit,disc_number:t.disc_number,track_number:t.track_number,is_local:false,preview_url:t.preview_url??null},'track');
 const album=sanitizeDocument({id:t.album.id,name:t.album.name,artists:t.album.artists.map(a=>a.id),album_type:t.album.album_type,release_date:t.album.release_date,release_date_precision:t.album.release_date_precision,images:t.album.images},'album');
 const artists=new Map();for(const a of [...t.artists,...t.album.artists])if(!artists.has(a.id))artists.set(a.id,{id:a.id,name:a.name});
 return {track,album,artists:[...artists.values()]};
}

export class Catalog{
 constructor({dir,fetchImpl=globalThis.fetch,now=()=>Date.now(),sleep=ms=>new Promise(r=>setTimeout(r,ms)),paceMs=350,credentials=async()=>null,log=()=>{}}){
  Object.assign(this,{dir,fetchImpl,now,sleep,paceMs,credentials,log});this.token=null;this.lastRequest=0;
  this.basePaceMs=paceMs;this.currentPaceMs=paceMs;this.consecutiveOk=0;this.cooldownReason='RATE_LIMIT';
 }
 static async open(opts){const c=new Catalog(opts);for(const d of ['tracks','artists'])await mkdir(join(c.dir,d),{recursive:true,mode:0o700});const cd=await readJSON(join(c.dir,'cooldown.json'));c.cooldown=cd?.until??0;c.cooldownReason=cd?.reason??'RATE_LIMIT';return c;}
 trackPath(id){if(!spotifyId.test(id))throw Error('invalid track id');return join(this.dir,'tracks',id+'.json');}
 artistPath(id){if(!spotifyId.test(id))throw Error('invalid artist id');return join(this.dir,'artists',id+'.json');}
 getTrackRecord(id){return readJSON(this.trackPath(id));}
 getArtistRecord(id){return readJSON(this.artistPath(id));}
 async knownTrackIds(){return new Set((await readdir(join(this.dir,'tracks'))).filter(n=>n.endsWith('.json')).map(n=>n.slice(0,-5)));}
 async putSeed(id,documents,source){const path=this.trackPath(id);if(await readJSON(path))return false;await atomicJSON(path,{format:1,status:'ok',source,storedAt:new Date(this.now()).toISOString(),documents});return true;}
 async hasCredentials(){const c=await this.credentials();return Boolean(c?.clientId&&c?.clientSecret);}
 async _token(){
  if(this.token&&this.token.expires>this.now()+60000)return this.token.value;
  if(this.cooldown>this.now())throw new RateLimited(this.cooldown-this.now(),this.cooldownReason);
  const c=await this.credentials();if(!c?.clientId||!c?.clientSecret)throw new SpotifyAuthError('SPOTIFY_NOT_CONFIGURED');
  const res=await this.fetchImpl('https://accounts.spotify.com/api/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',authorization:'Basic '+Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')},body:'grant_type=client_credentials',signal:AbortSignal.timeout(20000)});
  if(res.status===400||res.status===401||res.status===403)throw new SpotifyAuthError('SPOTIFY_CREDENTIALS_REJECTED');
  if(res.status===429){const {waitMs,reason}=await this.recordRateLimit(res);throw new RateLimited(waitMs,reason);}
  if(!res.ok)throw new TransientError(res.status);
  const body=await res.json();if(typeof body?.access_token!=='string')throw new TransientError(res.status);
  this.token={value:body.access_token,expires:this.now()+(Number(body.expires_in)||3600)*1000};return this.token.value;
 }
 async testCredentials(){this.token=null;await this._token();return true;}
 // D59/D60: wait Spotify's Retry-After plus one extra minute (fallback 30 s + 1 min).
 // Numeric integer/float seconds and HTTP-dates are both honoured; no 24 h clamp.
 _retryAfter(res){
  const raw=res.headers.get('retry-after');
  let s=NaN;
  if(raw!=null&&/^\d+(\.\d+)?$/.test(raw.trim()))s=Number(raw.trim());
  else if(raw){const until=Date.parse(raw);if(Number.isFinite(until))s=(until-this.now())/1000;}
  return (Number.isFinite(s)&&s>0?s:30)*1000+60000;
 }
 // D60: classify a 429 body as QUOTA_EXCEEDED vs RATE_LIMIT.
 async _parseRateLimitReason(res){
  const text=await res.text().catch(()=>'');
  let parsed=null;try{parsed=JSON.parse(text);}catch{}
  const hay=[parsed?.error?.reason,parsed?.error?.message,text].filter(s=>typeof s==='string').join(' ').toLowerCase();
  return hay.includes('quota_exceeded')||hay.includes('quota')?'QUOTA_EXCEEDED':'RATE_LIMIT';
 }
 // D60: record a 429 — persist the cooldown, apply adaptive pacing backoff.
 async recordRateLimit(res){
  const waitMs=this._retryAfter(res),reason=await this._parseRateLimitReason(res);
  await this._setCooldown(waitMs,reason);
  if(reason!=='QUOTA_EXCEEDED'&&this.basePaceMs>0){this.currentPaceMs=Math.min(Math.max(this.currentPaceMs*2,this.basePaceMs*2),5000);this.consecutiveOk=0;}
  this.log('spotify 429',{reason,waitMs,currentPaceMs:this.currentPaceMs});
  return {waitMs,reason};
 }
 async _setCooldown(ms,reason='RATE_LIMIT'){this.cooldown=this.now()+ms;this.cooldownReason=reason;await atomicJSON(join(this.dir,'cooldown.json'),{until:this.cooldown,reason});}
 async _get(path){
  if(this.cooldown>this.now())throw new RateLimited(this.cooldown-this.now(),this.cooldownReason);
  const wait=this.lastRequest+this.currentPaceMs-this.now();if(wait>0)await this.sleep(wait);
  for(let attempt=0;attempt<2;attempt++){
   const token=await this._token();this.lastRequest=this.now();
   let res;try{res=await this.fetchImpl('https://api.spotify.com/v1/'+path,{headers:{authorization:'Bearer '+token},signal:AbortSignal.timeout(20000)});}catch{throw new TransientError(0);}
   if(res.status===401&&attempt===0){this.token=null;continue;}
   if(res.status===401||res.status===403)throw new SpotifyAuthError('SPOTIFY_ACCESS_DENIED');
   if(res.status===429){const {waitMs,reason}=await this.recordRateLimit(res);throw new RateLimited(waitMs,reason);}
   if(res.status===404||res.status===400)return {status:'not_found'};
   if(!res.ok)throw new TransientError(res.status);
   this.consecutiveOk++;
   if(this.consecutiveOk>=20&&this.currentPaceMs>this.basePaceMs){this.currentPaceMs=Math.max(this.basePaceMs,Math.floor(this.currentPaceMs*0.8));this.consecutiveOk=0;}
   return {status:'ok',body:await res.json()};
  }
 }
 // Fetch one track (unless cached). Returns the stored record.
 async fetchTrack(id,{refresh=false}={}){
  const path=this.trackPath(id),cached=await readJSON(path);if(cached&&!(refresh&&cached.source!=='spotify-api'))return cached;
  const r=await this._get('tracks/'+id);let record;
  // A refresh never downgrades a verified seed: keep it unless the official answer is valid.
  if(cached&&r.status!=='ok')return cached;
  if(r.status==='not_found')record={format:1,status:'not_found',source:'spotify-api',storedAt:new Date(this.now()).toISOString()};
  else{try{const minimal=minimalTrack(r.body,id);record={format:1,status:'ok',source:'spotify-api',storedAt:new Date(this.now()).toISOString(),observation:minimal,documents:documentsFromTrack(minimal)};}
   catch(e){if(cached)return cached;record={format:1,status:'invalid',reason:e.message,source:'spotify-api',storedAt:new Date(this.now()).toISOString()};}}
  await atomicJSON(path,record);return record;
 }
 async fetchArtist(id){
  const path=this.artistPath(id),cached=await readJSON(path);if(cached)return cached;
  const r=await this._get('artists/'+id);let record;
  if(r.status==='ok'&&r.body?.id===id&&typeof r.body.name==='string')record={format:1,status:'ok',id,name:r.body.name,images:(r.body.images??[]).map(image).filter(i=>typeof i.url==='string'&&i.url.startsWith('https://'))};
  else record={format:1,status:'not_found',id};
  await atomicJSON(path,record);return record;
 }
 // Batch fetch up to 50 tracks via GET /v1/tracks?ids=... (restored in Spotify Personal
 // Tier on Dec 8, 2026). Returns { supported: false } if Spotify rejects batch access
 // (403/400) so callers can seamlessly fall back to album-grouped / single-track fetches.
 async fetchTracksBatch(ids){
  const batch=[...new Set(ids)].filter(x=>spotifyId.test(x)).slice(0,50);
  if(!batch.length)return {supported:true,ok:0,notFound:0,invalid:0};
  let r;
  try{r=await this._get('tracks?ids='+batch.join(','));}
  catch(e){if(e instanceof SpotifyAuthError&&e.code==='SPOTIFY_ACCESS_DENIED')return {supported:false};throw e;}
  if(r.status!=='ok'||!Array.isArray(r.body?.tracks)||r.body.tracks.length!==batch.length)return {supported:false};
  const nowIso=new Date(this.now()).toISOString();
  let ok=0,notFound=0,invalid=0;
  for(const [i,tid] of batch.entries()){
   const raw=r.body.tracks[i];let record;
   if(!raw){record={format:1,status:'not_found',source:'spotify-api',storedAt:nowIso};notFound++;}
   else{
    try{const minimal=minimalTrack(raw,tid);record={format:1,status:'ok',source:'spotify-api',storedAt:nowIso,observation:minimal,documents:documentsFromTrack(minimal)};ok++;}
    catch(e){record={format:1,status:'invalid',reason:e.message,source:'spotify-api',storedAt:nowIso};invalid++;}
   }
   await atomicJSON(this.trackPath(tid),record);
  }
  return {supported:true,ok,notFound,invalid};
 }
 // Batch fetch up to 50 artists (including profile photos) via GET /v1/artists?ids=...
 // Returns { supported: false } on 403/400 for automatic single-artist fallback.
 async fetchArtistsBatch(ids){
  const batch=[...new Set(ids)].filter(x=>spotifyId.test(x)).slice(0,50);
  if(!batch.length)return {supported:true,ok:0,notFound:0};
  let r;
  try{r=await this._get('artists?ids='+batch.join(','));}
  catch(e){if(e instanceof SpotifyAuthError&&e.code==='SPOTIFY_ACCESS_DENIED')return {supported:false};throw e;}
  if(r.status!=='ok'||!Array.isArray(r.body?.artists)||r.body.artists.length!==batch.length)return {supported:false};
  let ok=0,notFound=0;
  for(const [i,aid] of batch.entries()){
   const raw=r.body.artists[i];let record;
   if(raw&&raw.id===aid&&typeof raw.name==='string'){record={format:1,status:'ok',id:aid,name:raw.name,images:httpsImages(raw.images)};ok++;}
   else{record={format:1,status:'not_found',id:aid};notFound++;}
   await atomicJSON(this.artistPath(aid),record);
  }
  return {supported:true,ok,notFound};
 }
 // D60: store a validated official track record (observation + documents).
 async putOfficialTrack(id,minimal){
  const validated=minimalTrack(minimal,id);
  const record={format:1,status:'ok',source:'spotify-api',storedAt:new Date(this.now()).toISOString(),observation:validated,documents:documentsFromTrack(validated)};
  await atomicJSON(this.trackPath(id),record);return record;
 }
 // D60: store a minimal artist record; refuses to overwrite an existing one.
 async putArtist(id,{name,images},source='spotify-api'){
  if(!spotifyId.test(id))throw Error('invalid artist id');
  if(typeof name!=='string'||!name.trim())throw Error('invalid artist name');
  const path=this.artistPath(id);if(await readJSON(path))return false;
  await atomicJSON(path,{format:1,status:'ok',id,name,images:httpsImages(images),source});
  return true;
 }
 // D60: backfill album images into an existing ok track record that lacks them.
 async applyAlbumImages(trackId,images){
  const validImages=httpsImages(images);if(!validImages.length)return false;
  const path=this.trackPath(trackId),rec=await readJSON(path);
  if(rec?.status==='ok'&&rec.documents?.album&&!rec.documents.album.images?.length){
   rec.documents.album.images=validImages;await atomicJSON(path,rec);return true;
  }
  return false;
 }
 // D60: bulk-fetch album tracks to match uncached history IDs by exact Spotify ID.
 // Mutates neededIds / groupRemainingIds in place; never sends a market parameter.
 async fetchAlbumTracks(album,neededIds,{groupRemainingIds}={}){
  if(!spotifyId.test(album?.id??''))throw Error('invalid album id');
  if(album.uri!=='spotify:album:'+album.id)throw Error('album identity invalid');
  const matchedIds=[];let offset=0,pages=0;
  for(;;){
   const r=await this._get(`albums/${album.id}/tracks?limit=50&offset=${offset}`);
   if(r.status!=='ok')break;
   pages++;
   for(const item of r.body?.items??[]){
    if(!(item&&typeof item.id==='string'&&neededIds.has(item.id)&&item.uri==='spotify:track:'+item.id&&item.is_local!==true))continue;
    try{
     const minimal=minimalTrack({...item,album},item.id);
     await this.putOfficialTrack(item.id,minimal);
    }catch{continue;}
    neededIds.delete(item.id);groupRemainingIds?.delete(item.id);matchedIds.push(item.id);
   }
   if(!r.body?.next)break;
   const nextOffset=/[?&]offset=(\d+)/.exec(String(r.body.next));
   if(!nextOffset||Number(nextOffset[1])<=offset)break;
   const remaining=groupRemainingIds??neededIds;
   if(remaining.size<2)break;
   offset=Number(nextOffset[1]);
  }
  return {matchedIds,pages};
 }
}
