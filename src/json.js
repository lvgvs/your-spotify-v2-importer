// Native JSON parse errors can contain private input excerpts; never expose them.
export function parseJSON(text){try{return JSON.parse(text);}catch{throw Error('invalid JSON; source contents not logged');}}
// Canonical JSON.stringify-compatible tokens for plain JSON/Date/ObjectId data,
// without materializing a full history/plan-sized string for hashing or writing.
export function* jsonChunks(value,size=65536){
 if(!Number.isSafeInteger(size)||size<1)throw Error('invalid JSON chunk size');
 const active=new Set();
 function* tokens(input,key=''){
  let v=input;
  if(v&&typeof v.toJSON==='function')v=v.toJSON(key);
  if(v===null||typeof v!=='object'){
   const result=JSON.stringify(v);yield result===undefined?'null':result;return;
  }
  if(active.has(v))throw Error('circular JSON value');active.add(v);
  if(Array.isArray(v)){
   yield '[';for(let i=0;i<v.length;i++){if(i)yield ',';yield* tokens(v[i],String(i));}yield ']';
  }else{
   yield '{';let first=true;
   for(const k of Object.keys(v)){const child=v[k];if(child===undefined||typeof child==='function'||typeof child==='symbol')continue;if(!first)yield ',';first=false;yield JSON.stringify(k);yield ':';yield* tokens(child,k);}yield '}';
  }
  active.delete(v);
 }
 let buffer='';
 for(const token of tokens(value)){buffer+=token;while(buffer.length>=size){let end=size;const code=buffer.charCodeAt(end-1);if(code>=0xd800&&code<=0xdbff&&end<buffer.length)end++;yield buffer.slice(0,end);buffer=buffer.slice(end);}}
 if(buffer)yield buffer;
}
