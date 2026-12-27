import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const sql = readFileSync(new URL('../SMART-POS-setup 2.sql', import.meta.url), 'utf8').toLowerCase();
test('installer contains actual business tables and RPCs', () => {
  for (const name of ['applied_operations','bill_returns','bills','bill_items','purchase_orders','cash_entries'])
    assert.match(sql, new RegExp(`create table if not exists public\\.${name}\\s*\\(`));
  for (const name of ['create_sale','process_return','receive_goods','bootstrap_first_owner'])
    assert.match(sql, new RegExp(`create or replace function public\\.${name}\\s*\\(`));
});
test('installer has a single outer transaction and owner bootstrap', () => {
  assert.equal((sql.match(/^begin;$/gm)||[]).length,1);
  assert.equal((sql.match(/^commit;$/gm)||[]).length,1);
  assert.match(sql,/create or replace function public\.bootstrap_first_owner\(/);
});
test('installer provisions private delivery-note storage and owner policies', () => {
  assert.match(sql,/insert into storage\.buckets[\s\S]*?'delivery-notes','delivery-notes', false/);
  assert.match(sql,/smart_pos_notes_insert[\s\S]*?public\.is_pos_owner\(\)/);
  assert.match(sql,/smart_pos_notes_select[\s\S]*?public\.is_pos_owner\(\)/);
});
