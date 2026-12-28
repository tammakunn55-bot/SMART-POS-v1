-- SMART-POS v1.0.17: run once in Supabase SQL Editor before deploying.
-- Non-destructive: existing category links remain unchanged.
begin;
alter table public.products add column if not exists tags text[] not null default '{}';
-- Protect linked categories even when an older client attempts deletion.
create or replace function public.guard_used_category_delete() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.product_categories where category_id = old.id)
     or exists (select 1 from public.categories where parent_id = old.id) then
    raise exception 'กรุณาย้ายสินค้าและหมวดหมู่ย่อยก่อนลบหมวดหมู่';
  end if;
  return old;
end $$;
drop trigger if exists guard_used_category_delete on public.categories;
create trigger guard_used_category_delete before delete on public.categories
for each row execute function public.guard_used_category_delete();
revoke all on function public.guard_used_category_delete() from public;
notify pgrst, 'reload schema';
commit;
