// Database write-target validation: refuses MongoDB internal system databases.
const SYSTEM_DBS=new Set(['admin','local','config']);

export function assertLocalWriteTarget(uri,database){
 if(typeof uri!=='string'||!uri.startsWith('mongodb'))throw Error('invalid MongoDB URI');
 if(typeof database!=='string'||!database.trim()||SYSTEM_DBS.has(database.trim()))throw Error('refusing to write to a MongoDB system or empty database');
}

export function assertLocalWriteDatabase(db){
 const name=db?.databaseName;
 if(typeof name!=='string'||!name.trim()||SYSTEM_DBS.has(name.trim()))throw Error('refusing to write to a MongoDB system or empty database');
}
