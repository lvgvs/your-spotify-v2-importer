import { norm, spotifyId, validDay } from './history.js';
export function linkId(link,type){const m=typeof link==='string' && new RegExp(`^https://open\\.spotify\\.com/${type}/([A-Za-z0-9]{22})$`).exec(link); if(!m)throw Error(`missing exact Spotify ${type} link`); return m[1];}
const base=(id,type)=>({id,type,uri:`spotify:${type}:${id}`,href:`https://api.spotify.com/v1/${type}s/${id}`,external_urls:{spotify:`https://open.spotify.com/${type}/${id}`}});
const stamp=(obj,source)=>Object.fromEntries(Object.keys(obj).map(k=>[k,['uri','href','external_urls','type','is_local'].includes(k)?'derived':obj[k]===null||(Array.isArray(obj[k])&&!obj[k].length)?'default-unknown':source]));
export function annotateBundle(bundle,ctx,source='supplied-unattributed'){
 const b=structuredClone(bundle);
 b.provenance??={};
 for(const field of ['track','album'])if(b[field]&&typeof b[field]==='object')b.provenance[field]={...stamp(b[field],source),...b.provenance[field]};
 b.provenance.artists??={};
 for(const a of Array.isArray(b.artists)?b.artists:[])if(a&&typeof a==='object')b.provenance.artists[a.id]={...stamp(a,source),...b.provenance.artists[a.id]};
 const missing=validateBundle(b,ctx);
 // Identity-based admission (the default) tolerates name-only divergence between the
 // historical context and the validated catalog graph; each difference is recorded
 // deterministically with the literal original/current display strings (no
 // normalization loss) and never enters V2 documents.
 const byId=Array.isArray(b.artists)?new Map(b.artists.filter(x=>x&&typeof x==='object').map(x=>[x.id,x])):new Map();
 const primary=Array.isArray(b.track?.artists)?byId.get(b.track.artists[0]):undefined;
 const differences=[];
 for(const [field,historical,current] of [
  ['track.name',ctx?.name,b.track?.name],
  ['album.name',ctx?.album,b.album?.name],
  ['primaryArtist.name',ctx?.artist,primary?.name]
 ])if(norm(historical)&&norm(current)&&norm(historical)!==norm(current))differences.push({field,historical,current});
 b.assessment={complete:missing.length===0,confidence:missing.length?'unresolved':differences.length?'exact-spotify-ids-divergent-historical-names':'exact-spotify-ids-and-history-context',requiredProblems:missing,optionalMissing:[...(!b.album?.images?.length?['album.images']:[]),...(!b.track?.track_number?['track.track_number']:[]),...(!b.track?.disc_number?['track.disc_number']:[])],...(differences.length?{historicalDisplayDifferences:differences}:{})};
 return b;
}
const artist=x=>({...base(linkId(x.href,'artist'),'artist'),name:x.name,images:[],genres:[]});
export function fromRecco(ctx,t,albums){
 if(!t||typeof t!=='object'||!Array.isArray(t.artists)||!t.artists.length||t.artists.some(x=>!x||!norm(x.name)))throw Error('malformed track/artists response');
 if(!Array.isArray(albums)||albums.some(a=>!a||typeof a!=='object'||!norm(a.name)||!Array.isArray(a.artists)||!a.artists.length||a.artists.some(x=>!x||!norm(x.name))))throw Error('malformed album/artists response');
 if(linkId(t.href,'track')!==ctx.id)throw Error('track ID mismatch');
 // Historical display names are not compared here (identity-based admission): the
 // exact track ID and artist IDs are the identity anchors. Album selection still
 // requires exactly one original-album-name candidate from the supplied album
 // response: without an independently observed album edge (e.g. a native
 // music:album link), the album ID cannot be safely inferred, so an ambiguous or
 // absent name match still fails closed instead of guessing.
 const candidates=albums.filter(a=>norm(a.name)===norm(ctx.album));
 if(candidates.length!==1)throw Error(`album unresolved: ${candidates.length} exact name candidates`);
 const a=candidates[0], byId=new Map();
 for(const x of [...t.artists,...a.artists]){const y=artist(x),previous=byId.get(y.id);if(previous&&norm(previous.name)!==norm(y.name))throw Error(`conflicting artist identity ${y.id}`);byId.set(y.id,y);}
 const artists=[...byId.values()];
 const track={...base(ctx.id,'track'),name:t.trackTitle,album:linkId(a.href,'album'),artists:t.artists.map(x=>linkId(x.href,'artist')),duration_ms:t.durationMs,is_local:false,preview_url:null};
 const album={...base(linkId(a.href,'album'),'album'),name:a.name,artists:a.artists.map(x=>linkId(x.href,'artist')),album_type:a.albumType,images:[],genres:[],copyrights:[]};
 if(a.releaseDate)album.release_date=a.releaseDate;
 if(a.releaseDateFormat)album.release_date_precision=a.releaseDateFormat;
 return {track,album,artists,provenance:{track:stamp(track,'reccobeats'),album:stamp(album,'reccobeats'),artists:Object.fromEntries(artists.map(x=>[x.id,stamp(x,'reccobeats')]))}};
}
export function mergeBundles(primary,supplement,ctx){
 const p=annotateBundle(primary,ctx),s=annotateBundle(supplement,ctx);
 const merge=(a={},b={},ap={},bp={},label)=>{
  const d=structuredClone(a),provenance={...ap};
  for(const [key,value] of Object.entries(b)){
   const missing=d[key]==null||(Array.isArray(d[key])&&!d[key].length);
   if(missing){d[key]=structuredClone(value);provenance[key]=bp[key];}
   else if(value!=null&&!(Array.isArray(value)&&!value.length)&&!['images','genres','copyrights','preview_url'].includes(key)){
    const equal=key==='name'?norm(d[key])===norm(value):JSON.stringify(d[key])===JSON.stringify(value);
    if(!equal)throw Error(`metadata conflict ${label}.${key}`);
   }
  }
  return [d,provenance];
 };
 const [track,tp]=merge(p.track,s.track,p.provenance.track,s.provenance.track,'track');
 const [album,ap]=merge(p.album,s.album,p.provenance.album,s.provenance.album,'album');
 const artists=[],artistProvenance={},ids=new Set();
 for(const a of [...(Array.isArray(p.artists)?p.artists:[]),...(Array.isArray(s.artists)?s.artists:[])]){if(!a?.id)throw Error('malformed supplied artist');ids.add(a.id);}
 for(const id of ids){const [a,provenance]=merge(p.artists?.find(x=>x.id===id),s.artists?.find(x=>x.id===id),p.provenance.artists[id],s.provenance.artists[id],`artist.${id}`);artists.push(a);artistProvenance[id]=provenance;}
 return annotateBundle({track,album,artists,provenance:{track:tp,album:ap,artists:artistProvenance},sources:[...new Set([...(p.sources??[]),...(s.sources??[])])]},ctx);
}
export function supplementEmbed(bundle,e,ctx){
 const b=annotateBundle(bundle,ctx);
 if(!e||!Array.isArray(e.artists)||e.artists.some(x=>!x||typeof x.uri!=='string')||!Array.isArray(b.track?.artists))throw Error('public embed malformed identity');
 // The public embed corroborates the CATALOG bundle (same IDs, duration and artist
 // order, and the embed name must match the bundle track name), not the historical
 // context display name, which may diverge under identity-based admission.
 if(e.id!==ctx.id || e.uri!==`spotify:track:${ctx.id}` || norm(e.name)!==norm(b.track.name) || e.duration!==b.track.duration_ms || JSON.stringify(e.artists?.map(x=>x.uri))!==JSON.stringify(b.track.artists.map(id=>`spotify:artist:${id}`)))throw Error('public embed identity mismatch');
 if(typeof e.isExplicit==='boolean'){
  if(b.track.explicit!=null&&b.track.explicit!==e.isExplicit)throw Error('public embed explicit conflict');
  if(b.track.explicit==null){b.track.explicit=e.isExplicit;b.provenance.track.explicit='spotify-public-embed';}
 }
 if(e.audioPreview?.url && b.track.preview_url==null){b.track.preview_url=e.audioPreview.url;b.provenance.track.preview_url='spotify-public-embed';}
 return b;
}
const allowed={track:['disc_number','duration_ms','explicit','is_local','name','preview_url','track_number','album','artists'],album:['album_type','artists','copyrights','name','images','release_date','release_date_precision'],artist:['name','images']};
export function sanitizeDocument(doc,type){
 const d={...base(doc.id,type)};
 for(const k of allowed[type])if(doc[k]!==undefined)d[k]=structuredClone(doc[k]);
 if(type==='artist'){d.genres=[];d.images??=[];}
 if(type==='album'){d.genres=[];d.images??=[];d.copyrights??=[];}
 if(type==='track'){d.is_local??=false;d.preview_url??=null;}
 return d;
}
const exportIndexes=new WeakMap();
export function indexMetadataExport(data){
 if(!data||typeof data!=='object'||Array.isArray(data))throw Error('malformed metadata export');
 if(exportIndexes.has(data))return exportIndexes.get(data);
 const indexes={};
 for(const collection of ['tracks','albums','artists']){
  const docs=data[collection]??[];if(!Array.isArray(docs))throw Error(`malformed export ${collection}`);
  const index=new Map();for(const d of docs){if(!d||typeof d.id!=='string'||!spotifyId.test(d.id))throw Error(`invalid export ${collection} id`);if(index.has(d.id))throw Error(`duplicate export ${collection} ${d.id}`);index.set(d.id,d);}indexes[collection]=index;
 }
 exportIndexes.set(data,indexes);return indexes;
}
export function bundleFromExport(ctx,data,source){
 const indexes=indexMetadataExport(data),rawTrack=indexes.tracks.get(ctx.id);
 if(!rawTrack)throw Error(`export missing track ${ctx.id}`);
 const track=sanitizeDocument(rawTrack,'track');
 const rawAlbum=indexes.albums.get(track.album),album=rawAlbum?sanitizeDocument(rawAlbum,'album'):undefined;
 const artists=[...new Set([...(Array.isArray(track.artists)?track.artists:[]),...(album?.artists??[])])].flatMap(id=>{const a=indexes.artists.get(id);return a?[sanitizeDocument(a,'artist')]:[];});
 return annotateBundle({track,album,artists,provenance:{track:stamp(track,'export:'+source),album:album?stamp(album,'export:'+source):{},artists:Object.fromEntries(artists.map(x=>[x.id,stamp(x,'export:'+source)]))}},ctx);
}
// historicalNames admission policy for the HISTORICAL context display names only:
//  'identity' (default) — exact Spotify IDs/relationships are admitted even when the
//    historical display names differ from the catalog names; historical ctx
//    name/album/artist must still be present and nonempty (fail closed).
//  'strict' — legacy behavior retained for old-plan replay: catalog names must
//    equal the historical context names (after normalization).
// Catalog-internal and cross-source name conflicts are never affected by this option.
export function validateBundle(b,ctx,{historicalNames='identity'}={}){
 if(historicalNames!==undefined&&!['identity','strict'].includes(historicalNames))throw Error('historicalNames option invalid');
 const strict=historicalNames==='strict';
 const errors=[],t=b?.track,a=b?.album,artists=b?.artists;
 const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
 if(!object(t)||!object(a)||!Array.isArray(artists))return ['missing/malformed graph'];
 if(artists.some(x=>!object(x)))return ['malformed artist documents'];
 if(!Array.isArray(t.artists)||!Array.isArray(a.artists))return ['invalid track/album artist arrays'];
 const check=(ok,msg)=>{if(!ok)errors.push(msg);};
 for(const [name,obj] of [['track',t],['album',a],...artists.map(x=>['artist',x])]){check(spotifyId.test(obj.id??''),`${name}: invalid id`);check(Boolean(norm(obj.name)),`${name}: missing name`);}
 check(t.id===ctx.id,'track ID mismatch');
 check(strict?norm(t.name)===norm(ctx.name)&&Boolean(norm(ctx.name)):Boolean(norm(ctx.name)),'track name mismatch');
 check(strict?norm(a.name)===norm(ctx.album)&&Boolean(norm(ctx.album)):Boolean(norm(ctx.album)),'original album name mismatch/missing');
 check(t.album===a.id,'track album mismatch');
 check(Array.isArray(t.artists)&&t.artists.length>0&&new Set(t.artists).size===t.artists.length&&t.artists.every(x=>spotifyId.test(x)),'invalid track artists');
 check(Array.isArray(a.artists)&&a.artists.length>0&&new Set(a.artists).size===a.artists.length&&a.artists.every(x=>spotifyId.test(x)),'invalid album artists');
 const byId=new Map(artists.map(x=>[x.id,x]));
 check(byId.size===artists.length,'duplicate artist documents');
 for(const id of [...(t.artists??[]),...(a.artists??[])])check(byId.has(id),`missing artist ${id}`);
 check(strict?Boolean(norm(ctx.artist))&&norm(byId.get(t.artists?.[0])?.name)===norm(ctx.artist):Boolean(norm(ctx.artist)),'primary artist name mismatch');
 check(Number.isSafeInteger(t.duration_ms)&&t.duration_ms>0,'invalid catalog duration');
 check(typeof t.explicit==='boolean','missing explicit boolean');
 for(const field of ['track_number','disc_number'])if(t[field]!==undefined)check(Number.isSafeInteger(t[field])&&t[field]>0,`invalid ${field}`);
 if(t.is_local!==undefined)check(typeof t.is_local==='boolean','invalid is_local');
 const webUrl=value=>{try{const u=typeof value==='string'&&new URL(value);return Boolean(u&&['http:','https:'].includes(u.protocol)&&!u.username&&!u.password);}catch{return false;}};
 if(t.preview_url!=null)check(webUrl(t.preview_url),'invalid preview_url');
 for(const doc of [a,...artists])if(doc.images!==undefined)check(Array.isArray(doc.images)&&doc.images.every(i=>object(i)&&webUrl(i.url)&&['width','height'].every(k=>i[k]==null||(Number.isSafeInteger(i[k])&&i[k]>=0))),'invalid images');
 if(a.copyrights!==undefined)check(Array.isArray(a.copyrights)&&a.copyrights.every(c=>object(c)&&typeof c.text==='string'&&['C','P'].includes(c.type)),'invalid copyrights');
 check(['album','single','compilation'].includes(a.album_type),'missing album_type');
 const pattern={year:/^\d{4}$/,month:/^\d{4}-(0[1-9]|1[0-2])$/,day:/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/}[a.release_date_precision];
 check(Boolean(pattern?.test(a.release_date??'')) && (a.release_date_precision!=='day'||validDay(a.release_date)),'invalid release_date/precision');
 return errors;
}
