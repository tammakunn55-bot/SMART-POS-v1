import test from 'node:test';
import assert from 'node:assert/strict';
import { validateUniqueSku, validateUniqueBarcode, validateCategoryIds } from '../src/features/product-validation.js';

const products = [{ id:'p1', code:'SKU-1', variants:[{ id:'v1', barcode:'8850001', sku:'INNER-1', fractions:[{ id:'f1', barcode:'8850002' }] }] }];
const categories = [{ id:'c1' }, { id:'c2' }];

test('SKU uniqueness is case-insensitive and permits the current product', () => {
  assert.throws(() => validateUniqueSku(products, 'sku-1'), /ซ้ำ/);
  assert.equal(validateUniqueSku(products, 'SKU-1', { exceptProductId:'p1' }), true);
  assert.equal(validateUniqueSku(products, ''), true);
});

test('barcode rule checks variant, SKU and fraction codes consistently', () => {
  assert.throws(() => validateUniqueBarcode(products, '8850001'), /ซ้ำ/);
  assert.throws(() => validateUniqueBarcode(products, 'inner-1'), /ซ้ำ/);
  assert.throws(() => validateUniqueBarcode(products, '8850002'), /ซ้ำ/);
  assert.equal(validateUniqueBarcode(products, '8850001', { exceptProductId:'p1', exceptVariantId:'v1', allowCurrentVariantValues:true }), true);
  assert.throws(() => validateUniqueBarcode(products, '8850001', { exceptProductId:'p1', exceptVariantId:'v1' }), /ซ้ำ/);
});

test('category IDs must exist and are de-duplicated', () => {
  assert.deepEqual(validateCategoryIds(categories, ['c1','c1','c2']), ['c1','c2']);
  assert.throws(() => validateCategoryIds(categories, ['missing']), /ไม่มีอยู่/);
});
