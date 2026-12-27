import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const source = await readFile(new URL('../src/features/backup-worker.js', import.meta.url), 'utf8');
function run(data) {
  let result;
  const self = { postMessage: value => { result = value; } };
  vm.runInNewContext(source, { self, Blob });
  self.onmessage({ data });
  return result;
}
test('backup worker exports compatible state and pending queue', async () => {
  const payload = { format:'SMART-POS-BACKUP', version:100, state:{products:[{id:'p',name:'ท่อ'}],categories:[]}, productGroups:[], queue:[{id:'q',status:'pending'}] };
  const result = run(payload);
  assert.deepEqual(JSON.parse(await result.blob.text()), payload);
});
test('backup worker reports serialization errors', () => {
  const data = {}; data.self = data;
  assert.ok(run(data).error);
});
test('backup worker is included in offline shell', async () => {
  const sw = await readFile(new URL('../service-worker.js', import.meta.url), 'utf8');
  assert.ok(sw.includes('./src/features/backup-worker.js'));
});

test('incremental worker builds a valid backup from batches', async () => {
  let result;
  const self = { postMessage: value => { result = value; } };
  vm.runInNewContext(source, { self, Blob });
  for (const data of [
    {command:'start'}, {command:'append',text:'{"state":{"products":['},
    {command:'batch',rows:[{id:'a'},{id:'b'}],comma:false},
    {command:'batch',rows:[{id:'c'}],comma:true},
    {command:'append',text:']}}'}, {command:'finish'}
  ]) self.onmessage({data});
  assert.deepEqual(JSON.parse(await result.blob.text()).state.products.map(x=>x.id), ['a','b','c']);
});
