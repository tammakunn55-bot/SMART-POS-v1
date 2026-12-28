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
