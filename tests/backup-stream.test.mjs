import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareBackupFile, backupChunks } from '../src/features/backup-stream.js';
const payload = {format:'SMART-POS-BACKUP',version:100,state:{products:[{id:'1',name:'ท่อ',variants:[{sku:'a'}]}],categories:[],settings:{a:true}},productGroups:[],queue:[{id:'q'}]};
test('stream chunks preserve backup format', async () => {
 let text=''; for await (const part of backupChunks(payload)) text+=part;
 assert.deepEqual(JSON.parse(text),payload);
});
test('disk-backed export writes and closes without worker', async () => {
 let chunks=[], closed=false, removed=false;
 const dir={getFileHandle:async()=>({createWritable:async()=>({write:async x=>chunks.push(x),close:async()=>{closed=true},abort:async()=>{}}),getFile:async()=>new Blob(chunks)}),removeEntry:async()=>{removed=true}};
 const result=await prepareBackupFile(payload,()=>{},{getDirectory:async()=>dir});
 assert.ok(closed); assert.deepEqual(JSON.parse(await result.file.text()),payload);
 await result.cleanup(); assert.ok(removed);
});
test('bounded fallback preserves backup',async()=>{
 const result=await prepareBackupFile(payload,()=>{},{});
 assert.deepEqual(JSON.parse(await result.file.text()),payload);
});
test('Safari OPFS handle without createWritable falls back safely',async()=>{
 let removed=false;
 const dir={getFileHandle:async()=>({getFile:async()=>{throw Error('unexpected')}}),removeEntry:async()=>{removed=true}};
 const result=await prepareBackupFile(payload,()=>{},{getDirectory:async()=>dir});
 assert.ok(removed); assert.deepEqual(JSON.parse(await result.file.text()),payload);
});
test('Safari writable factory rejects: restart using memory', async()=>{
 let removed=false;
 const dir={getFileHandle:async()=>({createWritable:async()=>{throw Error('NotSupportedError')}}),removeEntry:async()=>{removed=true}};
 const result=await prepareBackupFile(payload,()=>{},{getDirectory:async()=>dir});
 assert.ok(removed); assert.deepEqual(JSON.parse(await result.file.text()),payload);
});
test('fallback yields with more than 200 chunks', async()=>{
 const large={...payload,state:{...payload.state,products:Array.from({length:500},(_,i)=>({id:i}))}};
 const result=await prepareBackupFile(large,()=>{},{});
 assert.deepEqual(JSON.parse(await result.file.text()),large);
});
