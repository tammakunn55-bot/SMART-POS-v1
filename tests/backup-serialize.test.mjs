import test from 'node:test';
import assert from 'node:assert/strict';
import { serializeBackup } from '../src/features/backup-serialize.js';
test('backup preserves state and queue and yields during large exports', async () => {
 const payload = {format:'SMART-POS-BACKUP',version:100,state:{products:Array.from({length:250},(_,i)=>({id:i,name:'ท่อ'})),categories:[]},productGroups:[],queue:[{id:'q'}]};
 let yields=0; const progress=[];
 const blob=await serializeBackup(payload,n=>progress.push(n),async()=>{yields++;});
 assert.deepEqual(JSON.parse(await blob.text()),payload); assert.equal(yields,2); assert.deepEqual(progress,[100,200]);
});
