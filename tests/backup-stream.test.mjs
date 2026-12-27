import test from 'node:test';
import assert from 'node:assert/strict';
import { backupChunks, backupParts, joinBackupParts } from '../src/features/backup-stream.js';
const payload={format:'SMART-POS-BACKUP',version:100,state:{products:[{id:'1',name:'ท่อ'.repeat(2000000),variants:[]}],categories:[]},productGroups:[],queue:[{id:'q'}]};
test('stream chunks preserve backup format',async()=>{let text='';for await(const c of backupChunks(payload))text+=c;assert.deepEqual(JSON.parse(text),payload)});
test('large backup parts round trip without writable API',async()=>{const files=[];let i=0;for await(const p of backupParts(payload)){i++;const f=p.file;Object.defineProperty(f,'name',{value:`SMART-POS-test-part-${String(i).padStart(6,'0')}${p.last?'-end':''}.part`});files.push(f)}assert.ok(files.length>4);assert.deepEqual(JSON.parse(await (await joinBackupParts(files.reverse())).text()),payload);await assert.rejects(()=>joinBackupParts(files.slice(1)));await assert.rejects(()=>joinBackupParts([...files,files[0]]))});
test('legacy JSON accepted',async()=>{const f=new Blob(['{}']);Object.defineProperty(f,'name',{value:'old.json'});assert.equal(await joinBackupParts([f]),f)});
