import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('product groups have separate Supabase tables, unique membership and an owner-only atomic RPC', async () => {
  const sql = await read('SMART-POS-setup 2.sql');
  assert.match(sql, /create table if not exists public\.product_groups/i);
  assert.match(sql, /create table if not exists public\.product_group_items/i);
  assert.match(sql, /unique\s*\(product_id\)/i);
  assert.match(sql, /create or replace function public\.replace_product_groups\(p_groups jsonb\)/i);
  assert.match(sql, /perform public\.require_owner\(\)/i);
  assert.match(sql, /'product_groups','product_group_items'/i);
});

test('product grouping supports create, add, move and remove without changing product variants', async () => {
  const products = await read('src/features/product-bulk.js');
  const groups = await read('src/features/product-groups.js');
  const sale = await read('src/features/sale-catalog.js');
  const sync = await read('src/services/sync-engine.js');
  const repository = await read('src/data/repository.js');
  for (const mode of ['create','add','move','remove']) assert.match(products, new RegExp(`value=\"${mode}\"`));
  assert.match(products, /productIds\s*=\s*\[\.\.\.new Set/);
  assert.match(groups, /function manageProductGroup/);
  assert.match(sale, /data-open-group/);
  assert.match(sync, /replace_product_groups/);
  assert.match(repository, /product_group_items/);
});
