// Full-database backup and restore for the gated import workflow (D59).
// Format per collection: gzip of canonical-EJSON lines sorted by _id, plus index specs.
// A backup is accepted only when (1) the written files re-read to the manifest digest
// and (2) a second pass over the live database yields the same digest, which proves
// nothing changed while it was taken (the V2 server is stopped at that point).
import {createReadStream,createWriteStream} from 'node:fs';
import {mkdir,readFile,writeFile,rename,readdir,rm,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {createGzip,createGunzip} from 'node:zlib';
import {createHash} from 'node:crypto';
import {createInterface} from 'node:readline';
import {pipeline} from 'node:stream/promises';
import {Readable} from 'node:stream';
import {BSON} from 'mongodb';
const {EJSON}=BSON;
const fail=(code,extra={})=>Object.assign(Error(code),{code,...extra});
const line=doc=>EJSON.stringify(doc,{relaxed:false});
const safeColl=n=>/^[A-Za-z0-9_.-]{1,100}$/.test(n)&&!n.startsWith('system.');

async function collections(db){return (await db.listCollections({},{nameOnly:true}).toArray()).map(c=>c.name).filter(safeColl).sort();}
// Digest + count of a live collection in _id order.
async function liveDigest(db,name){const h=createHash('sha256');let count=0;for await(const d of db.collection(name).find({}).sort({_id:1})){h.update(line(d));h.update('\n');count++;}return {count,sha256:h.digest('hex')};}
async function fileDigest(path){const h=createHash('sha256');let count=0;const rl=createInterface({input:createReadStream(path).pipe(createGunzip()),crlfDelay:Infinity});for await(const l of rl){if(!l)continue;h.update(l);h.update('\n');count++;}return {count,sha256:h.digest('hex')};}

export async function createBackup(db,root,{now=()=>Date.now(),onProgress=()=>{}}={}){
 const id=new Date(now()).toISOString().replace(/[:.]/g,'-'),dir=join(root,id),tmp=dir+'.partial';
 await mkdir(tmp,{recursive:true,mode:0o700});
 const manifest={format:1,kind:'your-spotify-full-backup',database:db.databaseName,createdAt:new Date(now()).toISOString(),collections:[]};
 const names=await collections(db);
 for(const [i,name] of names.entries()){
  onProgress({phase:'backup',collection:name,index:i,total:names.length});
  const h=createHash('sha256');let count=0;
  async function* lines(){for await(const d of db.collection(name).find({}).sort({_id:1})){const s=line(d);h.update(s);h.update('\n');count++;yield s+'\n';}}
  await pipeline(Readable.from(lines()),createGzip(),createWriteStream(join(tmp,name+'.ejsonl.gz'),{mode:0o600}));
  const indexes=(await db.collection(name).listIndexes().toArray()).filter(x=>x.name!=='_id_').map(({v,ns,...spec})=>spec);
  manifest.collections.push({name,count,sha256:h.digest('hex'),indexes});
 }
 await writeFile(join(tmp,'manifest.json'),JSON.stringify(manifest,null,1),{mode:0o600});
 // Verification 1: files re-read to the manifest. Verification 2: database unchanged.
 for(const c of manifest.collections){
  onProgress({phase:'verify',collection:c.name});
  const f=await fileDigest(join(tmp,c.name+'.ejsonl.gz'));if(f.count!==c.count||f.sha256!==c.sha256)throw fail('BACKUP_FILE_MISMATCH',{collection:c.name});
  const l=await liveDigest(db,c.name);if(l.count!==c.count||l.sha256!==c.sha256)throw fail('DATABASE_CHANGED_DURING_BACKUP',{collection:c.name});
 }
 if((await collections(db)).join()!==names.join())throw fail('DATABASE_CHANGED_DURING_BACKUP');
 await rename(tmp,dir);
 const bytes=(await Promise.all((await readdir(dir)).map(f=>stat(join(dir,f)).then(s=>s.size)))).reduce((a,b)=>a+b,0);
 return {id,dir,bytes,collections:manifest.collections.map(c=>({name:c.name,count:c.count}))};
}
export async function readManifest(dir){const m=JSON.parse(await readFile(join(dir,'manifest.json'),'utf8'));if(m.format!==1||m.kind!=='your-spotify-full-backup'||!Array.isArray(m.collections))throw fail('BACKUP_INVALID');for(const c of m.collections)if(!safeColl(c.name))throw fail('BACKUP_INVALID');return m;}
// Restore every backed-up collection to its exact backed-up content, then verify.
export async function restoreBackup(db,dir,{onProgress=()=>{}}={}){
 const m=await readManifest(dir);if(m.database!==db.databaseName)throw fail('BACKUP_OTHER_DATABASE');
 for(const c of m.collections){const f=await fileDigest(join(dir,c.name+'.ejsonl.gz'));if(f.count!==c.count||f.sha256!==c.sha256)throw fail('BACKUP_FILE_MISMATCH',{collection:c.name});}
 // Exact restore: collections created after the backup did not exist then; drop them.
 const kept=new Set(m.collections.map(c=>c.name));
 for(const name of await collections(db))if(!kept.has(name)){onProgress({phase:'restore',collection:name,drop:true});await db.collection(name).drop();}
 for(const [i,c] of m.collections.entries()){
  onProgress({phase:'restore',collection:c.name,index:i,total:m.collections.length});
  const col=db.collection(c.name);await col.deleteMany({});
  let batch=[];const rl=createInterface({input:createReadStream(join(dir,c.name+'.ejsonl.gz')).pipe(createGunzip()),crlfDelay:Infinity});
  for await(const l of rl){if(!l)continue;batch.push(EJSON.parse(l,{relaxed:false}));if(batch.length>=1000){await col.insertMany(batch,{ordered:true});batch=[];}}
  if(batch.length)await col.insertMany(batch,{ordered:true});
  const existing=new Set((await col.listIndexes().toArray().catch(()=>[])).map(x=>x.name));
  for(const {key,name,...opts} of c.indexes)if(!existing.has(name))await col.createIndex(key,{name,...opts});
 }
 for(const c of m.collections){const l=await liveDigest(db,c.name);if(l.count!==c.count||l.sha256!==c.sha256)throw fail('RESTORE_VERIFY_FAILED',{collection:c.name});}
 if((await collections(db)).some(n=>!kept.has(n)))throw fail('RESTORE_VERIFY_FAILED');
 return {collections:m.collections.map(c=>({name:c.name,count:c.count}))};
}
export async function listBackups(root){try{return (await readdir(root)).filter(n=>!n.endsWith('.partial')).sort().reverse();}catch{return [];}}
export async function pruneBackups(root,keep=5){const all=await listBackups(root);for(const n of all.slice(keep))await rm(join(root,n),{recursive:true,force:true});for(const n of (await readdir(root).catch(()=>[])).filter(n=>n.endsWith('.partial')))await rm(join(root,n),{recursive:true,force:true});}
