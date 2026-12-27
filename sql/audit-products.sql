-- Read-only: inspect product completeness in Supabase. No data is modified.
select p.id,p.sku,p.name,
 not exists(select 1 from public.product_variants v where v.product_id=p.id) as missing_variant,
 not exists(select 1 from public.product_categories c where c.product_id=p.id) as missing_category,
 (select count(*) from public.product_variants v where v.product_id=p.id and v.price=0) as zero_price_variants
from public.products p
where not exists(select 1 from public.product_variants v where v.product_id=p.id)
   or not exists(select 1 from public.product_categories c where c.product_id=p.id)
   or exists(select 1 from public.product_variants v where v.product_id=p.id and v.price=0)
order by p.name;
