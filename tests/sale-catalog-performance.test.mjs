import test from 'node:test';
import assert from 'node:assert/strict';
import { createSaleCatalog } from '../src/features/sale-catalog.js';

test('ungrouped sale render assigns catalog entries to groups in one pass', () => {
  const productCount = 400;
  const groupCount = 20;
  let productIdReads = 0;
  const products = Array.from({ length:productCount }, (_, index) => {
    const product = {
      name:`สินค้า ${index}`, categoryIds:[], variants:[{ id:`v${index}`, active:true, price:index + 1, stock:1 }]
    };
    Object.defineProperty(product, 'id', { get() { productIdReads++; return `p${index}`; } });
    return product;
  });
  const groups = Array.from({ length:groupCount }, (_, groupIndex) => ({
    id:`g${groupIndex}`,
    name:`กลุ่ม ${groupIndex}`,
    productIds:Array.from({ length:10 }, (_, memberIndex) => `p${groupIndex * 10 + memberIndex}`)
  }));
  const elements = new Map();
  const element = value => ({
    value, innerHTML:'', textContent:'', disabled:false,
    classList:{ toggle() {}, add() {}, remove() {} },
    scrollIntoView() {}
  });
  elements.set('sale-search', element(''));
  elements.set('sale-page-size', element('50'));
  for (const id of ['sale-group-banner','sale-group-name','sale-products','sale-page-label','sale-page-prev','sale-page-next','sale-pager']) {
    elements.set(id, element(''));
  }
  const catalog = createSaleCatalog({
    $:id => elements.get(id),
    esc:String,
    state:{ products, categories:[] },
    money:String,
    getDataVersion:() => 1,
    getProductGroups:() => groups
  });

  catalog.renderSaleProducts();

  assert.equal((elements.get('sale-products').innerHTML.match(/group-card/g) || []).length, groupCount);
  assert.ok(productIdReads <= productCount * 2, `expected linear product-id reads, got ${productIdReads}`);
});
