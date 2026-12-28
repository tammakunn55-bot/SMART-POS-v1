import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const read = p => readFile(new URL('../' + p, import.meta.url), 'utf8');
test('product groups and categories are separate and injected', async () => {
  const p = await read('src/features/products.js');
  const editor = await read('src/features/product-editor.js');
  assert.match(p, /getVariantRows, getProductGroups, saveProductGroups/);
  assert.match(p, /groupProductIds\.has\(product\.id\)/);
  assert.match(editor, /product\.categoryIds = readCategoryChoice\(form, product\)/);
  assert.doesNotMatch(p, /renderProductGroupsSafe/);
});
test('bulk controls are selection-driven and filters adjacent to table', async () => {
  const h = await read('index.html'), p = await read('src/features/product-bulk.js');
  assert.match(h, /<details hidden class="card stack product-bulk-panel"/);
  assert.match(h, /<\/details>\s*<details class="card stack"[^>]*><summary>จัดการกลุ่มการ์ดหน้าขาย/);
  assert.match(p, /panel.hidden = picked.size === 0/);
});
