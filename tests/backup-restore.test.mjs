import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackup } from '../src/features/backup.js';

globalThis.confirm = () => true;
globalThis.alert = () => {};

function setup(pending = [], failRestore = false) {
  const writes = [];
  const queue = [...pending];
  const state = { ownerId:'o', ownerPinHash:'h', products:[], categories:[] };
  const noop = () => {};
  const backup = createBackup({
    confirmOwner:async () => true, $:() => null, TABLES:{ products:'id', categories:'id' }, state,
    queueList:async () => [...queue],
    restoreStateAndQueue:async operations => {
      if (failRestore) throw new Error('local database write failed');
      writes.push(operations);
      queue.splice(0, queue.length, ...operations.map(operation => ({ ...operation, type:operation.type })));
    },
    pauseSync:async () => { state.syncPaused = true; },
    bumpDataVersion:noop, saveProductGroups:noop, renderCategories:noop, renderSaleProducts:noop,
    productManagement:{ renderProducts:noop }, renderCustomers:noop, renderSettings:noop, renderCart:noop, refreshReportsIfVisible:noop
  });
  return { backup, state, writes, queue };
}
const file = queue => ({ name:'backup.json', text:async () => JSON.stringify({ format:'SMART-POS-BACKUP', state:{ products:[{ id:'p' }], categories:[] }, queue }) });

test('restore is refused while this device has unsent work', async () => {
  const { backup, writes } = setup([{ id:'q', type:'sale' }]);
  await assert.rejects(backup.restoreBackup(file([])), /ค้างซิงก์/);
  assert.equal(writes.length, 0);
});

test('restore pauses sync and does not replay delete commands', async () => {
  const { backup, state, writes, queue } = setup();
  await backup.restoreBackup(file([{ id:'a', type:'sale' }, { id:'b', type:'delete-entity' }]));
  assert.equal(state.syncPaused, true);
  assert.deepEqual(queue.map(item => item.type), ['sale']);
  assert.equal(writes.length, 1);
});

test('restore rolls back in-memory state when the local transaction fails', async () => {
  const { backup, state } = setup([], true);
  await assert.rejects(backup.restoreBackup(file([])), /local database write failed/);
  assert.deepEqual(state.products, []);
  assert.equal(state.syncPaused, true);
});
