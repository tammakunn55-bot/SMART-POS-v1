import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const sql = readFileSync(new URL('../SMART-POS-setup 2.sql', import.meta.url), 'utf8').toLowerCase();
const sale = sql.slice(sql.indexOf('create or replace function public.create_sale('), sql.indexOf('create or replace function public.process_return('));
test('sale requires authenticated owner and validates inputs', () => {
  assert.match(sale,/perform require_owner\(\)/);
  assert.match(sale,/auth_user_id = auth\.uid\(\)/);
  assert.match(sale,/p_payment_method not in \('cash','transfer','credit'\)/);
  assert.match(sale,/jsonb_typeof\(p_items\)/);
  assert.match(sale,/v_discount > v_subtotal/);
  assert.match(sale,/abs\(v_total - p_expected_total\) > 0\.01/);
});
test('sale uses idempotency, locks and fractional stock', () => {
  assert.match(sale,/insert into applied_operations\(op_ref\)/);
  assert.match(sale,/on conflict \(op_ref\) do nothing/);
  assert.match(sale,/order by id for update/);
  assert.match(sale,/stock_quantity >= v_qty \/ v_ratio/);
});
test('credit sale locks customer and enforces limit', () => {
  assert.match(sale,/is_active for update/);
  assert.match(sale,/debt \+ v_total > credit_limit/);
  assert.match(sale,/update customers set debt = debt \+ v_total/);
});
