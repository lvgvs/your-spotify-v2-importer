// Checks that the target database belongs to the pinned your_spotify V2 schema
// (upstream 469122c6). The importer refuses unknown/newer schemas (fail closed).
export const PINNED_MIGRATIONS=Object.freeze(['1618162835253-add_global_preferences.js','1620176626899-add_nb_elements.js','1620235555105-add_best_metric_type.js','1645792294977-spotify-auth.js','1645792294980-admins.js','1645792294981-darkmode.js','1645792294982-fix_first_listened_at.js','1708973485300-create_private_data.js','1708973485301-add_metadata_to_infos.js','1708973485302-add_language_to_user.js','1790208000000-local_accounts.js','1790300000000-spotify_accounts.js']);
export async function checkSchema(db){
 const docs=await db.collection('migrations').find({}).toArray();
 if(docs.length!==1)return {ok:false,code:'SCHEMA_UNKNOWN'};
 const m=docs[0],titles=(m.migrations??[]).map(x=>x?.title);
 const unknown=titles.filter(t=>!PINNED_MIGRATIONS.includes(t));
 if(unknown.length)return {ok:false,code:'SCHEMA_NEWER',unknown};
 if(m.lastRun!==PINNED_MIGRATIONS.at(-1)||PINNED_MIGRATIONS.some(t=>!titles.includes(t)))return {ok:false,code:'SCHEMA_OLDER'};
 return {ok:true,lastRun:m.lastRun};
}
// Is the V2 server answering? Any HTTP answer = running. Network failure = stopped.
export async function serverRunning(v2Api,fetchImpl=globalThis.fetch){
 try{await fetchImpl(v2Api+'/version',{signal:AbortSignal.timeout(4000)});return true;}catch{return false;}
}
export async function serverStopped(v2Api,fetchImpl=globalThis.fetch,sleep=ms=>new Promise(r=>setTimeout(r,ms))){
 if(await serverRunning(v2Api,fetchImpl))return false;await sleep(2000);return !(await serverRunning(v2Api,fetchImpl));
}
