import test from 'node:test';
import assert from 'node:assert/strict';

test('หน้าจัดการสินค้า init และ render ได้โดยไม่เจอตัวแปรที่ไม่ได้ประกาศ', async () => {
  globalThis.alert = globalThis.confirm = globalThis.prompt = () => {};
  globalThis.localStorage = { getItem:() => null, setItem() {} };
  const elements = new Map();
  const element = () => ({ value:'', innerHTML:'', dataset:{}, addEventListener() {}, querySelectorAll:() => [], classList:{ add() {}, remove() {}, toggle() {} }, setAttribute() {} });
  const $ = id => elements.get(id) || elements.set(id, element()).get(id);
  globalThis.document = { querySelector:element, querySelectorAll:() => [], getElementById:$, addEventListener() {} };
  const { createProducts } = await import('../src/features/products.js');
  const management = createProducts({ $, esc:String, money:String, debounce:fn => fn, state:{ products:[], categories:[] }, getProductGroups:() => [] });
  assert.doesNotThrow(() => { management.init(); management.renderProducts(); });
});

test('product rows reuse the sorted index until the catalog data version changes', async () => {
  globalThis.alert = globalThis.confirm = globalThis.prompt = () => {};
  globalThis.localStorage = { getItem:() => null, setItem() {} };
  const elements = new Map();
  const element = () => ({ value:'', innerHTML:'', dataset:{}, addEventListener() {}, querySelectorAll:() => [], classList:{ add() {}, remove() {}, toggle() {} }, setAttribute() {} });
  const $ = id => elements.get(id) || elements.set(id, element()).get(id);
  globalThis.document = { querySelector:element, querySelectorAll:() => [], getElementById:$, addEventListener() {} };
  const { createProducts } = await import('../src/features/products.js');
  let version = 1, nameReads = 0;
  const product = (id, name) => {
    const row = { id, code:id, variants:[] };
    Object.defineProperty(row, 'name', { get() { nameReads++; return name; } });
    return row;
  };
  const management = createProducts({
    $, esc:String, money:String, debounce:fn => fn, state:{ products:[product('a','Alpha'), product('b','Beta')], categories:[] },
    getDataVersion:() => version, getProductGroups:() => []
  });
  management.init();
  management.renderProducts();
  const afterFirstRender = nameReads;
  management.renderProducts();
  assert.equal(nameReads - afterFirstRender, 2, 'second render should only read names to build the visible rows');
  const afterCachedRender = nameReads;
  version++;
  management.renderProducts();
  assert.ok(nameReads - afterCachedRender > 2, 'a version change should rebuild the sorted row index');
});

test('product search reuses normalized text between renders', async () => {
  globalThis.alert = globalThis.confirm = globalThis.prompt = () => {};
  globalThis.localStorage = { getItem:() => null, setItem() {} };
  const elements = new Map();
  const element = () => ({ value:'', innerHTML:'', dataset:{}, addEventListener() {}, querySelectorAll:() => [], classList:{ add() {}, remove() {}, toggle() {} }, setAttribute() {} });
  const $ = id => elements.get(id) || elements.set(id, element()).get(id);
  globalThis.document = { querySelector:element, querySelectorAll:() => [], getElementById:$, addEventListener() {} };
  const { createProducts } = await import('../src/features/products.js');
  let nameReads = 0;
  const product = (id, name) => {
    const row = { id, code:id, variants:[] };
    Object.defineProperty(row, 'name', { get() { nameReads++; return name; } });
    return row;
  };
  const management = createProducts({
    $, esc:String, money:String, debounce:fn => fn, state:{ products:[product('a','Alpha'), product('b','Beta')], categories:[] },
    getDataVersion:() => 1, getProductGroups:() => []
  });
  management.init();
  $('product-filter').value = 'alpha';
  management.renderProducts();
  nameReads = 0;
  management.renderProducts();

  assert.equal(nameReads, 1, 'only the matching visible row should read its product name');
});
