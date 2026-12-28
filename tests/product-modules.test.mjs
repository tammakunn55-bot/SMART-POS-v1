import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/features');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

test('product implementations are physically separated into four modules', () => {
  const products = read('products.js');
  const bulk = read('product-bulk.js');
  const groups = read('product-groups.js');
  const editor = read('product-editor.js');
  const actions = read('product-actions.js');
  for (const name of ['applyBulk','setSelectedStock','setProductsAvailability','deactivateSelectedProducts','openBulk']) {
    assert.match(bulk, new RegExp('function ' + name + '\\b'));
    assert.doesNotMatch(products, new RegExp('function ' + name + '\\b'));
  }
  for (const name of ['refreshProductGroupsBar','manageProductGroup']) assert.match(groups, new RegExp('function ' + name + '\\b'));
  for (const name of ['manageProduct','addMissingVariant','editProduct','addProductDialog','compressImageToDataUrl']) assert.match(editor, new RegExp('function ' + name + '\\b'));
  for (const name of ['deleteProductPermanently','adjustStock','setStock']) assert.match(actions, new RegExp('function ' + name + '\\b'));
});

test('each product module exports a factory and products controller composes all four', () => {
  for (const file of ['product-bulk.js','product-groups.js','product-editor.js','product-actions.js']) assert.match(read(file), /export function createProduct/);
  const products = read('products.js');
  for (const name of ['createProductBulk','createProductGroups','createProductEditor','createProductActions']) assert.match(products, new RegExp(name + '\\(ctx\\)'));
});


test('createProducts composes the extracted modules and preserves the public command API', async () => {
  const { createProducts } = await import('../src/features/products.js');
  const previous = { localStorage:globalThis.localStorage, alert:globalThis.alert, confirm:globalThis.confirm, prompt:globalThis.prompt };
  globalThis.localStorage = { getItem:() => null, setItem:() => {} };
  globalThis.alert = () => {};
  globalThis.confirm = () => true;
  globalThis.prompt = () => null;
  try {
    const noop = () => {};
    const feature = createProducts({
      $:() => ({}), esc:String, money:String, newId:() => 'test-id', roundMoney:Number,
      debounce:fn => fn, state:{ products:[], categories:[] }, addProduct:() => ({}), addCategory:() => ({}),
      saveState:async () => {}, bumpDataVersion:noop, commitOperationState:async () => ({}),
      listQueuedOperations:async () => [], safeSync:async () => {}, refreshFromServer:async () => {},
      renderCategories:noop, renderSettings:noop, renderSaleProducts:noop, modalForm:noop,
      getVariantRows:() => [], getProductGroups:() => [], saveProductGroups:noop
    });
    for (const method of ['applyBulk','setSelectedStock','setProductsAvailability','deactivateSelectedProducts','openBulk','refreshProductGroupsBar','manageProductGroup','manageProduct','addMissingVariant','editProduct','addProductDialog','deleteProductPermanently','adjustStock','setStock']) {
      assert.equal(typeof feature[method], 'function', `${method} should remain available`);
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  }
});

test('product editor receives captureState for variant operations and rolls back failed saves', () => {
  const editor = read('product-editor.js');
  assert.match(editor, /createProductEditor\(ctx\)\s*\{\s*const \{[^}]*captureState/);
  assert.match(editor, /const rollback = captureState\(product\)/);
  assert.match(editor, /catch \(error\) \{\s*rollback\(\);\s*bumpDataVersion\(\);\s*throw error;/);
  assert.match(editor, /state\.products\.splice\(index, 1\)/);
});

test('stock action rejects invalid values before requesting PIN or mutating state', async () => {
  const { createProductActions } = await import('../src/features/product-actions.js');
  let pinRequests = 0;
  const feature = createProductActions({
    state:{}, saveState:async()=>{}, bumpDataVersion:()=>{}, commitOperationState:async()=>{},
    safeSync:async()=>{}, renderProducts:()=>{}, renderSaleProducts:()=>{}, newId:()=> 'op',
    requirePin:async()=>{ pinRequests++; return true; }, captureState:()=>()=>{}, findVariant:()=>({}),
    alert:()=>{}, prompt:()=>null, confirm:()=>true, picked:new Set(), listQueuedOperations:async()=>[]
  });
  await assert.rejects(feature.setStock({id:'p'}, {id:'v',stock:4}, -8, 'ADD', 'test'), /จำนวนสต็อกคงเหลือไม่ถูกต้อง/);
  await assert.rejects(feature.setStock({id:'p'}, {id:'v',stock:4}, NaN, 'SET', 'test'), /ข้อมูลการปรับสต็อกไม่ถูกต้อง/);
  assert.equal(pinRequests, 0);
});

test('bulk stock action rejects invalid values before changing selected products', async () => {
  const { createProductBulk } = await import('../src/features/product-bulk.js');
  const feature = createProductBulk({
    state:{ products:[] }, picked:new Set(), captureState:()=>()=>{}, requirePin:async()=>true,
    commitOperationState:async()=>{}, saveState:async()=>{}, bumpDataVersion:()=>{},
    renderProducts:()=>{}, renderSaleProducts:()=>{}, safeSync:async()=>{}, alert:()=>{}
  });
  await assert.rejects(feature.setSelectedStock(-1), /จำนวนสต็อกต้องเป็นตัวเลข/);
  await assert.rejects(feature.setSelectedStock(Infinity), /จำนวนสต็อกต้องเป็นตัวเลข/);
});
