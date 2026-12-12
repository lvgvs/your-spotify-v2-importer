import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {Catalog,RateLimited,SpotifyAuthError} from '../src/app/catalog.js';

const id=c=>c.repeat(22);
const T1=id('A'),T2=id('B'),T3=id('C'),AL=id('L'),AR=id('R'),AR2=id('S');
const rawTrack=(tid,{album=AL,artists=[AR]}={})=>({id:tid,uri:'spotify:track:'+tid,type:'track',name:'Song '+tid[0],duration_ms:200000,explicit:false,disc_number:1,track_number:1,is_local:false,preview_url:null,external_ids:{isrc:'X'},
 artists:artists.map(a=>({id:a,uri:'spotify:artist:'+a,name:'Artist '+a[0],type:'artist',href:'h',external_urls:{}})),
 album:{id:album,uri:'spotify:album:'+album,type:'album',name:'Album',album_type:'album',release_date:'2020-05-01',release_date_precision:'day',total_tracks:3,images:[{url:'https://i.scdn.co/image/x',width:640,height:640}],artists:[{id:AR,uri:'spotify:artist:'+AR,name:'Artist R'}]}});
function fakeSpotify({tracks={},status={},calls=[]}={}){
 return async(url,opts={})=>{calls.push(String(url));
  if(String(url).startsWith('https://accounts.spotify.com/'))return new Response(JSON.stringify({access_token:'tok',expires_in:3600}),{status:200});
  const m=/\/v1\/(tracks|artists)\/([A-Za-z0-9]{22})$/.exec(url);const key=m[2];
  if(status[key])return new Response('{}',{status:status[key],headers:{'retry-after':'2'}});
  if(m[1]==='artists')return new Response(JSON.stringify({id:key,name:'Artist '+key[0],images:[{url:'https://i.scdn.co/image/a',width:300,height:300}]}),{status:200});
  if(!tracks[key])return new Response('{}',{status:404});
  return new Response(JSON.stringify(tracks[key]),{status:200});
 };
}
const scratch=async t=>{const d=await mkdtemp(join(process.env.TMPDIR??'/tmp','app-'));t.after(()=>rm(d,{recursive:true,force:true}));return d;};
const creds=async()=>({clientId:'a'.repeat(32),clientSecret:'b'.repeat(32)});

test('catalog: official track cached, 404 recorded, relinked ID refused, no market parameter',async t=>{
 const dir=await scratch(t),calls=[];
 const c=await Catalog.open({dir,fetchImpl:fakeSpotify({tracks:{[T1]:rawTrack(T1),[T3]:{...rawTrack(T3),id:T2,uri:'spotify:track:'+T2}},calls}),credentials:creds,paceMs:0});
 const ok=await c.fetchTrack(T1);assert.equal(ok.status,'ok');assert.equal(ok.documents.track.album,AL);assert.equal(ok.documents.album.images.length,1);assert.equal(ok.documents.album.release_date,'2020-05-01');
 assert.equal((await c.fetchTrack(T2)).status,'not_found');
 assert.equal((await c.fetchTrack(T3)).status,'invalid');
 const before=calls.length;await c.fetchTrack(T1);assert.equal(calls.length,before,'cached, no new request');
 assert(calls.filter(u=>u.includes('/v1/tracks/')).every(u=>!u.includes('market=')));
 assert.deepEqual([...(await c.knownTrackIds())].sort(),[T1,T2,T3].sort());
});
test('catalog: 429 sets a persistent cooldown; missing or rejected credentials are explicit',async t=>{
 const dir=await scratch(t);
 const c=await Catalog.open({dir,fetchImpl:fakeSpotify({status:{[T1]:429}}),credentials:creds,paceMs:0});
 await assert.rejects(c.fetchTrack(T1),RateLimited);
 const again=await Catalog.open({dir,fetchImpl:fakeSpotify({}),credentials:creds,paceMs:0});
 await assert.rejects(again.fetchTrack(T2),RateLimited,'cooldown survives reopen');
 const none=await Catalog.open({dir:await scratch(t),credentials:async()=>null,paceMs:0});
 await assert.rejects(none.fetchTrack(T1),e=>e instanceof SpotifyAuthError&&e.code==='SPOTIFY_NOT_CONFIGURED');
 const bad=await Catalog.open({dir:await scratch(t),fetchImpl:async()=>new Response('{}',{status:400}),credentials:creds,paceMs:0});
 await assert.rejects(bad.testCredentials(),e=>e.code==='SPOTIFY_CREDENTIALS_REJECTED');
});
test('catalog: refresh replaces a seed only with a valid official answer',async t=>{
 const dir=await scratch(t),c=await Catalog.open({dir,fetchImpl:fakeSpotify({tracks:{[T1]:rawTrack(T1)}}),credentials:creds,paceMs:0});
 const seed=(await Catalog.open({dir:await scratch(t),fetchImpl:fakeSpotify({tracks:{[T1]:rawTrack(T1),[T2]:rawTrack(T2)}}),credentials:creds,paceMs:0}));
 const docs=(await seed.fetchTrack(T1)).documents;docs.album.images=[];
 await c.putSeed(T1,docs,'seed');await c.putSeed(T2,docs,'seed');
 assert.equal((await c.fetchTrack(T1)).source,'seed','no refresh by default');
 assert.equal((await c.fetchTrack(T1,{refresh:true})).source,'spotify-api');
 assert.equal((await c.fetchTrack(T2,{refresh:true})).source,'seed','404 never downgrades a seed');
});

test('catalog: rate-limit wait is Spotify Retry-After plus one minute (D59)',async t=>{
 let now=1_000_000;const c=await Catalog.open({dir:await scratch(t),fetchImpl:fakeSpotify({status:{[T1]:429}}),credentials:creds,paceMs:0,now:()=>now});
 await assert.rejects(c.fetchTrack(T1),e=>e instanceof RateLimited&&e.waitMs===2000+60000);
 assert.equal(c.cooldown,now+62000);
});
test('catalog: observation.album preserves total_tracks',async t=>{
 const dir=await scratch(t),c=await Catalog.open({dir,fetchImpl:fakeSpotify({tracks:{[T1]:rawTrack(T1)}}),credentials:creds,paceMs:0});
 const rec=await c.fetchTrack(T1);
 assert.equal(rec.observation.album.total_tracks,3);
 assert.equal(rec.documents.album.name,'Album');
});
test('catalog: Retry-After accepts HTTP-dates and never clamps to 24 h (D60)',async t=>{
 const now=Date.now();
 const dateHeader=new Date(now+90*60*1000).toUTCString();
 const fetch429=async()=>new Response('{}',{status:429,headers:{'retry-after':dateHeader}});
 {
  const c=await Catalog.open({dir:await scratch(t),fetchImpl:fetch429,credentials:creds,paceMs:0,now:()=>now});
  await assert.rejects(c.fetchTrack(T1),e=>e instanceof RateLimited&&e.reason==='RATE_LIMIT');
  const expectedMs=Date.parse(dateHeader)-now+60000;
  assert.equal(c.cooldown,now+expectedMs,'HTTP-date honoured');
 }
 {
  const c=await Catalog.open({dir:await scratch(t),fetchImpl:async()=>new Response('{}',{status:429,headers:{'retry-after':'100000'}}),credentials:creds,paceMs:0,now:()=>now});
  await assert.rejects(c.fetchTrack(T1),e=>e.waitMs===100000*1000+60000,'no 24 h clamp');
  const reopened=await Catalog.open({dir:c.dir,fetchImpl:fakeSpotify({}),credentials:creds,paceMs:0,now:()=>now});
  await assert.rejects(reopened.fetchTrack(T2),RateLimited);
 }
 {
  const c=await Catalog.open({dir:await scratch(t),fetchImpl:async()=>new Response('{}',{status:429,headers:{'retry-after':'yesterday'}}),credentials:creds,paceMs:0,now:()=>now});
  await assert.rejects(c.fetchTrack(T1),e=>e.waitMs===90_000,'invalid header falls back to 30 s + 1 min');
 }
 {
  const c=await Catalog.open({dir:await scratch(t),fetchImpl:async()=>new Response('{}',{status:429,headers:{'retry-after':'0'}}),credentials:creds,paceMs:0,now:()=>now});
  await assert.rejects(c.fetchTrack(T1),e=>e.waitMs===90_000,'non-positive falls back');
 }
});
test('catalog: QUOTA_EXCEEDED vs RATE_LIMIT classification (D60)',async t=>{
 const now=Date.now();
 const quota=async()=>new Response(JSON.stringify({error:{status:429,message:'Quota exceeded',reason:'quota_exceeded'}}),{status:429,headers:{'retry-after':'5'}});
 {
  const c=await Catalog.open({dir:await scratch(t),fetchImpl:quota,credentials:creds,paceMs:100,now:()=>now});
  await assert.rejects(c.fetchTrack(T1),e=>e instanceof RateLimited&&e.waitMs===65000&&e.reason==='QUOTA_EXCEEDED');
  assert.equal(c.currentPaceMs,100,'quota does not inflate pacing');
 }
 {
  const c=await Catalog.open({dir:await scratch(t),fetchImpl:async()=>new Response('rate limit text mentions quota somewhere',{status:429,headers:{'retry-after':'5'}}),credentials:creds,paceMs:100,now:()=>now});
  await assert.rejects(c.fetchTrack(T1),e=>e.reason==='QUOTA_EXCEEDED','raw text fallback matches');
 }
 {
  const c=await Catalog.open({dir:await scratch(t),fetchImpl:fakeSpotify({status:{[T1]:429}}),credentials:creds,paceMs:100,now:()=>now});
  await assert.rejects(c.fetchTrack(T1),e=>e.reason==='RATE_LIMIT');
  assert.equal(c.currentPaceMs,200);
  const reopened=await Catalog.open({dir:c.dir,fetchImpl:fakeSpotify({}),credentials:creds,paceMs:100,now:()=>now});
  assert.equal(reopened.cooldownReason,'RATE_LIMIT','reason survives restart');
  await assert.rejects(reopened.fetchTrack(T2),e=>e.reason==='RATE_LIMIT');
 }
});
test('catalog: adaptive pacing doubles on 429 and decays after 20 consecutive ok (D60)',async t=>{
 const now=Date.now();const logs=[];let calls=0;
 const fetchImpl=async url=>{
  if(String(url).startsWith('https://accounts.spotify.com/'))return new Response(JSON.stringify({access_token:'tok',expires_in:3600}),{status:200});
  calls++;
  if(calls===1)return new Response('{}',{status:429,headers:{'retry-after':'1'}});
  return new Response(JSON.stringify(rawTrack(id('K'))),{status:200});
 };
 const c=await Catalog.open({dir:await scratch(t),fetchImpl,credentials:creds,paceMs:100,now:()=>now,sleep:async()=>{},log:(msg,d)=>logs.push([msg,d])});
 await assert.rejects(c.fetchTrack(id('K')),RateLimited);
 assert.equal(c.currentPaceMs,200,'doubled after 429');
 assert.equal(c.consecutiveOk,0);
 assert.ok(logs.some(([m,d])=>m==='spotify 429'&&d.reason==='RATE_LIMIT'&&d.currentPaceMs===200));
 c.cooldown=0;c.currentPaceMs=5000;c.consecutiveOk=0;
 for(let i=0;i<20;i++)await c._get('tracks/'+id('K'));
 assert.equal(c.consecutiveOk,0,'reset at decay');
 assert.equal(c.currentPaceMs,4000,'decayed by 20% but not below base');
 for(let i=0;i<20;i++)await c._get('tracks/'+id('K'));
 assert.equal(c.currentPaceMs,3200);
});
test('catalog: /api/token 429 persists cooldown across restarts (D60)',async t=>{
 const now=Date.now();let tokenCalls=0;
 const fetchImpl=async url=>{
  if(String(url).startsWith('https://accounts.spotify.com/')){tokenCalls++;return new Response('{}',{status:429,headers:{'retry-after':'3'}});}
  return new Response(JSON.stringify(rawTrack(T1)),{status:200});
 };
 const c=await Catalog.open({dir:await scratch(t),fetchImpl,credentials:creds,paceMs:0,now:()=>now});
 await assert.rejects(c._token(),e=>e instanceof RateLimited&&e.waitMs===63000);
 assert.equal(tokenCalls,1);
 assert.equal(c.cooldown,now+63000);
 const reopened=await Catalog.open({dir:c.dir,fetchImpl,credentials:creds,paceMs:0,now:()=>now});
 await assert.rejects(reopened.fetchTrack(T1),e=>e instanceof RateLimited&&e.waitMs===63000,'cooldown gate before any request');
 assert.equal(tokenCalls,1,'no further token requests while cooling down');
});
test('catalog: hasCredentials does not clear the token (D60)',async t=>{
 const dir=await scratch(t),c=await Catalog.open({dir,fetchImpl:fakeSpotify({tracks:{[T1]:rawTrack(T1)}}),credentials:creds,paceMs:0});
 assert.equal(await c.hasCredentials(),true);
 await c.fetchTrack(T1);assert.ok(c.token,'token cached');
 c.credentials=async()=>null;
 assert.equal(await c.hasCredentials(),false);
 assert.ok(c.token,'token preserved by hasCredentials');
 await assert.rejects(c.testCredentials(),SpotifyAuthError,'testCredentials still validates explicitly');
});
test('catalog: putOfficialTrack validates and stores observation+documents (D60)',async t=>{
 const dir=await scratch(t),c=await Catalog.open({dir,fetchImpl:fakeSpotify({}),credentials:creds,paceMs:0});
 const rec=await c.putOfficialTrack(T1,rawTrack(T1));
 assert.equal(rec.status,'ok');assert.equal(rec.observation.id,T1);assert.equal(rec.observation.album.total_tracks,3);
 assert.deepEqual((await c.getTrackRecord(T1)).observation,rec.observation);
 await assert.rejects(c.putOfficialTrack(T1,rawTrack(T2)),Error,'identity mismatch rejected');
 await assert.rejects(c.putOfficialTrack(T1,{...rawTrack(T1),is_local:true}),Error);
});
test('catalog: putArtist writes once and filters non-https images (D60)',async t=>{
 const dir=await scratch(t),c=await Catalog.open({dir,fetchImpl:fakeSpotify({}),credentials:creds,paceMs:0});
 assert.equal(await c.putArtist(AR,{name:'Artist R',images:[{url:'https://i/x.png',width:640},{url:'http://insecure/x.png'}]}),true);
 const rec=await c.getArtistRecord(AR);
 assert.equal(rec.name,'Artist R');assert.equal(rec.source,'spotify-api');assert.equal(rec.images.length,1);assert.equal(rec.images[0].url,'https://i/x.png');
 assert.equal(await c.putArtist(AR,{name:'Other'}),false,'existing artist is not overwritten');
 await assert.rejects(c.putArtist('bad-id',{name:'X'}),Error);
 await assert.rejects(c.putArtist(id('Q'),{name:'  '}),Error);
});
test('catalog: applyAlbumImages backfills only empty album images (D60)',async t=>{
 const dir=await scratch(t),c=await Catalog.open({dir,fetchImpl:fakeSpotify({}),credentials:creds,paceMs:0});
 const rec=await c.putOfficialTrack(T1,(()=>{const r=rawTrack(T1);r.album.images=[];return r;})());
 assert.equal(rec.documents.album.images.length,0);
 assert.equal(await c.applyAlbumImages(T1,[{url:'http://nope'}]),false,'no https images -> no write');
 assert.equal(await c.applyAlbumImages(T1,[{url:'https://i/big.jpg',width:640},{url:'ftp://x'}]),true);
 const after=await c.getTrackRecord(T1);
 assert.equal(after.documents.album.images.length,1);
 assert.equal(after.documents.album.images[0].url,'https://i/big.jpg');
 assert.equal(await c.applyAlbumImages(T1,[{url:'https://i/other.jpg'}]),false,'already has images');
 assert.equal(await c.applyAlbumImages(T2,[{url:'https://i/x.jpg'}]),false,'missing record');
});
test('catalog: fetchAlbumTracks matches exact IDs, ignores others, stops under 2 remaining (D60)',async t=>{
 const dir=await scratch(t);let calls=[];let albumCalls=0;
 const other=id('Z');
 const page=(items,next)=>JSON.stringify({items,next});
 const fetchImpl=async url=>{
  calls.push(String(url));
  if(String(url).startsWith('https://accounts.spotify.com/'))return new Response(JSON.stringify({access_token:'tok',expires_in:3600}),{status:200});
  const m=/\/v1\/albums\/([A-Za-z0-9]{22})\/tracks\?(.*)$/.exec(url);
  if(m){albumCalls++;
   assert(!url.includes('market='),'no market parameter');
   assert(m[2].includes('limit=50'),'limit 50');
   if(m[2].includes('offset=0'))return new Response(page([rawTrack(T1),rawTrack(other),{...rawTrack(T2),uri:'spotify:track:wrong'},{...rawTrack(T2),is_local:true},rawTrack(T3)],'https://api.spotify.com/v1/albums/'+AL+'/tracks?limit=50&offset=50'),{status:200});
   return new Response(page([],null),{status:200});
  }
  return new Response('{}',{status:404});
 };
 const c=await Catalog.open({dir,fetchImpl,credentials:creds,paceMs:0,sleep:async()=>{}});
 const album=rawTrack(T1).album;
 const needed=new Set([T1,T2,T3]),group=new Set([T1,T2,T3,id('W')]);
 const {matchedIds,pages}=await c.fetchAlbumTracks(album,needed,{groupRemainingIds:group});
 assert.deepEqual(matchedIds,[T1,T3],'exact-ID matches only; relinked/local/unknown ignored');
 assert.equal(needed.has(T1),false);assert.equal(needed.has(T3),false);assert.equal(needed.has(T2),true,'non-matching kept');
 assert.equal(group.has(T1),false);assert.equal(group.has(T2),true,'unmatched kept in group');
 assert.equal(group.has(id('W')),true,'unmatched group member kept');
 assert.equal(pages,2,'second (empty) page still fetched while 2 unmatched remain, then stops');
 assert.equal(albumCalls,2);
 for(const tid of [T1,T3])assert.equal((await c.getTrackRecord(tid)).status,'ok');
 assert.equal(await c.getTrackRecord(T2),null);
 // continues to the next page while >=2 remain, then stops without next
 albumCalls=0;calls=[];
 const fetch2=async url=>{
  if(String(url).startsWith('https://accounts.spotify.com/'))return new Response(JSON.stringify({access_token:'tok',expires_in:3600}),{status:200});
  const m=/\/v1\/albums\/([A-Za-z0-9]{22})\/tracks\?(.*)$/.exec(url);
  if(m){albumCalls++;
   if(m[2].includes('offset=0'))return new Response(page([rawTrack(T1)],'https://api.spotify.com/v1/albums/'+AL+'/tracks?limit=50&offset=50'),{status:200});
   if(m[2].includes('offset=50'))return new Response(page([rawTrack(T2)],'https://api.spotify.com/v1/albums/'+AL+'/tracks?limit=50&offset=100'),{status:200});
   return new Response(page([rawTrack(T3)],null),{status:200});
  }
  return new Response('{}',{status:404});
 };
 const c2=await Catalog.open({dir:await scratch(t),fetchImpl:fetch2,credentials:creds,paceMs:0,sleep:async()=>{}});
 const r2=await c2.fetchAlbumTracks(album,new Set([T1,T2,T3]));
 assert.deepEqual(r2.matchedIds,[T1,T2],'stops early once <2 needed IDs remain');
 assert.equal(r2.pages,2);
 assert.equal(albumCalls,2,'no third page after the stop condition');
 assert.equal(await c2.getTrackRecord(T3),null,'T3 was never fetched');
 // cooldown still gates album fetching
 const c3=await Catalog.open({dir:await scratch(t),fetchImpl:fetch2,credentials:creds,paceMs:0});
 c3.cooldown=c3.now()+5000;
 await assert.rejects(c3.fetchAlbumTracks(album,new Set([T1])),RateLimited);
 // invalid album object fails closed
 await assert.rejects(c.fetchAlbumTracks({id:'short',uri:'spotify:album:short'},new Set([T1])),Error);
 await assert.rejects(c.fetchAlbumTracks({...album,uri:'spotify:album:other'},new Set([T1])),Error);
});

test('catalog: fetchTracksBatch & fetchArtistsBatch fetch up to 50 per call, handle null/relinked, and signal fallback on 403',async t=>{
 const dir=await scratch(t),calls=[];
 const fetchImpl=async url=>{
  calls.push(String(url));
  if(String(url).startsWith('https://accounts.spotify.com/'))return new Response(JSON.stringify({access_token:'tok',expires_in:3600}),{status:200});
  if(String(url).includes('/v1/tracks?ids=')){
   assert(!String(url).includes('market='),'no market parameter');
   return new Response(JSON.stringify({tracks:[rawTrack(T1),null,{...rawTrack(T3),id:T2,uri:'spotify:track:'+T2}]}),{status:200});
  }
  if(String(url).includes('/v1/artists?ids=')){
   return new Response(JSON.stringify({artists:[{id:AR,name:'Artist R',images:[{url:'https://i.scdn.co/image/r',width:300,height:300}]},null]}),{status:200});
  }
  return new Response('{}',{status:403});
 };
 const c=await Catalog.open({dir,fetchImpl,credentials:creds,paceMs:0,sleep:async()=>{}});
 const tr=await c.fetchTracksBatch([T1,T2,T3]);
 assert.deepEqual(tr,{supported:true,ok:1,notFound:1,invalid:1});
 assert.equal((await c.getTrackRecord(T1)).status,'ok');
 assert.equal((await c.getTrackRecord(T2)).status,'not_found');
 assert.equal((await c.getTrackRecord(T3)).status,'invalid');
 const ar=await c.fetchArtistsBatch([AR,AR2]);
 assert.deepEqual(ar,{supported:true,ok:1,notFound:1});
 assert.equal((await c.getArtistRecord(AR)).images[0].url,'https://i.scdn.co/image/r');
 assert.equal((await c.getArtistRecord(AR2)).status,'not_found');
 // 403 signals { supported: false } for fallback
 const c403=await Catalog.open({dir:await scratch(t),fetchImpl:async url=>String(url).startsWith('https://accounts.spotify.com/')?new Response(JSON.stringify({access_token:'tok',expires_in:3600}),{status:200}):new Response('{}',{status:403}),credentials:creds,paceMs:0,sleep:async()=>{}});
 assert.deepEqual(await c403.fetchTracksBatch([T1]),{supported:false});
 assert.deepEqual(await c403.fetchArtistsBatch([AR]),{supported:false});
});
