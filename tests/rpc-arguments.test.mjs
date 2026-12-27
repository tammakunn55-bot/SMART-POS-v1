import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const sql = readFileSync(new URL('../SMART-POS-setup 2.sql', import.meta.url),'utf8');
// Named arguments sent by the current client (PostgREST RPC contract).
const contracts = {
 bootstrap_first_owner:'p_name p_pin', replace_product_links:'p_product_ids p_links', replace_product_fractions:'p_variant_ids p_fractions',
 seed_variant_stock:'p_items', seed_customer_debt:'p_items',
 create_sale:'p_bill_number p_customer_id p_user_id p_discount_amount p_tax_amount p_payment_method p_items p_allow_negative p_tax_mode p_expected_total p_sold_at',
 process_return:'p_bill_id p_items p_full_return p_return_ref p_at',
 adjust_stock:'p_variant_id p_mode p_value p_reason p_op_ref',
 receive_goods:'p_client_ref p_supplier_id p_doc_ref p_terms p_received_at p_items p_delivery_note_paths',
 receive_customer_payment:'p_customer_id p_amount p_op_ref p_payment_method p_reference p_at',
 pay_payable:'p_payable_id p_op_ref p_payment_method p_at',
 record_cash_entry:'p_type p_income p_expense p_description p_op_ref p_at',
 delete_entity:'p_kind p_id p_note', report_summary:'p_from p_to p_check_refs'
};
for (const [name, args] of Object.entries(contracts)) test(`RPC ${name}: named SQL parameters`, () => {
 const match = sql.match(new RegExp(`create or replace function public\\.${name}\\s*\\(([^)]*)\\)`, 'i'));
 assert.ok(match, `missing ${name}`);
 const actual = match[1].split(',').map(s=>s.trim().split(/\s+/)[0]).sort();
 assert.deepEqual(actual,args.split(' ').sort());
});
