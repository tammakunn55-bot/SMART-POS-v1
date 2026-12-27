import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackup } from '../src/features/backup.js';

globalThis.confirm = () => true;
globalThis.alert = () => {};

function setup(pending = []) {
  const writes = [];
  const state = { ownerId:'o', ownerPinHash:'h', products:[], categories:[] };
  const noop = () => {};
  const backup = createBackup({
    $:() => null, TABLES:{ products:'id', categories:'id' }, state, queueList:async () => pending,
    requirePin:async () => true, buildStateWriteOps:() => [], idbWrite:async ops => { writes.push(ops); },
    bumpDataVersion:noop, saveProductGroups:noop, renderCategories:noop, renderSaleProducts:noop,
    productManagement:{ renderProducts:noop }, renderCustomers:noop, renderSettings:noop, renderCart:noop, refreshReportsIfVisible:noop
  });
  return { backup, state, writes };
}
const file = queue => ({ text:async () => JSON.stringify({ format:'SMART-POS-BACKUP', state:{ products:[{ id:'p' }], categories:[] }, queue }) });

test('restore is refused while this device has unsent work', async () => {
  const { backup, writes } = setup([{ id:'q', type:'sale' }]);
  await assert.rejects(backup.restoreBackup(file([])), /ค้างซิงก์/);
  assert.equal(writes.length, 0);
});

test('restore pauses sync and does not replay delete commands', async () => {
  const { backup, state, writes } = setup();
  await backup.restoreBackup(file([{ id:'a', type:'sale' }, { id:'b', type:'delete-entity' }]));
  assert.equal(state.syncPaused, true);
  assert.deepEqual(writes[0].find(op => op.store === 'queue').put.map(x => x.id), ['a']);
});
