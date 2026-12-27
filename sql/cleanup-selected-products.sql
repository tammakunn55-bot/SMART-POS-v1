-- SMART-POS 1.0.12: OPTIONAL, manual cleanup of explicitly selected empty products.
-- Supabase SQL Editor, backup first; stop all devices/sync before running.
-- Default ROLLBACK: inspect results first. Never use to wipe all shop data.
-- Only add UUIDs you have personally confirmed are obsolete. Empty by default.
begin;
create temporary table selected_old_products (id uuid primary key) on commit drop;
-- Example (replace with actual UUIDs, then uncomment):
-- insert into selected_old_products values ('00000000-0000-0000-0000-000000000000');
-- Preview selected rows and whether they are eligible. Never deletes variants or history.
select p.id,p.sku,p.name,
 exists(select 1 from public.product_variants v where v.product_id=p.id) as has_variants,
 exists(select 1 from public.bill_items b where b.product_id=p.id) as has_sales,
 exists(select 1 from public.purchase_order_items i where i.product_id=p.id) as has_purchases,
 exists(select 1 from public.product_categories c where c.product_id=p.id) as has_categories
from public.products p join selected_old_products s on s.id=p.id;
-- Optional deletion of explicitly selected empty products ONLY.
-- Run only after a verified backup, with all devices offline and queues drained.
-- No variants, category links, sale or purchase history allowed.
-- Tombstones prevent ordinary sync from recreating the product; old devices
-- must still be refreshed before resuming sync. Review the returned IDs.
with removed as (
 delete from public.products p using selected_old_products s
 where p.id=s.id
 and not exists(select 1 from public.product_variants v where v.product_id=p.id)
 and not exists(select 1 from public.product_categories c where c.product_id=p.id)
 and not exists(select 1 from public.bill_items b where b.product_id=p.id)
 and not exists(select 1 from public.purchase_order_items i where i.product_id=p.id)
 returning p.id
)
insert into public.product_deletions(product_id,note)
select id,'Manual cleanup of confirmed empty product' from removed
on conflict(product_id) do update set note=excluded.note,updated_at=now()
returning product_id;
-- Default ROLLBACK. Change to COMMIT only after reviewing the preview and
-- confirming the exact IDs. With the default empty selection nothing is deleted.
rollback;
