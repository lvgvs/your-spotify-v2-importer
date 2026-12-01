// Deliberately no production override. Changing this policy needs explicit approval
// plus a deployed-revision/staging acceptance decision, not just CLI flags.
// D58: the user-authorized retained SANDBOX (Compose service "mongo", database
// ysv2_importer_test_sandbox) is the only additional target, and only when the
// importer app process sets YSV2_SANDBOX_WRITES=1. Production names can never match.
export const SANDBOX_TARGET=Object.freeze({host:'mongo',port:27028,database:'ysv2_importer_test_sandbox'});
const sandboxEnabled=()=>process.env.YSV2_SANDBOX_WRITES==='1';
export function assertLocalWriteTarget(uri,database){
 if(sandboxEnabled()&&uri===`mongodb://${SANDBOX_TARGET.host}:${SANDBOX_TARGET.port}`&&database===SANDBOX_TARGET.database)return;
 if(uri!=='mongodb://127.0.0.1:27028' || !/^ysv2_importer_test_[A-Za-z0-9_]+$/.test(database))throw Error('production writes disabled: only the isolated loopback test target is permitted');
}
export function assertLocalWriteDatabase(db){
 const hosts=db.client?.options?.hosts;
 if(!Array.isArray(hosts)||hosts.length!==1||db.client.options.srvHost)throw Error('production writes disabled: database client is not the isolated loopback test target');
 const h=hosts[0];
 if(sandboxEnabled()&&h.host===SANDBOX_TARGET.host&&h.port===SANDBOX_TARGET.port&&db.databaseName===SANDBOX_TARGET.database)return;
 if(h.host!=='127.0.0.1'||h.port!==27028)throw Error('production writes disabled: database client is not the isolated loopback test target');
 assertLocalWriteTarget('mongodb://127.0.0.1:27028',db.databaseName);
}
