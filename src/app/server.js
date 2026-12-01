// LAN web server for the importer app (D58/D59). No login by design (user decision D59):
// LAN-only; the destination user and linked Spotify account are picked from the actual
// V2 database. State-changing calls require a custom header (blocks cross-site forms).
import http from 'node:http';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {join,extname} from 'node:path';
import {randomUUID} from 'node:crypto';

import {SpotifyAuthError,RateLimited,TransientError} from './catalog.js';

const TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml'};
const MAX_UPLOAD=400*1024*1024;
const send=(res,status,body,headers={})=>{const json=typeof body!=='string'&&!Buffer.isBuffer(body);res.writeHead(status,{'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer',...(json?{'content-type':'application/json; charset=utf-8'}:{}),...headers});res.end(json?JSON.stringify(body):body);};
const fail=(status,code)=>Object.assign(Error(code),{status,code});
async function readBody(req,limit){const chunks=[];let n=0;for await(const c of req){n+=c.length;if(n>limit)throw fail(413,'TOO_LARGE');chunks.push(c);}return Buffer.concat(chunks);}
async function readJSONBody(req){const b=await readBody(req,64*1024);try{return JSON.parse(b.toString('utf8')||'{}');}catch{throw fail(400,'BAD_JSON');}}
// Public view of a job: never includes raw rows or secrets.
const view=j=>({id:j.id,state:j.state,phase:j.phase??null,progress:j.progress??null,user:j.owner,username:j.username,account:j.account,createdAt:j.createdAt,updatedAt:j.updatedAt,files:j.files,analysis:j.analysis??null,fetch:j.fetch??null,prepared:j.prepared?{...j.prepared,skipped:j.prepared.skipped?.slice(0,1000)}:null,backup:j.backup??null,backupDeletedAt:j.backupDeletedAt??null,importResult:j.importResult??null,verification:j.verification??null,undoResult:j.undoResult??null,restoreResult:j.restoreResult??null,error:j.error??null});

export function createApp({jobs,catalog,mongo,settingsDir,webDir,v2PublicUrl,oauth=null,log=()=>{}}){
 const settingsPath=join(settingsDir,'spotify.json');
 const loadSpotify=async()=>{try{return JSON.parse(await readFile(settingsPath,'utf8'));}catch{return null;}};
 const saveSpotify=async v=>{await mkdir(settingsDir,{recursive:true,mode:0o700});const tmp=settingsPath+'.'+randomUUID();await writeFile(tmp,JSON.stringify(v),{mode:0o600});await rename(tmp,settingsPath);};
 catalog.credentials=loadSpotify;
 // Actual V2 database discovery: users and their linked Spotify accounts.
 async function users(){
  const db=await mongo();const out=[];
  for(const u of await db.collection('users').find({},{projection:{username:1,admin:1}}).sort({username:1}).toArray()){
   const accounts=await db.collection('spotifyaccounts').find({owner:u._id},{projection:{spotifyId:1,displayName:1,status:1}}).sort({spotifyId:1}).toArray();
   out.push({id:u._id.toString(),username:u.username??null,accounts:accounts.filter(a=>typeof a.spotifyId==='string').map(a=>({spotifyId:a.spotifyId,displayName:a.displayName??null,status:a.status??null}))});
  }
  return out;
 }
 const redirect=(res,to)=>send(res,302,'',{location:to});
 const validRedirect=v=>{if(typeof v!=='string')return false;try{const u=new URL(v);return u.protocol==='https:'||(u.protocol==='http:'&&/^127\.0\.0\.1$/.test(u.hostname));}catch{return false;}};
 const oauthRoutes=()=>[
  route('POST',/^\/api\/spotify\/oauth\/start$/,async(req,res)=>{
   if(!oauth)throw fail(404,'OAUTH_UNAVAILABLE');
   const body=await readJSONBody(req);
   if(body.redirectUri!==undefined&&!validRedirect(body.redirectUri))throw fail(400,'OAUTH_BAD_REDIRECT');
   try{send(res,200,await oauth.start({redirectUri:body.redirectUri}));}
   catch(e){if(e instanceof SpotifyAuthError)throw fail(400,e.code);throw e;}
  }),
  route('GET',/^\/api\/spotify\/oauth\/callback$/,async(req,res)=>{
   if(!oauth)throw fail(404,'OAUTH_UNAVAILABLE');
   try{await oauth.complete({callbackUrl:new URL(req.url,'http://x').href});redirect(res,'/?oauth=connected');}
   catch(e){redirect(res,'/?oauth_error='+encodeURIComponent(e.code??'OAUTH_FAILED'));}
  }),
  route('POST',/^\/api\/spotify\/oauth\/complete$/,async(req,res)=>{
   if(!oauth)throw fail(404,'OAUTH_UNAVAILABLE');
   const body=await readJSONBody(req);
   try{send(res,200,await oauth.complete(body));}
   catch(e){
    if(e instanceof SpotifyAuthError)throw fail(400,e.code);
    if(e instanceof RateLimited)throw fail(429,e.code);
    if(e instanceof TransientError)throw fail(502,'SPOTIFY_UNAVAILABLE');
    throw e;
   }
  }),
  route('POST',/^\/api\/spotify\/oauth\/disconnect$/,async(req,res)=>{
   if(!oauth)throw fail(404,'OAUTH_UNAVAILABLE');
   await oauth.disconnect();send(res,200,{ok:true});
  }),
 ];
 const routes=[];
 const route=(method,pattern,handler)=>routes.push({method,pattern,handler});
 oauthRoutes();
 route('GET',/^\/api\/status$/,async(req,res)=>{const sp=await loadSpotify();const os=oauth?.status?.()??{};send(res,200,{spotify:{configured:Boolean(sp?.clientId&&sp?.clientSecret),clientId:sp?.clientId??null,oauthConnected:Boolean(os.connected),oauthUser:os.user??null},yourSpotifyUrl:v2PublicUrl});});
 route('GET',/^\/api\/users$/,async(req,res)=>send(res,200,await users()));
 route('PUT',/^\/api\/settings\/spotify$/,async(req,res)=>{
  const {clientId,clientSecret}=await readJSONBody(req);
  if(typeof clientId!=='string'||!/^[A-Za-z0-9]{16,64}$/.test(clientId.trim())||typeof clientSecret!=='string'||!/^[A-Za-z0-9]{16,64}$/.test(clientSecret.trim()))throw fail(400,'BAD_SPOTIFY_KEYS');
  const old=await loadSpotify();await saveSpotify({clientId:clientId.trim(),clientSecret:clientSecret.trim()});
  try{await catalog.testCredentials();}catch(e){await saveSpotify(old??{});catalog.token=null;throw fail(400,e.code==='SPOTIFY_CREDENTIALS_REJECTED'?'SPOTIFY_CREDENTIALS_REJECTED':'SPOTIFY_UNAVAILABLE');}
  send(res,200,{ok:true});
 });
 route('GET',/^\/api\/jobs$/,async(req,res)=>send(res,200,(await jobs.list('*')).map(view)));
 route('POST',/^\/api\/jobs$/,async(req,res)=>{
  const {user,account}=await readJSONBody(req);
  if(typeof user!=='string'||!/^[a-f0-9]{24}$/.test(user))throw fail(400,'UNKNOWN_USER');
  const u=(await users()).find(x=>x.id===user);if(!u)throw fail(400,'UNKNOWN_USER');
  if(!u.accounts.some(a=>a.spotifyId===account))throw fail(400,'UNKNOWN_ACCOUNT');
  send(res,201,view(await jobs.create({owner:u.id,username:u.username,account})));
 });
 route('GET',/^\/api\/jobs\/([a-f0-9-]{36})$/,async(req,res,[id])=>send(res,200,view(await jobs.get('*',id))));
 route('GET',/^\/api\/jobs\/([a-f0-9-]{36})\/preflight$/,async(req,res,[id])=>send(res,200,await jobs.preflight('*',id)));
 route('DELETE',/^\/api\/jobs\/([a-f0-9-]{36})$/,async(req,res,[id])=>{await jobs.remove('*',id);send(res,200,{ok:true});});
 route('DELETE',/^\/api\/jobs\/([a-f0-9-]{36})\/backup$/,async(req,res,[id])=>send(res,200,view(await jobs.deleteBackup('*',id))));
 route('PUT',/^\/api\/jobs\/([a-f0-9-]{36})\/files\/([^/]+)$/,async(req,res,[id,name])=>{const body=await readBody(req,MAX_UPLOAD);if(!body.length)throw fail(400,'EMPTY_FILE');send(res,200,view(await jobs.addFile('*',id,decodeURIComponent(name),body)));});
 route('DELETE',/^\/api\/jobs\/([a-f0-9-]{36})\/files\/([^/]+)$/,async(req,res,[id,name])=>send(res,200,view(await jobs.removeFile('*',id,decodeURIComponent(name)))));
 for(const [action,fn] of [['analyze','analyze'],['lookup','startFetch'],['pause','pause'],['prepare','prepare'],['start-import','startImport'],['verify','verify'],['undo','undo'],['restore','restore']])
  route('POST',new RegExp(`^/api/jobs/([a-f0-9-]{36})/${action}$`),async(req,res,[id])=>send(res,200,view(await jobs[fn]('*',id))));

 return http.createServer(async(req,res)=>{
  try{
   const url=new URL(req.url,'http://x');
   if(url.pathname.startsWith('/api/')){
    if(req.method!=='GET'&&req.headers['x-importer']!=='1')throw fail(403,'FORBIDDEN');
    for(const r of routes){const m=r.method===req.method&&r.pattern.exec(url.pathname);if(m)return await r.handler(req,res,m.slice(1));}
    throw fail(404,'NOT_FOUND');
   }
   if(req.method!=='GET')throw fail(405,'METHOD');
   const file=url.pathname==='/'?'index.html':url.pathname.slice(1);
   if(!/^[a-z0-9-]+\.(html|js|css|svg)$/.test(file))throw fail(404,'NOT_FOUND');
   const body=await readFile(join(webDir,file)).catch(()=>{throw fail(404,'NOT_FOUND');});
   send(res,200,body,{'content-type':TYPES[extname(file)],'content-security-policy':"default-src 'self'; img-src 'self' https://i.scdn.co data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'"});
  }catch(e){
   const status=e.status??500;if(status>=500)log('request failed',req.method,req.url,e);
   if(!res.headersSent)send(res,status,{error:e.code??'INTERNAL_ERROR',file:e.file,detail:e.detail});
  }
 });
}
