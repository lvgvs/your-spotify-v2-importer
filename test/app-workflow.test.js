import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {MongoClient,ObjectId} from 'mongodb';
import {Catalog} from '../src/app/catalog.js';
import {Jobs} from '../src/app/jobs.js';
import {createApp} from '../src/app/server.js';
import {createBackup,restoreBackup} from '../src/app/backup.js';
import {PINNED_MIGRATIONS,checkSchema} from '../src/app/v2-guard.js';

const mongoTests=process.env.YSV2_TEST_MONGO!=='1';
const id=c=>c.repeat(22);
const T1=id('A'),T2=id('B'),T3=id('C'),AL=id('L'),AR=id('R'),AR2=id('S');
const rawTrack=(tid,{artists=[AR]}={})=>({id:tid,uri:'spotify:track:'+tid,type:'track',name:'Song '+tid[0],duration_ms:200000,explicit:false,disc_number:1,track_number:1,is_local:false,preview_url:null,
 artists:artists.map(a=>({id:a,uri:'spotify:artist:'+a,name:'Artist '+a[0]})),
 album:{id:AL,uri:'spotify:album:'+AL,type:'album',name:'Album',album_type:'album',release_date:'2020-05-01',release_date_precision:'day',images:[{url:'https://i.scdn.co/image/x',width:640,height:640}],artists:[{id:AR,uri:'spotify:artist:'+AR,name:'Artist R'}]}});
const spotify=tracks=>async url=>{
 if(String(url).startsWith('https://accounts.spotify.com/'))return new Response(JSON.stringify({access_token:'tok',expires_in:3600}),{status:200});
 const m=/\/v1\/(tracks|artists)\/([A-Za-z0-9]{22})$/.exec(url);
 if(m[1]==='artists')return new Response(JSON.stringify({id:m[2],name:'Artist '+m[2][0],images:[{url:'https://i.scdn.co/image/a',width:300,height:300}]}),{status:200});
 return tracks[m[2]]?new Response(JSON.stringify(tracks[m[2]]),{status:200}):new Response('{}',{status:404});
};
const scratch=async t=>{const d=await mkdtemp(join(process.env.TMPDIR??'/tmp','app-'));t.after(()=>rm(d,{recursive:true,force:true}));return d;};
const creds=async()=>({clientId:'a'.repeat(32),clientSecret:'b'.repeat(32)});
const row=(ts,tid,ms=200000)=>({ts,ms_played:ms,spotify_track_uri:'spotify:track:'+tid,master_metadata_track_name:'Song',master_metadata_album_artist_name:'Artist',master_metadata_album_album_name:'Album',platform:'x',ip_addr:'1.2.3.4'});
const ROWS=[row('2021-01-01T10:00:00Z',T1),row('2021-01-01T10:00:10Z',T1),row('2021-01-02T10:00:00Z',T1,10000),row('2021-01-03T10:00:00Z',T2),row('2021-01-04T10:00:00Z',T3),{ts:'2021-01-05T10:00:00Z',ms_played:50000,spotify_track_uri:null,episode_name:'Pod'}];
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;for(;;){const v=await fn();if(v)return v;if(Date.now()>end)throw Error('timeout');await new Promise(r=>setTimeout(r,20));}};

async function fixtureDb(t,name){
 const client=await new MongoClient('mongodb://127.0.0.1:27028').connect(),db=client.db(name);
 t.after(async()=>{await db.dropDatabase();await client.close();});
 await db.collection('migrations').insertOne({lastRun:PINNED_MIGRATIONS.at(-1),migrations:PINNED_MIGRATIONS.map(title=>({title}))});
 const owner=new ObjectId();await db.collection('users').insertOne({_id:owner,username:'u',tracks:[],firstListenedAt:null,settings:{}});
 await db.collection('spotifyaccounts').insertOne({owner,spotifyId:'acct',status:'untracked'});
 const other=new ObjectId();await db.collection('users').insertOne({_id:other,username:'other',tracks:[],firstListenedAt:null,settings:{}});
 await db.collection('infos').createIndex({owner:1,played_at:-1},{name:'owner_played'});
 return {db,owner};
}
function v2Switch(){const s={up:true};s.fetch=async()=>{if(!s.up)throw new TypeError('fetch failed');return new Response('{}',{status:200});};return s;}

test('schema guard accepts exactly the pinned V2 migrations',{skip:mongoTests},async t=>{
 const {db}=await fixtureDb(t,'ysv2_importer_test_schema_'+process.pid);
 assert.deepEqual(await checkSchema(db),{ok:true,lastRun:PINNED_MIGRATIONS.at(-1)});
 await db.collection('migrations').updateOne({},{$push:{migrations:{title:'1900000000000-future.js'}}});
 assert.equal((await checkSchema(db)).code,'SCHEMA_NEWER');
});
test('backup: verified full dump and exact restore (data, indexes); tampering refused',{skip:mongoTests},async t=>{
 const dir=await scratch(t),{db,owner}=await fixtureDb(t,'ysv2_importer_test_backup_'+process.pid);
 await db.collection('infos').insertMany([{owner,id:T1,played_at:new Date('2021-01-01Z'),durationMs:5},{owner,id:T2,played_at:new Date('2021-01-02Z'),durationMs:6}]);
 const b=await createBackup(db,dir);assert.equal(b.collections.find(c=>c.name==='infos').count,2);
 await db.collection('infos').insertOne({owner,id:T3,played_at:new Date()});await db.collection('users').deleteOne({_id:owner});await db.collection('infos').dropIndex('owner_played');
 await restoreBackup(db,b.dir);
 assert.equal(await db.collection('infos').countDocuments(),2);assert(await db.collection('users').findOne({_id:owner}));
 assert((await db.collection('infos').listIndexes().toArray()).some(i=>i.name==='owner_played'));
 const {writeFile,readFile}=await import('node:fs/promises');const m=join(b.dir,'manifest.json'),man=JSON.parse(await readFile(m,'utf8'));
 man.collections.find(c=>c.name==='infos').count=3;await writeFile(m,JSON.stringify(man));
 await assert.rejects(restoreBackup(db,b.dir),e=>e.code==='BACKUP_FILE_MISMATCH');
});
test('workflow: auto-skip, gated import (schema, V2 stopped, backup), restart verification, undo, restore',{skip:mongoTests},async t=>{
 const dir=await scratch(t),{db,owner}=await fixtureDb(t,'ysv2_importer_test_flow_'+process.pid),v2=v2Switch(),o=owner.toString();
 const catalog=await Catalog.open({dir:join(dir,'catalog'),fetchImpl:spotify({[T1]:rawTrack(T1,{artists:[AR,AR2]}),[T2]:rawTrack(T2)}),credentials:creds,paceMs:0});
 const jobs=await Jobs.open({dir:join(dir,'jobs'),backupsDir:join(dir,'backups'),catalog,mongo:async()=>db,v2Api:'http://v2',fetchImpl:v2.fetch,sleep:async()=>{}});
 let job=await jobs.create({owner:o,username:'u',account:'acct'});
 await jobs.addFile('*',job.id,'Streaming_History_Audio_2021.json',Buffer.from(JSON.stringify(ROWS)));
 job=await jobs.analyze('*',job.id);assert.equal(job.analysis.musicPlays,3);assert.equal(job.analysis.duplicates.within30s,1);
 await jobs.startFetch('*',job.id);job=await until(async()=>{const j=await jobs.get('*',job.id);return j.state==='ready'&&j;});
 // D59: unavailable songs are skipped automatically and listed.
 assert.equal(job.prepared.ready,true);assert.equal(job.prepared.plays,2);assert.equal(job.prepared.skippedTracks,1);assert.equal(job.prepared.skipped[0].reason,'NOT_ON_SPOTIFY');assert.equal(job.prepared.skippedPlays,1);
 // Gate: V2 server must be stopped.
 await assert.rejects(jobs.startImport('*',job.id),e=>e.code==='SERVER_RUNNING');
 v2.up=false;await jobs.startImport('*',job.id);
 job=await until(async()=>{const j=await jobs.get('*',job.id);return ['imported','failed'].includes(j.state)&&j;});
 assert.equal(job.state,'imported',JSON.stringify(job.error));assert.equal(job.importResult.newPlays,2);assert.equal(job.importResult.skippedPlays,1);assert.equal((await readdir(join(dir,'backups'))).length,1);
 assert.equal(job.backup.collections.find(c=>c.name==='infos').count,0,'backup taken before writes');
 // Verification requires V2 running again.
 await assert.rejects(jobs.verify('*',job.id),e=>e.code==='SERVER_NOT_RUNNING');
 v2.up=true;job=await jobs.verify('*',job.id);assert.equal(job.state,'verified');assert.equal(job.verification.playsPresent,2);
 // Simulated post-restart deletion is detected.
 await db.collection('infos').deleteOne({owner,id:T2});job.state='imported';await jobs._write(job);
 job=await jobs.verify('*',job.id);assert.equal(job.state,'verify_failed');assert.equal(job.verification.playsPresent,1);
 // Recovery requires V2 stopped; restore returns the exact pre-import database.
 await assert.rejects(jobs.restore('*',job.id),e=>e.code==='SERVER_RUNNING');
 v2.up=false;job=await jobs.restore('*',job.id);assert.equal(job.state,'restored');
 assert.equal(await db.collection('infos').countDocuments(),0);assert.equal(await db.collection('tracks').countDocuments(),0);assert.equal((await db.collection('users').findOne({_id:owner})).tracks.length,0);
 // A second job imports again, then Undo removes exactly its additions.
 let j2=await jobs.create({owner:o,username:'u',account:'acct'});await jobs.addFile('*',j2.id,'again.json',Buffer.from(JSON.stringify(ROWS)));await jobs.analyze('*',j2.id);await jobs.prepare('*',j2.id);
 await jobs.startImport('*',j2.id);j2=await until(async()=>{const j=await jobs.get('*',j2.id);return j.state==='imported'&&j;});
 v2.up=true;await assert.rejects(jobs.undo('*',j2.id),e=>e.code==='SERVER_RUNNING');
 v2.up=false;j2=await jobs.undo('*',j2.id);assert.equal(j2.state,'undone');assert.equal(j2.undoResult.removedPlays,2);assert.equal(await db.collection('infos').countDocuments(),0);
});
test('workflow: interrupted import is reported on restart, never silently retried',async t=>{
 const dir=await scratch(t),catalog=await Catalog.open({dir:join(dir,'catalog'),credentials:creds,paceMs:0});
 let jobs=await Jobs.open({dir:join(dir,'jobs'),catalog,mongo:async()=>{throw Error('no db');}});
 const job=await jobs.create({owner:'a'.repeat(24),username:'u',account:'acct'});job.state='importing';await jobs._write(job);
 jobs=await Jobs.open({dir:join(dir,'jobs'),catalog,mongo:async()=>{throw Error('no db');}});
 const j=await jobs.get('*',job.id);assert.equal(j.state,'failed');assert.equal(j.error.code,'INTERRUPTED_IMPORT');
});
test('server: no login; users from the V2 database; CSRF header; account must belong to the user',{skip:mongoTests},async t=>{
 const dir=await scratch(t),{db,owner}=await fixtureDb(t,'ysv2_importer_test_srv_'+process.pid);
 const catalog=await Catalog.open({dir:join(dir,'catalog'),credentials:creds,paceMs:0});
 const jobs=await Jobs.open({dir:join(dir,'jobs'),catalog,mongo:async()=>db});
 const server=createApp({jobs,catalog,mongo:async()=>db,settingsDir:join(dir,'settings'),webDir:new URL('../web/app/',import.meta.url).pathname,v2PublicUrl:'http://v2web'});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
 const base=`http://127.0.0.1:${server.address().port}`;
 const call=(m,p,body,csrf=true)=>fetch(base+p,{method:m,headers:{...(csrf?{'x-importer':'1'}:{}),'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
 assert.equal((await fetch(base+'/')).status,200);
 const users=await (await call('GET','/api/users')).json();
 assert.deepEqual(users.map(u=>u.username),['other','u']);assert.deepEqual(users.find(u=>u.username==='u').accounts.map(a=>a.spotifyId),['acct']);
 assert.equal(JSON.stringify(users).includes('password'),false);
 assert.equal((await call('POST','/api/jobs',{user:owner.toString(),account:'acct'},false)).status,403);
 assert.equal((await call('POST','/api/jobs',{user:users.find(u=>u.username==='other').id,account:'acct'})).status,400,'account of another user refused');
 const job=await (await call('POST','/api/jobs',{user:owner.toString(),account:'acct'})).json();assert.equal(job.state,'uploading');assert.equal(job.username,'u');
 assert.equal((await fetch(`${base}/api/jobs/${job.id}/files/${encodeURIComponent('../../etc.json')}`,{method:'PUT',headers:{'x-importer':'1'},body:'[]'})).status,400);
 assert.equal((await fetch(`${base}/api/jobs/${job.id}/files/h.json`,{method:'PUT',headers:{'x-importer':'1'},body:JSON.stringify(ROWS)})).status,200);
 const v=await (await call('GET',`/api/jobs/${job.id}`)).json();assert.equal(v.files.length,1);assert.equal(JSON.stringify(v).includes('1.2.3.4'),false);
 assert.equal((await call('GET','/../package.json')).status,404);
 const st=await (await call('GET','/api/status')).json();assert.equal(st.spotify.configured,false);assert.equal(st.yourSpotifyUrl,'http://v2web');
});
