import test from 'node:test';
import assert from 'node:assert/strict';
import { createProductBulk } from '../src/features/product-bulk.js';
import { captureState } from '../src/data/state-rollback.js';

function fixture({ failSave = false, failCommit = false } = {}) {
  const products = [
    { id:'p1', categoryIds:['old'], variants:[{ id:'v1', stock:8, stockSeeded:true }] },
    { id:'p2', categoryIds:['old'], variants:[{ id:'v2', stock:4, stockSeeded:true }] }
  ];
  const categories = [];
  const state = { products, categories };
  const picked = new Set(['p1','p2']);
  let version = 0;
  const ctx = {
    $: () => ({ textContent:'', checked:false, hidden:false, open:false }),
    esc: String, newId:()=>'op-1', state, picked,
    saveState: async () => { if (failSave) throw new Error('local write failed'); },
    bumpDataVersion:() => { version++; },
    commitOperationState: async () => { if (failCommit) throw new Error('atomic commit failed'); },
    listQueuedOperations:async()=>[], safeSync:async()=>{},
    refreshFromServer:async()=>{}, renderCategories:()=>{}, renderSettings:()=>{},
    renderSaleProducts:()=>{}, renderProducts:()=>{}, modalForm:()=>{},
    getProductGroups:()=>[], saveProductGroups:()=>{}, getPageIds:()=>[],
    captureState, requirePin:async()=>true, alert:()=>{}, confirm:()=>true,
    normalizeName:x=>String(x).trim().toLowerCase(), categoryLabel:x=>x.name,
    refreshProductGroupsBar:()=>{}
  };
  return { api:createProductBulk(ctx), state, picked, getVersion:()=>version };
}

test('bulk category creation removes the newly inserted category when product save fails', async () => {
  const f = fixture({ failSave:true });
  const created = { id:'new-category', name:'New' };
  f.state.categories.push(created);
  await assert.rejects(
    f.api.applyBulk(product => { product.categoryIds = [created.id]; }, created),
    /local write failed/
  );
  assert.deepEqual(f.state.categories, []);
  assert.deepEqual(f.state.products.map(p=>p.categoryIds), [['old'],['old']]);
  assert.ok(f.getVersion() > 0);
  assert.equal(f.picked.size, 2);
});

test('bulk stock failure restores every selected variant and invalidates the data version', async () => {
  const f = fixture({ failCommit:true });
  await assert.rejects(f.api.setSelectedStock(20), /atomic commit failed/);
  assert.deepEqual(f.state.products.map(p=>p.variants[0].stock), [8,4]);
  assert.ok(f.getVersion() > 0);
  assert.equal(f.picked.size, 2);
});

test('successful bulk stock sets all selected active variants and clears selection', async () => {
  const f = fixture();
  await f.api.setSelectedStock(12);
  assert.deepEqual(f.state.products.map(p=>p.variants[0].stock), [12,12]);
  assert.equal(f.picked.size, 0);
});
