// Isolated HTTP tests for the optional Spotify OAuth (PKCE) endpoints in src/app/server.js.
// No live MongoDB: a stub mongo; real Catalog/SpotifyOAuth/Jobs in TMPDIR with fake fetchImpl.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,mkdir,access} from 'node:fs/promises';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';
import {Catalog} from '../src/app/catalog.js';
import {SpotifyOAuth} from '../src/app/spotify-oauth.js';
import {Jobs} from '../src/app/jobs.js';
import {createApp} from '../src/app/server.js';

const ROOT=join(dirname(fileURLToPath(import.meta.url)),'..');
const scratch=async t=>{const d=await mkdtemp(join(process.env.TMPDIR??'/tmp','oauth-app-'));t.after(()=>rm(d,{recursive:true,force:true}));return d;};
const stubMongo=async()=>{throw new Error('mongo must not be touched by these tests');};

async function build(t,{oauthFetch}={}){
 const d=await scratch(t);
 const calls=[];
 const fetchImpl=async(url,opts={})=>{calls.push(String(url));
  if(String(url).startsWith('https://accounts.spotify.com/api/token'))return new Response(JSON.stringify({access_token:'ACCESS_TOKEN_x',refresh_token:'REFRESH_TOKEN_x',expires_in:3600}),{status:200});
  return new Response(JSON.stringify({id:'meuser1',display_name:'Me User'}),{status:200});};
 const catalog=await Catalog.open({dir:join(d,'catalog'),fetchImpl,credentials:async()=>null,paceMs:0});
 const oauth=new SpotifyOAuth({credentials:()=>catalog.credentials(),redirectUri:'http://127.0.0.1:8888/callback',fetchImpl:oauthFetch??fetchImpl});
 const jobs=await Jobs.open({dir:join(d,'jobs'),backupsDir:join(d,'backups'),catalog,mongo:stubMongo,v2Api:'http://127.0.0.1:9',oauth});
 const settingsDir=join(d,'settings');
 await mkdir(settingsDir,{recursive:true,mode:0o700});
 await writeFile(join(settingsDir,'spotify.json'),JSON.stringify({clientId:'a'.repeat(32),clientSecret:'b'.repeat(32)}),{mode:0o600});
 const server=createApp({jobs,catalog,mongo:stubMongo,settingsDir,webDir:join(d,'web'),v2PublicUrl:'http://v2.example',oauth});
 await new Promise((ok,err)=>{server.once('error',err);server.listen(0,'127.0.0.1',ok);});
 t.after(()=>new Promise(ok=>server.close(ok)));
 return {base:`http://127.0.0.1:${server.address().port}`,oauth,calls,d,settingsDir};
}
const call=async(base,method,path,{body,csrf=true}={})=>{
 const r=await fetch(base+path,{method,headers:{...(csrf&&method!=='GET'?{'x-importer':'1'}:{}),...(body!==undefined?{'content-type':'application/json'}:{})},body:body!==undefined?JSON.stringify(body):undefined,redirect:'manual'});
 const text=await r.text();
 let json=null;try{json=JSON.parse(text);}catch{}
 return {status:r.status,json,text,location:r.headers.get('location')};
};
const startFlow=async base=>{
 const s=await call(base,'POST','/api/spotify/oauth/start',{});
 assert.equal(s.status,200);
 return s.json;
};

test('status: oauthConnected false and oauthUser null by default, no secrets exposed',async t=>{
 const {base}=await build(t);
 const s=await call(base,'GET','/api/status',{csrf:false});
 assert.equal(s.status,200);
 assert.equal(s.json.spotify.configured,true);
 assert.equal(s.json.spotify.oauthConnected,false);
 assert.equal(s.json.spotify.oauthUser,null);
 assert.equal(s.json.yourSpotifyUrl,'http://v2.example');
 const flat=JSON.stringify(s.json);
 assert(!flat.includes('ACCESS_TOKEN')&&!flat.includes('REFRESH_TOKEN')&&!flat.includes('clientSecret')&&!flat.includes('b'.repeat(32)));
});

test('oauth start: CSRF enforced, bad redirectUri rejected, PKCE authorizeUrl returned',async t=>{
 const {base}=await build(t);
 const noCsrf=await fetch(base+'/api/spotify/oauth/start',{method:'POST'});
 assert.equal(noCsrf.status,403);
 const bad=await call(base,'POST','/api/spotify/oauth/start',{body:{redirectUri:'http://evil.example/callback'}});
 assert.equal(bad.status,400);assert.equal(bad.json.error,'OAUTH_BAD_REDIRECT');
 const bad2=await call(base,'POST','/api/spotify/oauth/start',{body:{redirectUri:'not a url'}});
 assert.equal(bad2.status,400);assert.equal(bad2.json.error,'OAUTH_BAD_REDIRECT');
 const ok=await startFlow(base);
 assert(ok.authorizeUrl.startsWith('https://accounts.spotify.com/authorize?'));
 const u=new URL(ok.authorizeUrl);
 assert.equal(u.searchParams.get('response_type'),'code');
 assert.equal(u.searchParams.get('redirect_uri'),'http://127.0.0.1:8888/callback');
 assert.equal(u.searchParams.get('code_challenge_method'),'S256');
 assert(u.searchParams.get('code_challenge'));
 assert.equal(typeof ok.state,'string');assert.equal(ok.state.length,48);
 assert.equal(ok.redirectUri,'http://127.0.0.1:8888/callback');
 const custom=await call(base,'POST','/api/spotify/oauth/start',{body:{redirectUri:'https://example.org/cb'}});
 assert.equal(custom.status,200);assert.equal(custom.json.redirectUri,'https://example.org/cb');
});

test('oauth complete: callbackUrl connects, status shows user, tokens never leak',async t=>{
 const {base}=await build(t);
 const {state}=await startFlow(base);
 const done=await call(base,'POST','/api/spotify/oauth/complete',{body:{callbackUrl:`http://127.0.0.1:8888/callback?code=AUTHCODE&state=${state}`}});
 assert.equal(done.status,200);
 assert.equal(done.json.ok,true);
 assert.equal(done.json.user.id,'meuser1');
 assert.equal(done.json.user.displayName,'Me User');
 const st=await call(base,'GET','/api/status',{csrf:false});
 assert.equal(st.json.spotify.oauthConnected,true);
 assert.deepEqual(st.json.spotify.oauthUser,{id:'meuser1',displayName:'Me User'});
 const flat=JSON.stringify(st.json);
 assert(!flat.includes('ACCESS_TOKEN')&&!flat.includes('REFRESH_TOKEN')&&!flat.includes('AUTHCODE'));
 // Error mapping: unknown state -> 400 OAUTH_INVALID_STATE.
 const bad=await call(base,'POST','/api/spotify/oauth/complete',{body:{callbackUrl:'http://127.0.0.1:8888/callback?code=x&state=deadbeef'}});
 assert.equal(bad.status,400);assert.equal(bad.json.error,'OAUTH_INVALID_STATE');
});

test('oauth callback GET: 302 to /?oauth=connected; invalid state redirects with error code',async t=>{
 const {base}=await build(t);
 const {state}=await startFlow(base);
 const r=await fetch(base+`/api/spotify/oauth/callback?code=AUTHCODE&state=${state}`,{redirect:'manual'});
 assert.equal(r.status,302);
 assert.equal(r.headers.get('location'),'/?oauth=connected');
 const bad=await fetch(base+`/api/spotify/oauth/callback?code=AUTHCODE&state=${'f'.repeat(48)}`,{redirect:'manual'});
 assert.equal(bad.status,302);
 assert.equal(bad.headers.get('location'),'/?oauth_error=OAUTH_INVALID_STATE');
});

test('oauth disconnect: resets status to not connected',async t=>{
 const {base}=await build(t);
 const {state}=await startFlow(base);
 await call(base,'POST','/api/spotify/oauth/complete',{body:{callbackUrl:`http://127.0.0.1:8888/callback?code=A&state=${state}`}});
 const out=await call(base,'POST','/api/spotify/oauth/disconnect',{});
 assert.equal(out.status,200);assert.deepEqual(out.json,{ok:true});
 const st=await call(base,'GET','/api/status',{csrf:false});
 assert.equal(st.json.spotify.oauthConnected,false);
 assert.equal(st.json.spotify.oauthUser,null);
});

test('oauth unavailable: endpoints 404 when no oauth configured',async t=>{
 const d=await scratch(t);
 const catalog=await Catalog.open({dir:join(d,'catalog'),fetchImpl:async()=>new Response('{}',{status:200}),credentials:async()=>null,paceMs:0});
 const jobs=await Jobs.open({dir:join(d,'jobs'),catalog,mongo:stubMongo,v2Api:'http://127.0.0.1:9'});
 const server=createApp({jobs,catalog,mongo:stubMongo,settingsDir:join(d,'settings'),webDir:join(d,'web'),v2PublicUrl:null});
 await new Promise((ok,err)=>{server.once('error',err);server.listen(0,'127.0.0.1',ok);});
 t.after(()=>new Promise(ok=>server.close(ok)));
 const base=`http://127.0.0.1:${server.address().port}`;
 for(const [m,p] of [['POST','/api/spotify/oauth/start'],['POST','/api/spotify/oauth/complete'],['POST','/api/spotify/oauth/disconnect']]){
  const r=await call(base,m,p,{body:{}});
  assert.equal(r.status,404);assert.equal(r.json.error,'OAUTH_UNAVAILABLE');
 }
 const st=await call(base,'GET','/api/status',{csrf:false});
 assert.equal(st.json.spotify.oauthConnected,false);
 assert.equal(st.json.spotify.clientId,null);
});

test('web/app/app.js parses cleanly and contains no innerHTML',async t=>{
 const file=join(ROOT,'web','app','app.js');
 execFileSync(process.execPath,['--check',file],{stdio:'pipe'});
 const src=await readFile(file,'utf8');
 assert(!/\.innerHTML\b/.test(src),'no innerHTML usage');
 // EN and TR carry the OAuth + quota + backup-delete strings.
 for(const lang of ['en','tr'])for(const k of ['oauthTitle','oauthOptional','oauthConnect','oauthFinish','oauthDisconnect','libPrefill','waitingQuota','deleteBackup','deleteBackupQ','backupDeleted'])assert(src.includes(k+':'),`${lang} ${k}`);
 for(const code of ['OAUTH_BAD_CALLBACK','OAUTH_DENIED','OAUTH_INVALID_STATE','OAUTH_BAD_REDIRECT','OAUTH_UNAVAILABLE','SPOTIFY_OAUTH_EXPIRED'])
  assert(src.includes(code+':'),code);
});

test('delete backup: CSRF enforced, refused before verified, removes backup dir once verified',async t=>{
 const d=await scratch(t);
 const backupsDir=join(d,'backups');
 const catalog=await Catalog.open({dir:join(d,'catalog'),fetchImpl:async()=>new Response('{}',{status:200}),credentials:async()=>null,paceMs:0});
 const jobs=await Jobs.open({dir:join(d,'jobs'),backupsDir,catalog,mongo:stubMongo,v2Api:'http://127.0.0.1:9'});
 const server=createApp({jobs,catalog,mongo:stubMongo,settingsDir:join(d,'settings'),webDir:join(d,'web'),v2PublicUrl:null});
 await new Promise((ok,err)=>{server.once('error',err);server.listen(0,'127.0.0.1',ok);});
 t.after(()=>new Promise(ok=>server.close(ok)));
 const base=`http://127.0.0.1:${server.address().port}`;

 const job=await jobs.create({owner:'a'.repeat(24),username:'u',account:'acct'});
 const bId='backup-2026-11-30-test';
 const bDir=join(backupsDir,bId);
 await mkdir(bDir,{recursive:true});
 await writeFile(join(bDir,'manifest.json'),'{}');
 job.state='imported';job.backup={id:bId,bytes:1234,collections:5};await jobs._write(job);

 // Missing CSRF header -> 403
 const noCsrf=await call(base,'DELETE',`/api/jobs/${job.id}/backup`,{csrf:false});
 assert.equal(noCsrf.status,403);

 // Refused while still 'imported' (not yet verified)
 const tooEarly=await call(base,'DELETE',`/api/jobs/${job.id}/backup`);
 assert.equal(tooEarly.status,409);assert.equal(tooEarly.json.error,'WRONG_STATE');
 await access(bDir); // backup still on disk

 // Allowed once verified
 job.state='verified';await jobs._write(job);
 const ok=await call(base,'DELETE',`/api/jobs/${job.id}/backup`);
 assert.equal(ok.status,200);
 assert.equal(ok.json.backup,null);
 assert.equal(typeof ok.json.backupDeletedAt,'string');
 await assert.rejects(access(bDir),/ENOENT/);

 // Second delete -> 404 NO_BACKUP
 const again=await call(base,'DELETE',`/api/jobs/${job.id}/backup`);
 assert.equal(again.status,404);assert.equal(again.json.error,'NO_BACKUP');
});
