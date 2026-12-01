// Entrypoint for the LAN importer app inside the your_spotify V2 sandbox (D58).
import {MongoClient} from 'mongodb';
import {readFile} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Catalog} from '../src/app/catalog.js';
import {SpotifyOAuth} from '../src/app/spotify-oauth.js';
import {Jobs} from '../src/app/jobs.js';
import {createApp} from '../src/app/server.js';
import {SANDBOX_TARGET} from '../src/write-policy.js';

const env=process.env,dataDir=env.IMPORTER_DATA_DIR??'/data',port=Number(env.IMPORTER_PORT??8787),bind=env.IMPORTER_BIND??'0.0.0.0';
const mongoUrl=env.IMPORTER_MONGO_URL??`mongodb://${SANDBOX_TARGET.host}:${SANDBOX_TARGET.port}`,mongoDb=env.IMPORTER_MONGO_DB??SANDBOX_TARGET.database;
const v2Api=env.IMPORTER_V2_API??'http://server:8080',v2PublicUrl=env.IMPORTER_V2_PUBLIC_URL??null;
const log=(...a)=>console.log(new Date().toISOString(),...a.map(x=>x instanceof Error?(x.code??x.message):x));
let client=null;
const mongo=async()=>{if(!client){client=new MongoClient(mongoUrl,{directConnection:true,serverSelectionTimeoutMS:10000});await client.connect();}return client.db(mongoDb);};
const catalog=await Catalog.open({dir:join(dataDir,'catalog')});
// Optional seed of already-verified song details placed by the operator INSIDE /data
// (never baked into the image). Default: /data/seed/catalog-seed.json if present.
const seedFile=env.IMPORTER_SEED_FILE??join(dataDir,'seed','catalog-seed.json');
{
 try{const seed=JSON.parse(await readFile(seedFile,'utf8'));let added=0;
  for(const [id,documents] of Object.entries(seed.tracks??{}))if(await catalog.putSeed(id,documents,seed.source??'seed'))added++;
  log('seed loaded',{tracks:Object.keys(seed.tracks??{}).length,added});}
 catch(e){if(e.code!=='ENOENT')log('seed skipped',e);}
}
const oauth=new SpotifyOAuth({credentials:()=>catalog.credentials(),redirectUri:env.IMPORTER_OAUTH_REDIRECT_URI??'http://127.0.0.1:8888/callback'});
const jobs=await Jobs.open({dir:join(dataDir,'jobs'),backupsDir:join(dataDir,'backups'),catalog,mongo,v2Api,oauth,log});
const server=createApp({jobs,catalog,mongo,settingsDir:join(dataDir,'settings'),webDir:join(dirname(fileURLToPath(import.meta.url)),'..','web','app'),v2PublicUrl,oauth,log});
server.requestTimeout=0;server.headersTimeout=60000;
server.listen(port,bind,()=>log('importer listening',{port,writes:env.YSV2_SANDBOX_WRITES==='1'?'sandbox':'disabled'}));
jobs.kick();
const stop=async()=>{server.close();await client?.close().catch(()=>{});process.exit(0);};
process.on('SIGTERM',stop);process.on('SIGINT',stop);
