import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const source = await readFile(new URL('../src/features/product-editor.js', import.meta.url), 'utf8');
const tableSource = await readFile(new URL('../src/features/products.js', import.meta.url), 'utf8');
test('product rows open a single management entry point', () => {
  assert.match(tableSource, /data-manage-product=/);
  assert.match(source, /function manageProduct\(/);
  assert.match(source, /data-manage-edit=/);
  assert.match(source, /data-manage-stock=/);
});
test('variant removal is reversible and does not splice variants', () => {
  assert.match(source, /variant\.active = !closing/);
  assert.match(source, /รุ่นนี้อยู่ในตะกร้า/);
  assert.doesNotMatch(source, /variants\.splice\(/);
});
test('new variants validate duplicate names and barcode', () => {
  assert.match(source, /ชื่อรุ่นนี้มีอยู่แล้ว/);
  assert.match(source, /assertUniqueBarcode\(newBarcode\);/);
});
