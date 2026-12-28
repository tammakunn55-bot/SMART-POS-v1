import test from 'node:test';
import assert from 'node:assert/strict';
import { createProductBulk } from '../src/features/product-bulk.js';
import { createProductActions } from '../src/features/product-actions.js';
import { captureState } from '../src/data/state-rollback.js';

const quiet = () => {};

test('bulk mutation rolls back every earlier product if a later transformation throws', async () => {
  const first = { id:'p1', name:'A', price:10, dirty:false, editRev:0 };
  const second = { id:'p2', name:'B', price:20, dirty:false, editRev:0 };
  const state = { products:[first, second] };
  const picked = new Set(['p1','p2']);
  let version = 0;
  let saves = 0;
  const feature = createProductBulk({
    state, picked, captureState, bumpDataVersion:() => version++,
    saveState:async () => { saves++; },
    renderCategories:quiet, renderSettings:quiet, renderSaleProducts:quiet, renderProducts:quiet,
    safeSync:quiet, alert:quiet
  });

  await assert.rejects(feature.applyBulk(product => {
    product.price = 99;
    if (product.id === 'p2') throw new Error('invalid later item');
    return true;
  }), /invalid later item/);

  assert.equal(first.price, 10, 'first product must be restored');
  assert.equal(second.price, 20, 'second product must be restored');
  assert.equal(first.dirty, false);
  assert.equal(first.editRev, 0);
  assert.equal(saves, 0, 'partial bulk data must never be persisted');
  assert.equal(version, 1, 'invalidate any view that may have observed the attempted mutation');
  assert.equal(picked.size, 2, 'selection remains so the user can correct and retry');
});

test('stock operation rollback restores the in-memory variant when atomic commit fails', async () => {
  const product = { id:'p1', variants:[{ id:'v1', stock:5, stockSeeded:true }] };
  let version = 0;
  let pinRequests = 0;
  const feature = createProductActions({
    state:{}, saveState:async()=>{}, bumpDataVersion:() => version++,
    commitOperationState:async () => { throw new Error('IndexedDB transaction failed'); },
    safeSync:quiet, renderProducts:quiet, renderSaleProducts:quiet, newId:()=>'op-1',
    requirePin:async()=>{ pinRequests++; return true; }, captureState,
    findVariant:()=>({ product, variant:product.variants[0] }),
    alert:quiet, prompt:()=>null, confirm:()=>true, picked:new Set(),
    listQueuedOperations:async()=>[]
  });

  await assert.rejects(feature.setStock(product, product.variants[0], 3, 'ADD', 'test'), /IndexedDB transaction failed/);
  assert.equal(product.variants[0].stock, 5);
  assert.equal(pinRequests, 1);
  assert.equal(version, 2, 'version advances on mutation and rollback');
});

test('product modules keep bulk writes behind one save and expose the same factories', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/features');
  const source = fs.readFileSync(path.join(root, 'product-bulk.js'), 'utf8');
  assert.match(source, /await saveState\(\{ products: touched, categories: newCategory \? \[newCategory\] : \[\], meta: false \}\)/);
  assert.match(source, /catch \(error\) \{\s*rollback\(\);/);
});
