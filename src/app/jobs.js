// Job pipeline for the LAN importer app (D58). Reuses the verified engine:
// readHistory (D56 rules) -> makePlan/verifyPlan -> runImport (preflight, write,
// post-verification). Adds: durable jobs on /data, background Spotify lookups,
// explicit "skip songs Spotify cannot provide" choice, and a precise undo journal.
import {mkdir,readFile,writeFile,rename,readdir,rm,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {ObjectId} from 'mongodb';
import {readHistory,V2_DUPLICATE_WINDOW_MS} from '../history.js';
import {makePlan,verifyPlan,digest} from '../plan.js';
import {sanitizeDocument} from '../metadata.js';
import {runImport,infoId} from '../mongo.js';
import {decodeSpotifyUpload} from '../spotify-archive.js';
import {RateLimited,SpotifyAuthError} from './catalog.js';
import { groupTracksByAlbum, dedupeCoverRefreshTracks } from './album-grouping.js';
import { preReadFromV2 } from './v2-preread.js';
import { prewarmFromUserLibrary } from './spotify-oauth.js';
import {createBackup,restoreBackup,pruneBackups} from './backup.js';
import {checkSchema,serverRunning,serverStopped} from './v2-guard.js';
const fail=(status,code)=>Object.assign(Error(code),{status,code});

export const APP_ARCHIVE_LIMITS=Object.freeze({uploadBytes:400*1024*1024,entries:512,perFileExpandedBytes:120*1024*1024,totalExpandedBytes:1500*1024*1024,expansionRatio:100,histories:200});
const MAX_FILES=200;
const safeName=n=>typeof n==='string'&&/^[A-Za-z0-9._() -]{1,120}$/.test(n)&&/\.(json|zip)$/i.test(n)&&!n.startsWith('.');
async function atomicJSON(path,value){const tmp=`${path}.${randomUUID()}.tmp`;await writeFile(tmp,JSON.stringify(value),{mode:0o600});await rename(tmp,path);}
const iso=ms=>new Date(ms).toISOString();
const ALBUM_CORE=['name','artists','album_type','release_date','release_date_precision'];

export class Jobs{
 constructor({dir,catalog,mongo,oauth=null,backupsDir,v2Api='http://server:8080',fetchImpl=globalThis.fetch,sleep=ms=>new Promise(r=>setTimeout(r,ms)),now=()=>Date.now(),log=()=>{}}){Object.assign(this,{dir,catalog,mongo,oauth,backupsDir:backupsDir??join(dir,'..','backups'),v2Api,fetchImpl,sleep,now,log});this.cache=new Map();this.running=false;this.importLock=false;this.stopRequested=new Set();}
 static async open(opts){const j=new Jobs(opts);await mkdir(j.dir,{recursive:true,mode:0o700});
  for(const id of await readdir(j.dir)){const job=await j._read(id).catch(()=>null);if(!job)continue;
   // A crash during import cannot be silently retried: mark it for review.
   if(job.state==='importing'){job.state='failed';job.error={code:'INTERRUPTED_IMPORT'};await j._write(job);}
   if(job.state==='analyzing'){job.state='uploading';await j._write(job);}
  }
  return j;}
 _path(id){if(!/^[a-f0-9-]{36}$/.test(id))throw Object.assign(Error('job not found'),{status:404});return join(this.dir,id);}
 async _read(id){const job=JSON.parse(await readFile(join(this._path(id),'job.json'),'utf8'));this.cache.set(id,job);return job;}
 async _write(job){job.updatedAt=iso(this.now());await atomicJSON(join(this._path(job.id),'job.json'),job);this.cache.set(job.id,job);return job;}
 async get(owner,id){let job;try{job=await this._read(id);}catch{throw Object.assign(Error('job not found'),{status:404});}if(owner!=='*'&&job.owner!==owner)throw Object.assign(Error('job not found'),{status:404});return job;}
 async list(owner){const out=[];for(const id of await readdir(this.dir)){try{const j=await this._read(id);if(owner==='*'||j.owner===owner)out.push(j);}catch{}}return out.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));}
 async create({owner,username,account}){
  const id=randomUUID(),job={format:1,id,owner,username,account,state:'uploading',createdAt:iso(this.now()),files:[]};
  await mkdir(join(this._path(id),'uploads'),{recursive:true,mode:0o700});return this._write(job);
 }
 async addFile(owner,id,name,bytes){
  const job=await this.get(owner,id);if(job.state!=='uploading')throw Object.assign(Error('files can only be added before analysis'),{status:409,code:'WRONG_STATE'});
  if(!safeName(name))throw Object.assign(Error('unsupported file name'),{status:400,code:'BAD_FILE_NAME'});
  if(job.files.length>=MAX_FILES)throw Object.assign(Error('too many files'),{status:400,code:'TOO_MANY_FILES'});
  if(job.files.some(f=>f.name.toLowerCase()===name.toLowerCase()))throw Object.assign(Error('duplicate file'),{status:409,code:'DUPLICATE_FILE'});
  const sha256=createHash('sha256').update(bytes).digest('hex');
  if(job.files.some(f=>f.sha256===sha256))throw Object.assign(Error('same file uploaded twice'),{status:409,code:'DUPLICATE_FILE'});
  await writeFile(join(this._path(id),'uploads',name),bytes,{mode:0o600});job.files.push({name,size:bytes.length,sha256});return this._write(job);
 }
 async removeFile(owner,id,name){const job=await this.get(owner,id);if(job.state!=='uploading')throw Object.assign(Error('wrong state'),{status:409,code:'WRONG_STATE'});job.files=job.files.filter(f=>f.name!==name);await rm(join(this._path(id),'uploads',name),{force:true});return this._write(job);}
 // Decode every upload into history files: [{name,rows}]. Deterministic order.
 async _historyFiles(job){
  const files=[];
  for(const f of [...job.files].sort((a,b)=>a.name.localeCompare(b.name))){
   const bytes=await readFile(join(this._path(job.id),'uploads',f.name));
   if(createHash('sha256').update(bytes).digest('hex')!==f.sha256)throw Object.assign(Error('stored upload changed'),{code:'UPLOAD_CHANGED'});
   let decoded;try{decoded=decodeSpotifyUpload({name:f.name.replace(/\.(json|zip)$/i,m=>m.toLowerCase()),bytes:new Uint8Array(bytes)},APP_ARCHIVE_LIMITS);}
   catch(e){throw Object.assign(Error('could not read '+f.name),{code:'UNREADABLE_FILE',file:f.name,detail:e.code??null});}
   for(const h of decoded.files)files.push({name:f.name.toLowerCase().endsWith('.zip')?`${f.name}/${h.name}`:h.name,rows:h.rows});
  }
  const names=new Set();for(const h of files){if(names.has(h.name))throw Object.assign(Error('duplicate history file '+h.name),{code:'DUPLICATE_HISTORY'});names.add(h.name);}
  if(!files.length)throw Object.assign(Error('no Spotify listening history found'),{code:'NO_HISTORY'});
  return files;
 }
 async analyze(owner,id){
  const job=await this.get(owner,id);if(!['uploading','analyzed','failed'].includes(job.state)||!job.files.length)throw Object.assign(Error('upload files first'),{status:409,code:'WRONG_STATE'});
  if(job.state==='failed'&&job.importResult)throw Object.assign(Error('wrong state'),{status:409,code:'WRONG_STATE'});
  job.state='analyzing';delete job.error;await this._write(job);
  try{
   const files=await this._historyFiles(job),h=readHistory(files),ids=[...new Set(h.events.map(e=>e.id))];
   let known=await this.catalog.knownTrackIds(),missing=ids.filter(x=>!known.has(x)),v2Reused=0;
   if(missing.length>0&&typeof this.mongo==='function'){
    try{const r=await preReadFromV2(await this.mongo(),this.catalog,missing);v2Reused=r.tracksReused;}
    catch(e){this.log('v2 pre-read skipped',e);}
    known=await this.catalog.knownTrackIds();missing=ids.filter(x=>!known.has(x));
   }
   job.analysis={historyFiles:files.map(f=>({name:f.name,rows:f.rows.length})),sourceRows:h.counts.total,musicPlays:h.events.length,shortPlays:h.counts.short,nonMusic:h.counts.nonmusic,invalidRows:h.counts.invalid,
    duplicates:{exact:h.counts.overlap,sameTimeShorter:h.counts.conflictSuperseded,within30s:h.counts.nearDuplicate},
    dateFrom:h.events[0]?.played_at??null,dateTo:h.events.at(-1)?.played_at??null,uniqueTracks:ids.length,knownTracks:ids.length-missing.length,toLookUp:missing.length,v2Reused,
    invalidSamples:h.errors.slice(0,5).map(e=>({file:e.file,row:e.index,reason:e.reason}))};
   job.state='analyzed';delete job.prepared;delete job.fetch;
  }catch(e){job.state='uploading';job.error={code:e.code??'ANALYSIS_FAILED',file:e.file,detail:e.detail};}
  return this._write(job);
 }
 // ---- background Spotify lookups ----
 async startFetch(owner,id){const job=await this.get(owner,id);if(!['analyzed','paused','fetch_blocked','reviewed'].includes(job.state))throw Object.assign(Error('wrong state'),{status:409,code:'WRONG_STATE'});
  job.state='fetching';delete job.error;job.fetch={...(job.fetch??{}),startedAt:job.fetch?.startedAt??iso(this.now())};await this._write(job);this.kick();return job;}
 async pause(owner,id){const job=await this.get(owner,id);if(job.state!=='fetching')return job;this.stopRequested.add(id);job.state='paused';return this._write(job);}
 kick(){if(this.running)return;this.running=true;this._loop().catch(e=>this.log('fetch loop error',e)).finally(()=>{this.running=false;});}
 async _loop(){
  for(;;){
   const next=(await Promise.all((await readdir(this.dir)).map(id=>this._read(id).catch(()=>null)))).filter(j=>j?.state==='fetching').sort((a,b)=>a.updatedAt.localeCompare(b.updatedAt))[0];
   if(!next)return;
   await this._fetchJob(next.id);
  }
 }
 async _fetchJob(id){
  try{await this._fetchJobInner(id);}
  catch(e){this.log('lookup failed',e);const job=await this._read(id).catch(()=>null);if(job&&job.state==='fetching'){job.state='fetch_blocked';job.error={code:e.code??'LOOKUP_FAILED'};await this._write(job);}}
 }
 async _fetchJobInner(id){
  this.stopRequested.delete(id);
  let job=await this._read(id);const files=await this._historyFiles(job),h=readHistory(files);
  const ids=[...new Set(h.events.map(e=>e.id))];
  let known=await this.catalog.knownTrackIds(),missing=ids.filter(x=>!known.has(x));
  // Local V2 metadata is optional: a disconnected database must not block lookups.
  if(missing.length>0&&typeof this.mongo==='function'){
   try{await preReadFromV2(await this.mongo(),this.catalog,missing);}
   catch(e){this.log('v2 pre-read skipped',e);}
   known=await this.catalog.knownTrackIds();missing=ids.filter(x=>!known.has(x));
  }
  const stopped=async()=>this.stopRequested.has(id)||(await this._read(id)).state!=='fetching';
  // The wrapper distinguishes a successful void call from a paused/blocked call.
  const runCall=async fn=>{
   for(;;){
    if(await stopped())return null;
    try{
     const value=await fn();
     job=await this._read(id);delete job.fetch.waitingUntil;delete job.fetch.waitingReason;await this._write(job);
     return {value};
    }catch(e){
     if(await stopped())return null;
     job=await this._read(id);
     if(e instanceof RateLimited){
      job.fetch.waitingUntil=iso(this.now()+e.waitMs);job.fetch.waitingReason=e.reason??'RATE_LIMIT';await this._write(job);
      await this.sleep(Math.min(e.waitMs,60000));continue;
     }
     if(e instanceof SpotifyAuthError){job.state='fetch_blocked';job.error={code:e.code};await this._write(job);return null;}
     job.fetch.transientErrors=(job.fetch.transientErrors??0)+1;await this._write(job);
     if(job.fetch.transientErrors>50){job.state='fetch_blocked';job.error={code:'SPOTIFY_UNAVAILABLE'};await this._write(job);return null;}
     await this.sleep(5000);
    }
   }
  };
  const step=async(list,fn,phase,offset,total)=>{
   if(await stopped())return false;
   job=await this._read(id);job.fetch={...job.fetch,phase,[phase+'Total']:total,[phase+'Done']:offset};await this._write(job);
   for(const [i,x] of list.entries()){
    if(!await runCall(()=>fn(x)))return false;
    if(i%10===9||i===list.length-1){job=await this._read(id);job.fetch[phase+'Done']=offset+i+1;await this._write(job);}
   }
   return true;
  };
  // User authorization is optional; failures here fall back to app credentials.
  const lookupTotal=Math.max(job.analysis?.toLookUp??missing.length,missing.length);
  if(missing.length>0&&this.oauth){
   try{
    const accessToken=await this.oauth.getAccessToken().catch(()=>null),meId=this.oauth.getUserId?.();
    if(accessToken&&meId){
     const neededTrackIds=new Set(missing),neededArtistIds=new Set();
     for(const x of ids){const r=await this.catalog.getTrackRecord(x);if(r?.status==='ok')for(const a of r.documents.artists)if(!await this.catalog.getArtistRecord(a.id))neededArtistIds.add(a.id);}
     if(await stopped())return;
     job=await this._read(id);job.fetch={...job.fetch,phase:'library',tracksTotal:lookupTotal,tracksDone:Math.max(0,lookupTotal-neededTrackIds.size),libraryTracksMatched:0,libraryArtistsMatched:0};await this._write(job);
     for(;;){
      if(await stopped())return;
      let progress=Promise.resolve(),progressError=null;
      const tracksBefore=job.fetch.libraryTracksMatched,artistsBefore=job.fetch.libraryArtistsMatched;
      try{
       await prewarmFromUserLibrary({accessToken,meId,catalog:this.catalog,neededTrackIds,neededArtistIds,fetchImpl:this.catalog.fetchImpl,now:this.now,sleep:this.sleep,paceMs:this.catalog.currentPaceMs??0,shouldStop:()=>this.stopRequested.has(id),log:this.log,
        onProgress:async p=>{
         // The library helper does not await callbacks. Serialize writes and drain
         // them before any phase transition to avoid stale progress overwrites.
         progress=progress.then(async()=>{
          job=await this._read(id);if(job.state!=='fetching'||this.stopRequested.has(id))return;
          job.fetch.libraryTracksMatched=tracksBefore+p.tracksMatched;job.fetch.libraryArtistsMatched=artistsBefore+p.artistsMatched;
          job.fetch.tracksTotal=lookupTotal;job.fetch.tracksDone=Math.max(0,lookupTotal-neededTrackIds.size);
          delete job.fetch.waitingUntil;delete job.fetch.waitingReason;await this._write(job);
         }).catch(e=>{progressError=e;});
         await progress;
        }});
       await progress;if(progressError)throw progressError;
       job=await this._read(id);job.fetch.tracksTotal=lookupTotal;job.fetch.tracksDone=Math.max(0,lookupTotal-neededTrackIds.size);delete job.fetch.waitingUntil;delete job.fetch.waitingReason;await this._write(job);
       break;
      }catch(e){
       await progress;
       if(await stopped())return;
       job=await this._read(id);
       if(e instanceof RateLimited){
        job.fetch.waitingUntil=iso(this.now()+e.waitMs);job.fetch.waitingReason=e.reason??'RATE_LIMIT';await this._write(job);
        await this.sleep(Math.min(e.waitMs,60000));continue;
       }
       this.log('oauth library pre-warm skipped',e);break;
      }
     }
    }
   }catch(e){this.log('oauth library pre-warm skipped',e);}
   if(await stopped())return;
   known=await this.catalog.knownTrackIds();missing=ids.filter(x=>!known.has(x));
  }
  const finalLookupTotal=Math.max(lookupTotal,missing.length);
  const uncachedSet=new Set(missing);
  if(await stopped())return;
  job=await this._read(id);job.fetch={...job.fetch,phase:'tracks',tracksTotal:finalLookupTotal,tracksDone:Math.max(0,finalLookupTotal-uncachedSet.size)};await this._write(job);
  // Primary path (Spotify Dec 8, 2026 Personal Tier): 50-track batch GET /v1/tracks?ids=...
  // Falls back automatically to album-grouped + single-track fetching if batch is unavailable.
  let batchTracksSupported=typeof this.catalog.fetchTracksBatch==='function';
  while(batchTracksSupported&&uncachedSet.size>=2){
   const chunk=[...uncachedSet].slice(0,50);
   const res=await runCall(()=>this.catalog.fetchTracksBatch(chunk));
   if(!res)return;
   if(!res.value.supported){batchTracksSupported=false;break;}
   for(const tid of chunk)uncachedSet.delete(tid);
   job=await this._read(id);job.fetch.tracksDone=Math.max(0,finalLookupTotal-uncachedSet.size);delete job.fetch.waitingUntil;delete job.fetch.waitingReason;await this._write(job);
  }
  if(uncachedSet.size>0){
   const {groups,singles}=groupTracksByAlbum(h.events,uncachedSet);
   for(const group of groups){
    const groupRemaining=new Set(group.filter(x=>uncachedSet.has(x)));
    if(groupRemaining.size<3)continue;
    const seedId=[...groupRemaining][0],seed=await runCall(()=>this.catalog.fetchTrack(seedId));
    if(!seed)return;
    const seedRec=seed.value;
    uncachedSet.delete(seedId);groupRemaining.delete(seedId);
    if(seedRec?.status==='ok'&&seedRec.observation?.album?.total_tracks>1&&groupRemaining.size>=2){
     if(!await runCall(()=>this.catalog.fetchAlbumTracks(seedRec.observation.album,uncachedSet,{groupRemainingIds:groupRemaining})))return;
    }
    job=await this._read(id);job.fetch.tracksDone=Math.max(0,finalLookupTotal-uncachedSet.size);delete job.fetch.waitingUntil;delete job.fetch.waitingReason;await this._write(job);
   }
   const remaining=[...new Set([...singles,...uncachedSet])].filter(x=>uncachedSet.has(x));
   if(remaining.length&&!await step(remaining,async x=>{await this.catalog.fetchTrack(x);uncachedSet.delete(x);},'tracks',Math.max(0,finalLookupTotal-remaining.length),finalLookupTotal))return;
  }
  // Optional details, only when Spotify access is configured: album covers missing
  // from seeded (pre-verified) songs, then artist pictures.
  const canSpotify=typeof this.catalog.hasCredentials==='function'?await this.catalog.hasCredentials():false;
  if(canSpotify){
   const trackRecords=[];for(const x of ids)trackRecords.push({trackId:x,record:await this.catalog.getTrackRecord(x)});
   const coverGroups=dedupeCoverRefreshTracks(trackRecords);
   if(coverGroups.length&&!await step(coverGroups,async g=>{
    const refreshed=await this.catalog.fetchTrack(g.representativeTrackId,{refresh:true}),imgs=refreshed?.documents?.album?.images;
    if(imgs?.length)for(const tid of g.trackIds)if(tid!==g.representativeTrackId)await this.catalog.applyAlbumImages(tid,imgs);
   },'covers',0,coverGroups.length))return;
  }
  const artistIds=new Set();
  for(const x of ids){const r=await this.catalog.getTrackRecord(x);if(r?.status==='ok')for(const a of r.documents.artists)artistIds.add(a.id);}
  const needArtists=[];for(const a of artistIds)if(!await this.catalog.getArtistRecord(a))needArtists.push(a);
  if(canSpotify&&needArtists.length){
   const pendingArtists=[...needArtists];
   let batchArtistsSupported=typeof this.catalog.fetchArtistsBatch==='function'&&pendingArtists.length>=2;
   if(batchArtistsSupported){
    job=await this._read(id);job.fetch={...job.fetch,phase:'artists',artistsTotal:artistIds.size,artistsDone:artistIds.size-pendingArtists.length};await this._write(job);
    while(batchArtistsSupported&&pendingArtists.length>=2){
     const chunk=pendingArtists.slice(0,50);
     const res=await runCall(()=>this.catalog.fetchArtistsBatch(chunk));
     if(!res)return;
     if(!res.value.supported){batchArtistsSupported=false;break;}
     pendingArtists.splice(0,chunk.length);
     job=await this._read(id);job.fetch.artistsDone=artistIds.size-pendingArtists.length;delete job.fetch.waitingUntil;delete job.fetch.waitingReason;await this._write(job);
    }
   }
   if(pendingArtists.length&&!await step(pendingArtists,x=>this.catalog.fetchArtist(x),'artists',artistIds.size-pendingArtists.length,artistIds.size))return;
  }
  job=await this._read(id);if(job.state!=='fetching')return;
  job.fetch.phase='done';job.fetch.finishedAt=iso(this.now());job.state='reviewed';await this._write(job);
  await this.prepare(job.owner,id);
 }
 // ---- graph + plan ----
 async _graph(ids){
  const records=new Map(),albums=new Map(),artistNames=new Map(),unresolved=new Map(),albumConflict=new Set();
  for(const x of ids){const r=await this.catalog.getTrackRecord(x);
   if(!r){unresolved.set(x,'NOT_LOOKED_UP');continue;}
   if(r.status!=='ok'){unresolved.set(x,r.status==='not_found'?'NOT_ON_SPOTIFY':'SPOTIFY_DATA_INVALID');continue;}
   records.set(x,r);const a=r.documents.album,old=albums.get(a.id);
   if(!old)albums.set(a.id,structuredClone(a));
   else{if(ALBUM_CORE.some(k=>JSON.stringify(old[k])!==JSON.stringify(a[k])))albumConflict.add(a.id);if(!old.images?.length&&a.images?.length)old.images=structuredClone(a.images);}
   for(const ar of r.documents.artists)if(!artistNames.has(ar.id))artistNames.set(ar.id,ar.name);
  }
  const artists=new Map();
  for(const [aid,name] of artistNames){const c=await this.catalog.getArtistRecord(aid);artists.set(aid,sanitizeDocument({id:aid,name:c?.status==='ok'?c.name:name,images:c?.status==='ok'?c.images:[]},'artist'));}
  const bundles={};
  for(const [x,r] of records){const t=r.documents.track;
   if(albumConflict.has(t.album)){unresolved.set(x,'ALBUM_DETAILS_DISAGREE');continue;}
   const album=albums.get(t.album),ids2=[...new Set([...t.artists,...album.artists])];
   bundles[x]={track:structuredClone(t),album:structuredClone(album),artists:ids2.map(i=>structuredClone(artists.get(i))),provenance:{source:r.source}};
  }
  return {bundles,unresolved};
 }
 async _plan(job,{skip}){
  let files=await this._historyFiles(job);
  const skipSet=new Set(skip??[]);
  if(skipSet.size)files=files.map(f=>({name:f.name,rows:f.rows.filter(r=>{const m=/^spotify:track:([A-Za-z0-9]{22})$/.exec(r?.spotify_track_uri??'');return !(m&&skipSet.has(m[1]));})}));
  let nearExistingSkipped=0;
  // Filter out incoming rows within V2's 30s duplicate window of an already-existing
  // play in MongoDB BEFORE readHistory() so staging, counts, and verifyPlan() stay exact.
  // Exact timestamp matches (delta === 0) are kept so runImport reports them as alreadyPresent.
  if(typeof this.mongo==='function'&&/^[a-f0-9]{24}$/.test(job.owner??'')){
   try{
    const db=await this.mongo(),owner=new ObjectId(job.owner);
    const existing=await db.collection('infos').find({owner},{projection:{id:1,played_at:1,_id:0}}).toArray();
    if(existing.length){
     const byTrack=new Map();
     for(const x of existing){if(!(x.played_at instanceof Date))continue;let arr=byTrack.get(x.id);if(!arr)byTrack.set(x.id,arr=[]);arr.push(+x.played_at);}
     for(const arr of byTrack.values())arr.sort((a,b)=>a-b);
     files=files.map(f=>({name:f.name,rows:f.rows.filter(r=>{
      const m=/^spotify:track:([A-Za-z0-9]{22})$/.exec(r?.spotify_track_uri??'');
      if(!m)return true;
      const arr=byTrack.get(m[1]);if(!arr)return true;
      const t=typeof r?.ts==='string'?Date.parse(r.ts):NaN;
      if(!Number.isFinite(t))return true;
      let lo=0,hi=arr.length;while(lo<hi){const mid=(lo+hi)>>1;if(arr[mid]<=t-V2_DUPLICATE_WINDOW_MS)lo=mid+1;else hi=mid;}
      for(let i=lo;i<arr.length&&arr[i]<t+V2_DUPLICATE_WINDOW_MS;i++){const d=Math.abs(t-arr[i]);if(d>0&&d<V2_DUPLICATE_WINDOW_MS){nearExistingSkipped++;return false;}}
      return true;
     })}));
    }
   }catch(e){this.log('near-existing filter skipped',e);}
  }
  const h=readHistory(files),ids=[...new Set(h.events.map(e=>e.id))],{bundles,unresolved}=await this._graph(ids);
  const plan=makePlan(h,bundles,{user:job.owner,account:job.account},files.map(f=>({name:f.name,sha256:digest(f.rows)})));
  return {plan,history:h,unresolved,nearExistingSkipped};
 }
 // Unavailable songs are skipped automatically (D59) and listed in the result.
 async prepare(owner,id){
  let job=await this.get(owner,id);if(!['reviewed','analyzed','ready','fetch_blocked','paused'].includes(job.state))throw fail(409,'WRONG_STATE');
  if(job.state==='analyzed'&&job.analysis.toLookUp>0)throw fail(409,'LOOKUP_REQUIRED');
  let {plan,history,unresolved}=await this._plan(job,{});
  const problems=new Map(unresolved);for(const u of plan.unresolved)if(!problems.has(u.event.id))problems.set(u.event.id,'DETAILS_INCOMPLETE');
  const byTrack=new Map();for(const e of history.events){if(!problems.has(e.id))continue;const x=byTrack.get(e.id)??{trackId:e.id,name:e.name,artist:e.artist,album:e.album,plays:0,reason:problems.get(e.id)};x.plays++;byTrack.set(e.id,x);}
  const skipped=[...byTrack.values()].sort((a,b)=>b.plays-a.plays);
  if(skipped.length)({plan}=await this._plan(job,{skip:skipped.map(s=>s.trackId)}));
  job=await this._read(id);
  job.prepared={ready:plan.ready,planDigest:plan.digest,plays:plan.events.length,tracks:Object.keys(plan.graph.tracks).length,albums:Object.keys(plan.graph.albums).length,artists:Object.keys(plan.graph.artists).length,
   albumsWithCover:Object.values(plan.graph.albums).filter(a=>a.images?.length).length,artistsWithPicture:Object.values(plan.graph.artists).filter(a=>a.images?.length).length,
   skipped,skippedTracks:skipped.length,skippedPlays:skipped.reduce((n,s)=>n+s.plays,0),
   errors:plan.errors.length,startupBlockers:plan.compatibility.blockers.length,preparedAt:iso(this.now())};
  job.state='ready';return this._write(job);
 }
 // ---- gated import workflow (D59) ----
 // ready -> [schema check, V2 stopped, full verified backup, import] -> imported
 // imported -> [user restarts V2, post-restart verification] -> verified
 // Recovery: undo (precise) or restore (full backup); both require V2 stopped.
 async _exclusive(fn){if(this.importLock)throw fail(409,'BUSY');this.importLock=true;try{return await fn();}finally{this.importLock=false;}}
 async _requireStopped(){if(!await serverStopped(this.v2Api,this.fetchImpl,this.sleep))throw fail(409,'SERVER_RUNNING');}
 async preflight(owner,id){
  const job=await this.get(owner,id);const db=await this.mongo();
  const schema=await checkSchema(db),running=await serverRunning(this.v2Api,this.fetchImpl);
  return {schema,serverRunning:running,state:job.state};
 }
 // Starts the background run; the page polls the job for progress.
 async startImport(owner,id){
  if(this.importLock)throw fail(409,'BUSY');
  this.importLock=true;let started=false;
  try{
   const job=await this.get(owner,id);if(job.state!=='ready'||!job.prepared?.ready)throw fail(409,'WRONG_STATE');
   const db=await this.mongo(),schema=await checkSchema(db);if(!schema.ok)throw fail(409,schema.code);
   await this._requireStopped();
   job.state='importing';job.phase='backup';delete job.error;job.importStartedAt=iso(this.now());await this._write(job);
   started=true;
   this.running_import=this._run(id).catch(e=>this.log('import run',e)).finally(()=>{this.importLock=false;});
   return job;
  }finally{if(!started)this.importLock=false;}
 }
 async _run(id){
  let job=await this._read(id);
  try{
   const db=await this.mongo();
   const backup=await createBackup(db,this.backupsDir,{now:this.now,onProgress:async p=>{const j=await this._read(id);j.progress=p;await this._write(j);}});
   job=await this._read(id);job.backup={id:backup.id,bytes:backup.bytes,collections:backup.collections};job.phase='import';delete job.progress;await this._write(job);
   await pruneBackups(this.backupsDir,5).catch(()=>{});
   const {plan}=await this._plan(job,{skip:job.prepared.skipped.map(s=>s.trackId)});verifyPlan(plan);
   if(plan.digest!==job.prepared.planDigest)throw fail(409,'PLAN_CHANGED');
   if(!plan.ready)throw fail(409,'NOT_READY');
   const owner_=new ObjectId(job.owner),user=await db.collection('users').findOne({_id:owner_},{projection:{firstListenedAt:1}});
   if(!user)throw fail(409,'USER_NOT_FOUND');
   // Undo journal BEFORE any write: what exists now, so undo removes only our additions.
   const exists=async(col,ids)=>{const out=new Set();for(let i=0;i<ids.length;i+=1000)for(const d of await db.collection(col).find({id:{$in:ids.slice(i,i+1000)}},{projection:{id:1}}).toArray())out.add(d.id);return out;};
   const planned={tracks:Object.keys(plan.graph.tracks),albums:Object.keys(plan.graph.albums),artists:Object.keys(plan.graph.artists)};
   const pre={};for(const c of Object.keys(planned))pre[c]=await exists(c,planned[c]);
   const existingByKey=new Map();
   for(const d of await db.collection('infos').find({owner:owner_},{projection:{_id:1,id:1,played_at:1}}).toArray()){
    if(d.played_at instanceof Date){const k=`${d.id}/${d.played_at.toISOString()}`;if(!existingByKey.has(k))existingByKey.set(k,d._id.toString());}
   }
   const allInfos=[],newInfos=[];
   for(const e of plan.events){
    const existingId=existingByKey.get(`${e.id}/${e.played_at}`);
    if(existingId){allInfos.push(existingId);}
    else{const nid=infoId(plan.target,e).toString();allInfos.push(nid);newInfos.push(nid);}
   }
   const undo={format:1,owner:job.owner,previousFirstListenedAt:user.firstListenedAt??null,allInfos,infos:newInfos,
    metadata:Object.fromEntries(Object.entries(planned).map(([c,ids])=>[c,ids.filter(x=>!pre[c].has(x))]))};
   await atomicJSON(join(this._path(id),'undo.json'),undo);
   await this._requireStopped(); // still isolated right before the first write
   const report=await runImport(db,plan,{write:true,exclusive:true,acceptNearExisting:true,preserveExistingMetadata:true});
   const after=await db.collection('infos').countDocuments({owner:owner_});
   job=await this._read(id);delete job.phase;
   job.importResult={newPlays:undo.infos.length,alreadyPresent:plan.events.length-undo.infos.length,verifiedPlays:report.verifiedEvents,metadataInserted:Object.fromEntries(Object.entries(undo.metadata).map(([c,v])=>[c,v.length])),userPlaysAfter:after,skippedTracks:job.prepared.skippedTracks,skippedPlays:job.prepared.skippedPlays,finishedAt:iso(this.now())};
   job.state='imported';await this._write(job);
  }catch(e){
   job=await this._read(id).catch(()=>job);job.state='failed';job.error={code:e.code??'IMPORT_FAILED',phase:job.phase,message:String(e.message).slice(0,300)};delete job.progress;await this._write(job);
  }
 }
 // After the user starts V2 again: its startup cleanup has run once it answers.
 async verify(owner,id){
  return this._exclusive(async()=>{
   let job=await this.get(owner,id);if(!['imported','verify_failed'].includes(job.state))throw fail(409,'WRONG_STATE');
   if(!await serverRunning(this.v2Api,this.fetchImpl))throw fail(409,'SERVER_NOT_RUNNING');
   const undo=JSON.parse(await readFile(join(this._path(id),'undo.json'),'utf8')),db=await this.mongo(),owner_=new ObjectId(undo.owner);
   const ids=undo.allInfos.map(x=>new ObjectId(x));let present=0;
   for(let i=0;i<ids.length;i+=1000)present+=await db.collection('infos').countDocuments({_id:{$in:ids.slice(i,i+1000)},owner:owner_});
   const user=await db.collection('users').findOne({_id:owner_},{projection:{tracks:1,firstListenedAt:1}});
   const links=new Set((user?.tracks??[]).map(String)),unlinked=undo.allInfos.filter(x=>!links.has(x)).length;
   const missingMeta={};for(const c of ['tracks','albums','artists']){const want=undo.metadata[c]??[];let n=0;for(let i=0;i<want.length;i+=1000)n+=await db.collection(c).countDocuments({id:{$in:want.slice(i,i+1000)}});missingMeta[c]=want.length-n;}
   const first=await db.collection('infos').find({owner:owner_}).sort({played_at:1}).limit(1).next();
   const firstOk=!first||(user?.firstListenedAt&&+user.firstListenedAt<=+first.played_at);
   const checks={playsPresent:present,playsExpected:ids.length,unlinked,missingMetadata:missingMeta,firstListenedAtOk:Boolean(firstOk),schema:(await checkSchema(db)).ok};
   const ok=present===ids.length&&unlinked===0&&Object.values(missingMeta).every(n=>n===0)&&firstOk&&checks.schema;
   job=await this._read(id);job.verification={...checks,ok,checkedAt:iso(this.now())};job.state=ok?'verified':'verify_failed';return this._write(job);
  });
 }
 async undo(owner,id){
  return this._exclusive(async()=>{
   let job=await this.get(owner,id);if(!['imported','verified','verify_failed','failed'].includes(job.state))throw fail(409,'WRONG_STATE');
   let undo;try{undo=JSON.parse(await readFile(join(this._path(id),'undo.json'),'utf8'));}catch{throw fail(409,'NO_UNDO');}
   await this._requireStopped();
   const db=await this.mongo(),owner_=new ObjectId(undo.owner),ids=undo.infos.map(x=>new ObjectId(x));
   let removedPlays=0;
   for(let i=0;i<ids.length;i+=1000){const b=ids.slice(i,i+1000);await db.collection('users').updateOne({_id:owner_},{$pull:{tracks:{$in:b}}});const res=await db.collection('infos').deleteMany({_id:{$in:b},owner:owner_});removedPlays+=res.deletedCount??0;}
   // Remove metadata we inserted only when nothing references it any more.
   let removed={tracks:0,albums:0,artists:0};
   for(const tid of undo.metadata.tracks??[])if(!await db.collection('infos').findOne({id:tid},{projection:{_id:1}})){await db.collection('tracks').deleteOne({id:tid});removed.tracks++;}
   for(const aid of undo.metadata.albums??[])if(!await db.collection('tracks').findOne({album:aid},{projection:{_id:1}})){await db.collection('albums').deleteOne({id:aid});removed.albums++;}
   for(const rid of undo.metadata.artists??[])if(!await db.collection('tracks').findOne({artists:rid},{projection:{_id:1}})&&!await db.collection('albums').findOne({artists:rid},{projection:{_id:1}})){await db.collection('artists').deleteOne({id:rid});removed.artists++;}
   const first=await db.collection('infos').find({owner:owner_}).sort({played_at:1}).limit(1).next();
   await db.collection('users').updateOne({_id:owner_},{$set:{firstListenedAt:first?first.played_at:(undo.previousFirstListenedAt?new Date(undo.previousFirstListenedAt):null)}});
   job=await this._read(id);job.state='undone';delete job.error;job.undoResult={removedPlays,removedMetadata:removed,finishedAt:iso(this.now())};
   await rename(join(this._path(id),'undo.json'),join(this._path(id),'undo-applied.json'));
   return await this._write(job);
  });
 }
 // Full restore of the backup taken right before this job's import.
 async restore(owner,id){
  return this._exclusive(async()=>{
   let job=await this.get(owner,id);if(!job.backup||!['imported','verified','verify_failed','failed'].includes(job.state))throw fail(409,'WRONG_STATE');
   await this._requireStopped();
   const db=await this.mongo(),dir=join(this.backupsDir,job.backup.id);
   const r=await restoreBackup(db,dir);
   job=await this._read(id);job.state='restored';delete job.error;job.restoreResult={backup:job.backup.id,collections:r.collections,finishedAt:iso(this.now())};
   await rename(join(this._path(id),'undo.json'),join(this._path(id),'undo-superseded.json')).catch(()=>{});
   return this._write(job);
  });
 }
 async remove(owner,id){const job=await this.get(owner,id);if(['fetching','importing'].includes(job.state))throw fail(409,'BUSY');if(['imported','verified','verify_failed'].includes(job.state))throw fail(409,'IMPORTED');await rm(this._path(id),{recursive:true,force:true});this.cache.delete(id);}
 // Delete the pre-import database backup once an import is verified (or already undone/restored).
 async deleteBackup(owner,id){
  return this._exclusive(async()=>{
   const job=await this.get(owner,id);
   if(!['verified','undone','restored'].includes(job.state))throw fail(409,'WRONG_STATE');
   const backupId=job.backup?.id;
   if(typeof backupId!=='string'||!/^[A-Za-z0-9._-]+$/.test(backupId)||backupId==='.'||backupId==='..')throw fail(404,'NO_BACKUP');
   await rm(join(this.backupsDir,backupId),{recursive:true,force:true});
   job.backup=null;job.backupDeletedAt=iso(this.now());
   return this._write(job);
  });
 }
}
