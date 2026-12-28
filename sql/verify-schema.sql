-- SMART-POS schema 104: read-only catalog checks.
-- Run in Supabase SQL Editor. Does not change data or policies.
-- SQL Editor has no end-user JWT; this does NOT test RLS as a logged-in user.
with expected(name) as (values
 ('app_users'),('categories'),('products'),('product_variants'),('product_fractions'),
 ('product_categories'),('product_deletions'),('product_groups'),('product_group_items'),('customers'),('suppliers'),('bills'),
 ('bill_items'),('bill_returns'),('purchase_orders'),('purchase_order_items'),
 ('accounts_payable'),('customer_payments'),('cash_entries'),('stock_adjustments'),('applied_operations')
)
select e.name, c.oid is not null as present, coalesce(c.relrowsecurity,false) as rls_enabled
from expected e left join pg_namespace n on n.nspname='public'
left join pg_class c on c.relnamespace=n.oid and c.relname=e.name and c.relkind in ('r','p')
order by e.name;

-- Review signatures and execution privileges against the client contract.
select p.proname, pg_get_function_identity_arguments(p.oid) as arguments,
       has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated_execute,
       has_function_privilege('anon',p.oid,'EXECUTE') as anon_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in (
 'pos_schema_version','is_pos_owner','bootstrap_first_owner','replace_product_links','replace_product_groups',
 'seed_variant_stock','seed_customer_debt','create_sale','process_return','adjust_stock',
 'receive_goods','receive_customer_payment','pay_payable','record_cash_entry','delete_entity','report_summary')
order by p.proname, arguments;

select schemaname, tablename, policyname, roles, cmd, qual, with_check
from pg_policies where schemaname='public' and tablename in (
 'app_users','categories','products','product_variants','product_fractions','product_categories','product_groups','product_group_items',
 'product_deletions','customers','suppliers','bills','bill_items','bill_returns','purchase_orders',
 'purchase_order_items','accounts_payable','customer_payments','cash_entries','stock_adjustments','applied_operations')
order by tablename,policyname;
