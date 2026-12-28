import test from 'node:test';
import assert from 'node:assert/strict';
import { createProductEditor } from '../src/features/product-editor.js';

function setup(products = [], initialGroups = [], saveState = async () => {}) {
  const state = { products };
  let groups = initialGroups;
  let saveProduct;
  let productId = 0;
  let id = 0;
  const nameInput = { value:'', addEventListener(type, handler) { this[type] = handler; } };
  const groupModeInput = { value:'none', addEventListener() {} };
  const suggestionHost = { classList:{ toggle() {} }, innerHTML:'' };
  const suggestedOption = { hidden:true, textContent:'' };
  const formRoot = {
    querySelector(selector) {
      if (selector === '[name="name"]') return nameInput;
      if (selector === '[name="groupMode"]' || selector === '[data-suggested-group-option]') return selector.includes('suggested') ? suggestedOption : groupModeInput;
      return null;
    }
  };
  const feature = createProductEditor({
    $:selector => ({
      'data-form':formRoot,
      'add-group-mode':groupModeInput,
      'add-product-group-suggestion':suggestionHost
    }[selector]),
    esc:String,
    state,
    addProduct:values => {
      const product = { id:`p${++productId}`, name:values.name, code:values.code, active:true, variants:[{ id:`v${productId}`, active:true }] };
      state.products.push(product);
      return product;
    },
    saveState,
    bumpDataVersion:() => {},
    safeSync:async () => {},
    renderProducts:() => {},
    renderSaleProducts:() => {},
    modalForm:(title, html, onSave) => { saveProduct = onSave; },
    getProductGroups:() => groups,
    saveProductGroups:next => { groups = next; },
    refreshProductGroupsBar:() => {},
    newId:() => `id${++id}`,
    roundMoney:Number,
    normalizeName:value => String(value || '').trim().toLowerCase(),
    categoryFields:() => '',
    readCategoryChoice:() => [],
    readTags:() => [],
    parseNonNegative:(value, label, fallback = 0) => {
      if (String(value ?? '').trim() === '') return fallback;
      const number = Number(value);
      if (!Number.isFinite(number) || number < 0) throw new Error(`${label} invalid`);
      return number;
    },
    assertUniqueProductCode:() => {},
    assertUniqueBarcode:() => {}
  });
  feature.addProductDialog();
  return {
    state,
    get groups() { return groups; },
    saveProduct,
    nameInput,
    suggestedOption,
    suggestionHost,
    groupModeInput
  };
}

const form = values => ({ get:key => values[key] ?? '', getAll:() => [] });
const productFields = {
  name:'เสื้อยืด L',
  code:'shirt-l',
  cost:'10',
  price:'20',
  stock:'3',
  variant:'ปกติ',
  categoryChoice:'',
  tags:'',
  groupMode:'suggested'
};

test('adding a different SKU can join the confirmed group suggested from a trailing size', async () => {
  const first = { id:'s', name:'เสื้อยืด S', active:true, variants:[{ id:'vs', active:true }] };
  const second = { id:'m', name:'เสื้อยืด M', active:true, variants:[{ id:'vm', active:true }] };
  const app = setup([first, second]);

  app.nameInput.value = 'เสื้อยืด L';
  app.nameInput.input();
  assert.equal(app.suggestedOption.hidden, false);
  assert.match(app.suggestedOption.textContent, /2 สินค้า/);

  await app.saveProduct(form(productFields));

  assert.equal(app.state.products[2].code, 'shirt-l');
  assert.equal(app.state.products[2].variants.length, 1);
  assert.equal(app.groups.length, 1);
  assert.deepEqual(new Set(app.groups[0].productIds), new Set(['s', 'm', 'p1']));
  assert.equal(app.groups[0].name, 'เสื้อยืด');
});

test('suggested grouping does not auto-apply when the user leaves grouping disabled', async () => {
  const existing = { id:'s', name:'เสื้อยืด S', active:true, variants:[{ id:'vs', active:true }] };
  const app = setup([existing]);

  await app.saveProduct(form({ ...productFields, groupMode:'none' }));

  assert.equal(app.state.products.length, 2);
  assert.deepEqual(app.groups, []);
});

test('suggested grouping refuses to merge products already assigned to different groups', async () => {
  const first = { id:'s', name:'เสื้อยืด S', active:true, variants:[{ id:'vs', active:true }] };
  const second = { id:'m', name:'เสื้อยืด M', active:true, variants:[{ id:'vm', active:true }] };
  const app = setup([first, second], [
    { id:'g1', name:'เสื้อ S', productIds:['s'] },
    { id:'g2', name:'เสื้อ M', productIds:['m'] }
  ]);

  await assert.rejects(app.saveProduct(form(productFields)), /หลายกลุ่ม/);
  assert.equal(app.state.products.length, 2);
  assert.equal(app.groups.length, 2);
});

test('failed product persistence restores the original shared-card membership', async () => {
  const existing = { id:'s', name:'เสื้อยืด S', active:true, variants:[{ id:'vs', active:true }] };
  const app = setup([existing], [], async () => { throw new Error('storage failed'); });

  await assert.rejects(app.saveProduct(form(productFields)), /storage failed/);
  assert.deepEqual(app.state.products, [existing]);
  assert.deepEqual(app.groups, []);
});
