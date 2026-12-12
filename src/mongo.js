import { ObjectId, BSON } from 'mongodb';
const { EJSON } = BSON;
import { digest, verifyPlan } from './plan.js';
import { closeTrackPairs } from './history.js';
import { assertLocalWriteDatabase } from './write-policy.js';
import { validateIdentityBinding } from './identity-binding.js';
import { V2IdentityDirectory } from './v2-identity.js';
const key=e=>`${e.id}/${new Date(e.played_at).toISOString()}`;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const snap=x=>EJSON.stringify(x,{relaxed:false});
const core={tracks:['id','name','album','artists','duration_ms','explicit'],albums:['id','name','artists','album_type','release_date','release_date_precision'],artists:['id','name']};
const chunks=function*(items,size=500){for(let i=0;i<items.length;i+=size)yield items.slice(i,i+size);};
export const infoId=(target,e)=>new ObjectId(digest([target.user.toLowerCase(),target.account,e.id,e.played_at]).slice(0,24));
function expectedInfo(plan,e,user){return {...e,owner:user._id,account:plan.target.account,played_at:new Date(e.played_at),...(user.settings?.blacklistedArtists?.includes(e.primaryArtistId)?{blacklistedBy:['artist']}:{})};}
function assertInfo(actual,expected,preserveExistingMetadata=false){const fields=preserveExistingMetadata?['id','account']:['id','albumId','primaryArtistId','artistIds','durationMs','account','blacklistedBy'];for(const f of fields)if(!same(actual[f],expected[f]))throw Error(`existing Infos conflict: ${key(expected)} ${f}`);}
async function inspect(db,plan,{preserveExistingMetadata=false}={}){
 const owner=new ObjectId(plan.target.user);
 const user=await db.collection('users').findOne({_id:owner},{projection:{passwordHash:0}});
 if(!user)throw Error('target user not found');
 if(!Array.isArray(user.tracks)||user.tracks.some(x=>!(x instanceof ObjectId)))throw Error('invalid users.tracks');
 if(user.firstListenedAt!=null && !(user.firstListenedAt instanceof Date))throw Error('invalid firstListenedAt');
 const account=await db.collection('spotifyaccounts').findOne({owner,spotifyId:plan.target.account},{projection:{owner:1,spotifyId:1,status:1}});
 if(!account)throw Error('account does not belong to target user');
 const metadata={},snapshots=[];
 for(const collection of Object.keys(core)){
  const docs=Object.values(plan.graph[collection]),stored=[];
  for(const batch of chunks(docs))stored.push(...await db.collection(collection).find({id:{$in:batch.map(x=>x.id)}}).toArray());
  metadata[collection]=new Map();
  for(const d of stored){if(metadata[collection].has(d.id))throw Error(`duplicate ${collection} id`);metadata[collection].set(d.id,d);snapshots.push({collection,selector:{_id:d._id},value:snap(d)});}
  if(!preserveExistingMetadata)for(const d of docs){const old=metadata[collection].get(d.id);if(old)for(const f of core[collection])if(!same(old[f],d[f]))throw Error(`existing ${collection} conflict: ${d.id} ${f}`);}
 }
 const infos=await db.collection('infos').find({owner}).toArray(),byKey=new Map(),byTrack=new Map();
 for(const i of infos){
  if(!(i.played_at instanceof Date))throw Error('invalid existing Infos timestamp');
  const k=key(i);if(!byKey.has(k))byKey.set(k,[]);byKey.get(k).push(i);
  if(!byTrack.has(i.id))byTrack.set(i.id,[]);byTrack.get(i.id).push(i);
 }
 for(const values of byTrack.values())values.sort((a,b)=>a.played_at-b.played_at);
 const prepared=[],near=[],plannedKeys=new Set(plan.events.map(key));
 const ownIds=new Set(infos.map(i=>i._id.toString())),linkedIds=new Set(user.tracks.map(id=>id.toString()));
 if(!preserveExistingMetadata){
  if(linkedIds.size!==user.tracks.length||user.tracks.some(id=>!ownIds.has(id.toString())))throw Error('users.tracks contains duplicate, dangling or foreign user reference');
  for(const info of infos)if(!linkedIds.has(info._id.toString())&&!plannedKeys.has(key(info)))throw Error('unlinked existing Infos outside plan require review');
 }
 for(const e of plan.events){
  const expected=expectedInfo(plan,e,user),matches=byKey.get(key(e))??[];
  if(!preserveExistingMetadata&&matches.length>1)throw Error(`multiple exact existing listens: ${key(e)}`);
  if(matches.length){assertInfo(matches[0],expected,preserveExistingMetadata);snapshots.push({collection:'infos',selector:{_id:matches[0]._id},value:snap(matches[0])});}
  const candidates=byTrack.get(e.id)??[],time=+expected.played_at;
  // Binary-search the beginning of the ambiguity window.
  let lo=0,hi=candidates.length;while(lo<hi){const m=(lo+hi)>>1;if(+candidates[m].played_at<=time-60000)lo=m+1;else hi=m;}
  for(let j=lo;j<candidates.length && +candidates[j].played_at<time+60000;j++){
   const old=candidates[j];if(!plannedKeys.has(key(old)))near.push({incoming:key(e),existingId:old._id.toString(),existing:key(old),deltaMs:Math.abs(time-old.played_at),account:old.account??null});
  }
  prepared.push({...expected,_id:matches[0]?._id??infoId(plan.target,e)});
 }
 // Stable ID collisions (including documents belonging to another user) block.
 for(const batch of chunks(prepared)){
  const found=await db.collection('infos').find({_id:{$in:batch.map(x=>x._id)}}).toArray();
  const expect=new Map(batch.map(x=>[x._id.toString(),x]));
  for(const old of found){const e=expect.get(old._id.toString());if(!old.owner.equals(owner)||key(old)!==key(e))throw Error('deterministic Infos ID collision');assertInfo(old,e,preserveExistingMetadata);}
 }
 const proposedLinks=[...user.tracks,...prepared.filter(i=>!linkedIds.has(i._id.toString())).map(i=>i._id)];
 // Measure the complete stored document server-side without reading secret fields.
 const size=await db.collection('users').aggregate([{$match:{_id:owner}},{$project:{_id:0,bytes:{$bsonSize:'$$ROOT'}}}]).next();
 if(!Number.isSafeInteger(size?.bytes))throw Error('cannot establish complete user document size');
 const estimatedUserBytes=size.bytes+BSON.calculateObjectSize({...user,tracks:proposedLinks,firstListenedAt:user.firstListenedAt??new Date(0)})-BSON.calculateObjectSize(user);
 if(estimatedUserBytes>=15*1024*1024)throw Error('projected user document exceeds conservative 15MiB limit; unsafe writes blocked');
 const visible=infos.filter(x=>!Object.hasOwn(x,'blacklistedBy'));
 // Read-only internal additions for the operational impact preview: the
 // projected account identity, the projected user-document size, the prepared
 // listens that are not already present, and the firstListenedAt the actual
 // post-import first-listen query would produce (minimum over every existing
 // owner Infos timestamp, every prepared timestamp and the current stored
 // field, which may be stale). runImport behavior is unchanged.
 const newPrepared=prepared.filter(x=>!byKey.has(key(x)));
 let expectedFirst=user.firstListenedAt??null,minMs=null;
 for(const x of infos)if(minMs===null||+x.played_at<minMs)minMs=+x.played_at;
 for(const x of prepared)if(minMs===null||+x.played_at<minMs)minMs=+x.played_at;
 if(minMs!==null&&(expectedFirst===null||minMs<+expectedFirst))expectedFirst=new Date(minMs);
 return {user,projectedAccount:account,metadata,snapshots,prepared,newPrepared,near,estimatedUserBytes,expectedFirstListenedAt:expectedFirst,report:{user:owner.toString(),account:plan.target.account,totalInfos:infos.length,visibleInfos:visible.length,catalogDurationMs:visible.reduce((s,x)=>s+(x.durationMs??0),0),linkedInfos:user.tracks.length,firstListenedAt:user.firstListenedAt??null,alreadyPresent:prepared.filter(x=>byKey.has(key(x))).length,newInfos:newPrepared.length,nearExisting:near}};
 }
export async function runImport(db,plan,{write=false,exclusive=false,acceptNearExisting=false,preserveExistingMetadata=false,afterPhase=async()=>{},onReport=async()=>{}}={}){
 verifyPlan(plan);
 if(write)assertLocalWriteDatabase(db);
 if(!plan.ready || plan.errors.length || plan.unresolved.length || plan.events.length!==plan.summary.eligible)throw Error('incomplete plan; writes and successful validation refused');
 const pre=await inspect(db,plan,{preserveExistingMetadata});
 const startupRisk=[...closeTrackPairs(plan.events).filter(x=>x.startupRisk),...pre.near.filter(x=>x.deltaMs<30000)];
 const report={status:'dry-run',planDigest:plan.digest,before:pre.report,startupRisk,writeBlockers:[...(!exclusive?['exclusive writer/backup assertion required']:[]),...(pre.near.length&&!acceptNearExisting?['near existing listens require review']:[]),...(startupRisk.length?['V2 startup cleanup unsafe writes blocked: same track under 30s; review retained staging']:[])]};
 await onReport(report);
 if(!write)return report;
 if(report.writeBlockers.length)throw Error(report.writeBlockers.join('; '));
 // Every preflight conflict is resolved before the first mutation. No destructive operations.
 for(const collection of ['artists','albums','tracks'])for(const batch of chunks(Object.values(plan.graph[collection])))if(batch.length)await db.collection(collection).bulkWrite(batch.map(d=>({updateOne:{filter:{id:d.id},update:{$setOnInsert:d},upsert:true}})),{ordered:true});
 await afterPhase('metadata');
 for(const batch of chunks(pre.prepared))if(batch.length)await db.collection('infos').bulkWrite(batch.map(d=>({updateOne:{filter:{_id:d._id},update:{$setOnInsert:d},upsert:true}})),{ordered:true});
 await afterPhase('infos');
 const existingLinks=new Set(pre.user.tracks.map(id=>id.toString()));
 const missingLinks=pre.prepared.map(x=>x._id).filter(id=>!existingLinks.has(id.toString()));
 for(const batch of chunks(missingLinks,5000))if(batch.length)await db.collection('users').updateOne({_id:pre.user._id},[{$set:{tracks:{$concatArrays:['$tracks',{$setDifference:[{$literal:batch},'$tracks']}]}}}]);
 const first=await db.collection('infos').find({owner:pre.user._id}).sort({played_at:1}).limit(1).next();
 if(first){await db.collection('users').updateOne({_id:pre.user._id,firstListenedAt:null},{$set:{firstListenedAt:first.played_at}});await db.collection('users').updateOne({_id:pre.user._id},{$min:{firstListenedAt:first.played_at}});}
 await afterPhase('links');
 const post=await inspect(db,plan,{preserveExistingMetadata}),links=new Set(post.user.tracks.map(x=>x.toString()));
 for(const e of post.prepared)if(!links.has(e._id.toString()))throw Error('post verification: missing users.tracks link');
 if(post.report.newInfos!==0)throw Error('post verification: missing listens');
 if(first && +post.user.firstListenedAt>+first.played_at)throw Error('post verification: firstListenedAt');
 const postSnapshots=new Map(post.snapshots.map(saved=>[`${saved.collection}/${saved.selector._id}`,saved.value]));
 for(const saved of pre.snapshots)if(postSnapshots.get(`${saved.collection}/${saved.selector._id}`)!==saved.value)throw Error(`post verification: existing ${saved.collection} modified`);
 // All inserted metadata and references were re-read by inspect; require presence too.
 for(const collection of Object.keys(core))for(const id of Object.keys(plan.graph[collection]))if(!post.metadata[collection].has(id))throw Error('post verification: missing metadata');
 const done={...report,status:'complete',after:post.report,verifiedEvents:post.prepared.length};await onReport(done);return done;
}

// D-milestone: fixture-only, read-only operational impact preview.
//
// Serializes the existing module-private inspect() preflight into a
// deterministic, digest-bound before/after manifest. It never mutates, never
// constructs a database connection, never adds an HTTP/UI endpoint and never
// grants a write path: the only permitted target is the isolated loopback test
// fixture, enforced with the actual existing assertLocalWriteDatabase guard
// (which validates the real connected client, not a declared URI) before any
// database read. No backup, isolation or production-approval property is
// claimed by the manifest; the evidence scope is the touched/preexisting
// snapshots only, not the full database and not a concurrency-consistent point
// in time.
const PREVIEW_CODE='OPERATIONAL_PREVIEW_REFUSED';
const refusal=reason=>Object.assign(new Error(`operational preview refused (${reason})`),{code:PREVIEW_CODE,reason});
export async function buildOperationalPreview(db,planInput,{principal,identityBinding,sourceDigest,identityDirectory}={}){
 // Every caller-controlled input is captured synchronously before the first
 // await: the ENTIRE plan is structured-cloned up front (digest-verified below)
 // and only the captured clone is used after any await, so a caller mutating
 // the original plan object (graph, events, target) while a directory
 // resolution is pending can never change what this call verifies, inspects or
 // reports under the captured digest. The binding is captured as a structured
 // clone of its validated plain-JSON shape and re-validated after the awaits.
 // Clone failures are sanitized to the same fixed-vocabulary refusals.
 let plan;
 try{plan=structuredClone(planInput);}catch{throw refusal('plan');}
 const planDigest=plan?.digest;
 const targetUser=plan?.target?.user,targetAccount=plan?.target?.account;
 try{assertLocalWriteDatabase(db);}catch{throw refusal('fixture-target');}
 try{verifyPlan(plan);}catch{throw refusal('plan');}
 if(!plan.ready || plan.errors.length || plan.unresolved.length || plan.events.length!==plan.summary.eligible)throw refusal('incomplete-plan');
 try{validateIdentityBinding(identityBinding,{principal,sourceDigest,target:{user:targetUser,account:targetAccount},sourceAccount:targetAccount});}catch{throw refusal('identity-binding');}
 let binding;
 try{binding=structuredClone(identityBinding);}catch{throw refusal('identity-binding');}
 if(!(identityDirectory instanceof V2IdentityDirectory))throw refusal('identity-resolution');
 const checkResolution=resolved=>{
  for(const k of ['user','account','accountId','mappingRevision','authorizationRevision'])if(resolved?.[k]!==binding.selection[k])throw refusal('identity-resolution');
  if(resolved.user!==targetUser||resolved.account!==targetAccount)throw refusal('identity-resolution');
  return resolved;
 };
 const freshResolve=async()=>{
  try{return checkResolution(await identityDirectory.resolve(principal,binding.selection));}
  catch(e){if(e&&e.code===PREVIEW_CODE)throw e;throw refusal('identity-resolution');}
 };
 const resolved=await freshResolve();
 // Single reuse of the existing read-only preflight; every failure is mapped
 // to a fixed-vocabulary refusal that never echoes raw driver text or
 // identifiers (inspect's conflict messages quote existing keys/ids).
 let pre;
 try{pre=await inspect(db,plan);}catch{throw refusal('existing-state');}
 // Fresh grant resolution and the exact same binding, re-validated before return.
 const resolvedAgain=await freshResolve();
 try{validateIdentityBinding(binding,{principal,sourceDigest,target:{user:targetUser,account:targetAccount},sourceAccount:targetAccount});}catch{throw refusal('identity-binding');}
 if(!same(resolved,resolvedAgain))throw refusal('identity-resolution');
 // The freshly resolved directory target alone does not validate the account
 // document this call actually inspected: require the exact binding account
 // document _id, owner and Spotify ID on the inspected projection.
 if(pre.projectedAccount?._id?.toString?.()!==binding.selection.accountId||pre.projectedAccount?.owner?.toString?.()!==targetUser||pre.projectedAccount?.spotifyId!==targetAccount)throw refusal('identity-binding');
 // After-counts follow the actual runImport write semantics: only new prepared
 // listens are added, catalog duration sums new visible listens only, links
 // count every prepared listen missing from users.tracks (including an
 // already-present but unlinked exact match), and firstListenedAt is the
 // minimum the post-import first-listen query would produce.
 const linked=new Set(pre.user.tracks.map(x=>x.toString()));
 const newUserLinks=pre.prepared.filter(x=>!linked.has(x._id.toString())).length;
 const newVisible=pre.newPrepared.filter(x=>!Object.hasOwn(x,'blacklistedBy'));
 const iso=d=>d instanceof Date?d.toISOString():null;
 const before={totalInfos:pre.report.totalInfos,visibleInfos:pre.report.visibleInfos,catalogDurationMs:pre.report.catalogDurationMs,linkedInfos:pre.report.linkedInfos,firstListenedAt:iso(pre.user.firstListenedAt)};
 const after={totalInfos:before.totalInfos+pre.newPrepared.length,visibleInfos:before.visibleInfos+newVisible.length,catalogDurationMs:before.catalogDurationMs+newVisible.reduce((s,x)=>s+(x.durationMs??0),0),linkedInfos:before.linkedInfos+newUserLinks,firstListenedAt:iso(pre.expectedFirstListenedAt)};
 const metadataInserts={};
 for(const collection of ['artists','albums','tracks'])metadataInserts[collection]=Object.keys(plan.graph[collection]).filter(x=>!pre.metadata[collection].has(x)).length;
 const startupRisk=closeTrackPairs(plan.events).filter(x=>x.startupRisk).length+pre.near.filter(x=>x.deltaMs<30000).length;
 const blockers=['BACKUP_NOT_VERIFIED','EXCLUSIVE_WRITER_NOT_ESTABLISHED','PRODUCTION_WRITES_DISABLED'];
 if(pre.near.length)blockers.push('NEAR_EXISTING_REVIEW');
 if(startupRisk)blockers.push('V2_STARTUP_CLEANUP_RISK');
 // Evidence is derived only from the inspected existing metadata and exact
 // Infos snapshots plus the projected user and account identity, hashed as
 // canonical BSON EJSON; raw documents, credentials and source rows never
 // enter the manifest.
 const existingEvidence=[
  ...pre.snapshots.map(x=>({collection:x.collection,id:x.selector._id.toString(),digest:digest(x.value)})),
  {collection:'users',id:pre.user._id.toString(),digest:digest(snap(pre.user))},
  {collection:'spotifyaccounts',id:pre.projectedAccount._id.toString(),digest:digest(snap(pre.projectedAccount))},
 ].sort((a,b)=>a.collection<b.collection?-1:a.collection>b.collection?1:a.id<b.id?-1:a.id>b.id?1:0);
 const body={format:1,kind:'operational-preview',mode:'disposable-fixture-only',planDigest,sourceDigest,identityBindingDigest:binding.digest,target:{user:targetUser,account:targetAccount,accountId:resolvedAgain.accountId},before,after,impact:{newInfos:pre.report.newInfos,alreadyPresent:pre.report.alreadyPresent,newUserLinks,metadataInserts,estimatedUserBytesAfter:pre.estimatedUserBytes},holds:{nearExisting:pre.near.length,startupRisk},existingEvidence,blockers,productionWritesEnabled:false,verifiedForActualImport:0,writeExecutionAvailable:false};
 return {...body,digest:digest(body)};
}
