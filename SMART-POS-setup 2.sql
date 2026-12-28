-- SMART-POS v1.0.14 — ติดตั้งฐานข้อมูล Supabase (schema version 104)
-- วิธีใช้: Supabase > SQL Editor > วางทั้งไฟล์ > Run
-- ใช้กับโปรเจกต์ใหม่ (หรือรันซ้ำบนฐานที่ติดตั้งด้วยไฟล์นี้) ไม่ใช่ตัวอัปเกรดฐานข้อมูลรุ่นเก่า

begin;

-- 0) กันรันทับฐานข้อมูลรุ่นอื่น
do $$
declare v int;
begin
  if to_regclass('public.products') is null then return; end if;
  if to_regprocedure('public.pos_schema_version()') is not null then
    execute 'select public.pos_schema_version()' into v;
  end if;
  if coalesce(v,0) not in (102,103,104) then
    raise exception 'พบตารางของระบบรุ่นอื่นอยู่แล้ว กรุณาใช้โปรเจกต์ Supabase ใหม่';
  end if;
end $$;

-- 1) ตาราง -------------------------------------------------------------
create table if not exists public.app_users (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid not null unique references auth.users(id) on delete cascade,
  name text not null,
  pin_hash text,
  created_at timestamptz not null default now()
);

create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  parent_id uuid references public.categories(id) on delete set null deferrable initially deferred,
  name text not null,
  icon text not null default '📁',
  color text not null default '#4f46e5',
  display_order int not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  sku text,
  name text not null,
  min_stock_alert numeric(18,6) not null default 0,
  is_active boolean not null default true,
  updated_at timestamptz not null default now()
);

create table if not exists public.product_variants (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  variant_name text not null default 'ปกติ',
  barcode text,
  sku text,
  price numeric(14,2) not null default 0 check (price >= 0),
  cost_price numeric(14,4) not null default 0 check (cost_price >= 0),
  stock_quantity numeric(18,6) not null default 0,
  stock_seeded boolean not null default false,
  is_active boolean not null default true,
  updated_at timestamptz not null default now()
);

create table if not exists public.product_fractions (
  id uuid primary key default gen_random_uuid(),
  variant_id uuid not null references public.product_variants(id) on delete cascade,
  fraction_name text not null,
  quantity_ratio numeric(18,6) not null check (quantity_ratio > 0), -- จำนวนหน่วยย่อยต่อ 1 หน่วยหลัก
  price numeric(14,2) not null default 0 check (price >= 0),
  barcode text
);

create table if not exists public.product_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  cover_image text,
  updated_at timestamptz not null default now()
);

create table if not exists public.product_group_items (
  group_id uuid not null references public.product_groups(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  primary key (group_id, product_id),
  unique (product_id)
);

create table if not exists public.product_categories (
  product_id uuid not null references public.products(id) on delete cascade,
  category_id uuid not null references public.categories(id) on delete cascade,
  primary key (product_id, category_id)
);

create table if not exists public.product_deletions (
  product_id uuid primary key,
  note text,
  updated_at timestamptz not null default now()
);

create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text,
  address text,
  credit_limit numeric(14,2) not null default 0,
  debt numeric(14,2) not null default 0,
  debt_seeded boolean not null default false,
  is_active boolean not null default true,
  updated_at timestamptz not null default now()
);

create table if not exists public.suppliers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text,
  address text,
  updated_at timestamptz not null default now()
);

create table if not exists public.bills (
  id uuid primary key default gen_random_uuid(),
  bill_number text not null unique,
  customer_id uuid references public.customers(id) on delete set null,
  user_id uuid references public.app_users(id) on delete set null,
  subtotal numeric(14,2) not null,
  discount_amount numeric(14,2) not null default 0,
  tax_amount numeric(14,2) not null default 0,
  total numeric(14,2) not null,
  payment_method text not null check (payment_method in ('CASH','TRANSFER','CREDIT')),
  status text not null default 'COMPLETED',
  created_at timestamptz not null default now()
);

-- product_id/variant_id ในประวัติไม่ผูก FK: ลบสินค้าแล้วประวัติยังอยู่
create table if not exists public.bill_items (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references public.bills(id) on delete cascade,
  product_id uuid,
  variant_id uuid,
  fraction_id uuid,
  line_no int not null default 0,
  fraction_ratio numeric(18,6) not null default 1,
  item_name text not null,
  quantity numeric(18,6) not null check (quantity > 0),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  unit_cost numeric(14,4) not null default 0,
  returned_quantity numeric(18,6) not null default 0
);

create table if not exists public.bill_returns (
  id uuid primary key default gen_random_uuid(),
  return_ref text not null unique,
  bill_id uuid not null references public.bills(id) on delete cascade,
  items jsonb not null,
  total numeric(14,2) not null,
  payment_method text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  client_ref text not null unique,
  supplier_id uuid references public.suppliers(id) on delete set null,
  doc_ref text,
  total numeric(14,2) not null default 0,
  received_at timestamptz not null default now(),
  status text not null default 'RECEIVED',
  delivery_note_paths text[] not null default '{}'
);

create table if not exists public.purchase_order_items (
  id uuid primary key default gen_random_uuid(),
  po_id uuid not null references public.purchase_orders(id) on delete cascade,
  product_id uuid,
  variant_id uuid,
  quantity numeric(18,6) not null check (quantity > 0),
  unit_cost numeric(14,4) not null check (unit_cost >= 0)
);

create table if not exists public.accounts_payable (
  id uuid primary key default gen_random_uuid(),
  po_id uuid references public.purchase_orders(id) on delete cascade,
  supplier_id uuid references public.suppliers(id) on delete set null,
  doc_ref text,
  amount numeric(14,2) not null,
  credit_terms int not null default 0,
  status text not null default 'UNPAID',
  paid_method text,
  paid_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.customer_payments (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references public.customers(id) on delete set null,
  amount numeric(14,2) not null check (amount > 0),
  payment_method text not null,
  reference text,
  created_at timestamptz not null default now()
);

-- เฉพาะเงินสดเข้า/ออก
create table if not exists public.cash_entries (
  id uuid primary key default gen_random_uuid(),
  op_ref text not null unique,
  entry_type text not null,
  income numeric(14,2) not null default 0,
  expense numeric(14,2) not null default 0,
  description text,
  created_at timestamptz not null default now()
);

create table if not exists public.stock_adjustments (
  id uuid primary key default gen_random_uuid(),
  variant_id uuid not null,
  old_quantity numeric(18,6) not null,
  new_quantity numeric(18,6) not null,
  reason text,
  created_at timestamptz not null default now()
);

create table if not exists public.applied_operations (
  op_ref text primary key,
  applied_at timestamptz not null default now()
);

alter table public.bills add column if not exists review_note text;

-- 2) ดัชนี --------------------------------------------------------------
create index if not exists products_updated_idx on public.products(updated_at);
create index if not exists products_sku_idx on public.products(sku);
create index if not exists variants_product_idx on public.product_variants(product_id);
create index if not exists variants_updated_idx on public.product_variants(updated_at);
create index if not exists variants_barcode_idx on public.product_variants(barcode);
create index if not exists fractions_variant_idx on public.product_fractions(variant_id);
create index if not exists product_categories_cat_idx on public.product_categories(category_id);
create index if not exists customers_updated_idx on public.customers(updated_at);
create index if not exists bills_created_idx on public.bills(created_at desc);
create index if not exists bill_items_bill_idx on public.bill_items(bill_id);
create index if not exists returns_created_idx on public.bill_returns(created_at);
create index if not exists cash_created_idx on public.cash_entries(created_at);
create index if not exists po_received_idx on public.purchase_orders(received_at desc);

-- 3) trigger ------------------------------------------------------------
create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = public as $$
begin new.updated_at := clock_timestamp(); return new; end $$;

do $$
declare t text;
begin
  foreach t in array array['categories','products','product_variants','customers','suppliers','product_deletions','product_groups'] loop
    execute format('drop trigger if exists trg_touch on public.%I', t);
    execute format('create trigger trg_touch before insert or update on public.%I for each row execute function public.touch_updated_at()', t);
  end loop;
end $$;

-- หน่วยย่อยเปลี่ยนจริง → ขยับเวลาของรุ่นสินค้า เพื่อให้เครื่องอื่นดึงใหม่
create or replace function public.touch_variant_from_fraction() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new is not distinct from old then return new; end if;
  update product_variants set updated_at = clock_timestamp()
   where id = case when tg_op = 'DELETE' then old.variant_id else new.variant_id end;
  return null;
end $$;
drop trigger if exists trg_fraction_touch on public.product_fractions;
create trigger trg_fraction_touch after insert or update or delete on public.product_fractions
for each row execute function public.touch_variant_from_fraction();

-- สินค้าที่ถูกส่งกลับขึ้นมาใหม่ ให้ยกเลิกเครื่องหมายลบ
create or replace function public.clear_product_tombstone() returns trigger
language plpgsql security definer set search_path = public as $$
begin delete from product_deletions where product_id = new.id; return null; end $$;
drop trigger if exists trg_untombstone on public.products;
create trigger trg_untombstone after insert on public.products
for each row execute function public.clear_product_tombstone();

-- 4) ฟังก์ชันสิทธิ์และเจ้าของร้าน ---------------------------------------
create or replace function public.pos_schema_version() returns int
language plpgsql immutable set search_path = public as $$ begin return 104; end $$;

create or replace function public.is_pos_owner() returns boolean
language sql stable security definer set search_path = public as
$$ select exists(select 1 from app_users where auth_user_id = auth.uid()) $$;

create or replace function public.require_owner() returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_pos_owner() then raise exception 'ไม่มีสิทธิ์: ต้องเป็นเจ้าของร้าน'; end if;
end $$;

create or replace function public.bootstrap_first_owner(p_name text, p_pin text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'ต้องเข้าสู่ระบบก่อน'; end if;
  lock table app_users in exclusive mode;
  select id into v_id from app_users where auth_user_id = auth.uid();
  if v_id is not null then return v_id; end if;
  if exists(select 1 from app_users) then raise exception 'ร้านนี้มีเจ้าของแล้ว'; end if;
  insert into app_users(auth_user_id, name, pin_hash)
  values (auth.uid(), trim(p_name), p_pin) returning id into v_id;
  return v_id;
end $$;

-- 5) ฟังก์ชันธุรกิจ -----------------------------------------------------
create or replace function public.replace_product_links(p_product_ids uuid[], p_links jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_new uuid[]; v_old uuid[];
begin
  perform require_owner();
  foreach v_id in array coalesce(p_product_ids, '{}') loop
    select coalesce(array_agg(distinct c.id order by c.id), '{}') into v_new
      from jsonb_array_elements(coalesce(p_links,'[]')) x
      join categories c on c.id = (x->>'category_id')::uuid
     where (x->>'product_id')::uuid = v_id;
    select coalesce(array_agg(category_id order by category_id), '{}') into v_old
      from product_categories where product_id = v_id;
    if v_new is distinct from v_old then
      delete from product_categories where product_id = v_id;
      insert into product_categories(product_id, category_id) select v_id, unnest(v_new);
      update products set updated_at = clock_timestamp() where id = v_id;
    end if;
  end loop;
end $$;

create or replace function public.seed_variant_stock(p_items jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_owner();
  update product_variants v set stock_quantity = x.stock, stock_seeded = true
    from jsonb_to_recordset(p_items) as x(variant_id uuid, stock numeric)
   where v.id = x.variant_id and not v.stock_seeded;
end $$;

create or replace function public.seed_customer_debt(p_items jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_owner();
  update customers c set debt = x.debt, debt_seeded = true
    from jsonb_to_recordset(p_items) as x(customer_id uuid, debt numeric)
   where c.id = x.customer_id and not c.debt_seeded;
end $$;

create or replace function public.create_sale(
  p_bill_number text, p_customer_id uuid, p_user_id uuid, p_discount_amount numeric,
  p_tax_amount numeric, p_payment_method text, p_items jsonb, p_allow_negative boolean,
  p_tax_mode text, p_expected_total numeric, p_sold_at timestamptz
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_bill uuid; v_item jsonb; v_idx bigint; v_item_id uuid; v_map jsonb := '[]';
  v_var product_variants%rowtype; v_ratio numeric; v_qty numeric; v_price numeric;
  v_subtotal numeric := 0; v_total numeric; v_discount numeric := coalesce(p_discount_amount,0);
  v_at timestamptz := coalesce(p_sold_at, now()); v_done int;
  v_customer_active boolean; v_customer_debt numeric; v_customer_limit numeric;
begin
  perform require_owner();
  if not exists(select 1 from app_users where id = p_user_id and auth_user_id = auth.uid()) then
    raise exception 'ผู้ใช้ไม่ตรงกับบัญชีที่เข้าสู่ระบบ'; end if;

  insert into applied_operations(op_ref) values ('sale:' || p_bill_number) on conflict (op_ref) do nothing;
  get diagnostics v_done = row_count;
  if v_done = 0 then
    select id into v_bill from bills where bill_number = p_bill_number;
    return jsonb_build_object('bill_id', v_bill, 'bill_items', coalesce(
      (select jsonb_agg(jsonb_build_object('index', line_no, 'id', id) order by line_no)
         from bill_items where bill_id = v_bill), '[]'));
  end if;

  if p_payment_method not in ('CASH','TRANSFER','CREDIT') then raise exception 'วิธีชำระเงินไม่ถูกต้อง'; end if;
  if coalesce(p_tax_mode,'NONE') <> 'NONE' or coalesce(p_tax_amount,0) <> 0 then raise exception 'รุ่นนี้ยังไม่รองรับภาษี'; end if;
  if coalesce(jsonb_typeof(p_items),'') <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'ไม่มีรายการสินค้า'; end if;

  -- ล็อกตามลำดับ id กัน deadlock
  perform 1 from product_variants
   where id in (select (x->>'variant_id')::uuid from jsonb_array_elements(p_items) x)
   order by id for update;

  insert into bills(bill_number, customer_id, user_id, subtotal, discount_amount, total, payment_method, created_at)
  values (p_bill_number, p_customer_id, p_user_id, 0, v_discount, 0, p_payment_method, v_at)
  returning id into v_bill;

  for v_item, v_idx in select value, ordinality from jsonb_array_elements(p_items) with ordinality loop
    v_qty := (v_item->>'quantity')::numeric;
    v_price := (v_item->>'unit_price')::numeric;
    if v_qty is null or v_qty <= 0 or v_price is null or v_price < 0 then raise exception 'จำนวนหรือราคาไม่ถูกต้อง'; end if;
    select * into v_var from product_variants where id = (v_item->>'variant_id')::uuid;
    if not found then raise exception 'ไม่พบสินค้า: %', v_item->>'item_name'; end if;
    v_ratio := 1;
    if nullif(v_item->>'fraction_id','') is not null then
      select quantity_ratio into v_ratio from product_fractions
       where id = (v_item->>'fraction_id')::uuid and variant_id = v_var.id;
      if not found then raise exception 'ไม่พบหน่วยย่อย: %', v_item->>'item_name'; end if;
    end if;
    update product_variants set stock_quantity = stock_quantity - v_qty / v_ratio
     where id = v_var.id
       and (coalesce(p_allow_negative,false) or stock_quantity >= v_qty / v_ratio);
    if not found then raise exception 'สต็อกไม่เพียงพอ: %', coalesce(v_item->>'item_name','-'); end if;
    insert into bill_items(bill_id, line_no, product_id, variant_id, fraction_id, fraction_ratio, item_name, quantity, unit_price, unit_cost)
    values (v_bill, v_idx - 1, v_var.product_id, v_var.id, nullif(v_item->>'fraction_id','')::uuid, v_ratio,
            coalesce(v_item->>'item_name','-'), v_qty, v_price, round(v_var.cost_price / v_ratio, 4))
    returning id into v_item_id;
    v_map := v_map || jsonb_build_object('index', v_idx - 1, 'id', v_item_id);
    v_subtotal := v_subtotal + v_qty * v_price;
  end loop;

  v_subtotal := round(v_subtotal, 2);
  if v_discount < 0 or v_discount > v_subtotal then raise exception 'ส่วนลดไม่ถูกต้อง'; end if;
  v_total := v_subtotal - v_discount;
  if p_expected_total is not null and abs(v_total - p_expected_total) > 0.01 then
    raise exception 'ยอดรวมไม่ตรงกัน (เครื่อง % / ฐานข้อมูล %)', p_expected_total, v_total; end if;
  update bills set subtotal = v_subtotal, total = v_total where id = v_bill;

  if p_payment_method = 'CREDIT' then
    select is_active, debt, credit_limit into v_customer_active, v_customer_debt, v_customer_limit
      from customers where id = p_customer_id for update;
    if not found then raise exception 'ไม่พบลูกค้าสำหรับขายเชื่อ'; end if;
    if not v_customer_active then raise exception 'ลูกค้าถูกปิดใช้งาน ไม่สามารถขายเชื่อได้'; end if;
    if v_customer_debt + v_total > v_customer_limit then raise exception 'วงเงินเครดิตไม่เพียงพอ'; end if;
    update customers set debt = debt + v_total where id = p_customer_id;
  elsif p_payment_method = 'CASH' then
    insert into cash_entries(op_ref, entry_type, income, description, created_at)
    values (p_bill_number, 'SALE', v_total, 'ขายสินค้า ' || p_bill_number, v_at);
  end if;

  return jsonb_build_object('bill_id', v_bill, 'bill_items', v_map, 'review_note', '');
end $$;

create or replace function public.replace_product_fractions(p_variant_ids uuid[], p_fractions jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_owner();
  delete from product_fractions f
   where f.variant_id = any(p_variant_ids)
     and not exists(select 1 from jsonb_array_elements(coalesce(p_fractions,'[]')) x where (x->>'id')::uuid = f.id);
  insert into product_fractions(id, variant_id, fraction_name, quantity_ratio, price, barcode)
  select x.id, x.variant_id, x.fraction_name, x.quantity_ratio, x.price, x.barcode
    from jsonb_to_recordset(coalesce(p_fractions,'[]'))
      as x(id uuid, variant_id uuid, fraction_name text, quantity_ratio numeric, price numeric, barcode text)
   where x.variant_id = any(p_variant_ids)
  on conflict (id) do update set fraction_name = excluded.fraction_name, quantity_ratio = excluded.quantity_ratio,
    price = excluded.price, barcode = excluded.barcode;
end $$;

create or replace function public.process_return(
  p_bill_id uuid, p_items jsonb, p_full_return boolean, p_return_ref text, p_at timestamptz
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_bill bills%rowtype; v_line bill_items%rowtype; v_item record; v_items jsonb := p_items;
  v_gross numeric := 0; v_total numeric; v_prev numeric; v_debt numeric; v_cash numeric := 0;
  v_id uuid; v_at timestamptz := coalesce(p_at, now());
begin
  perform require_owner();
  select * into v_bill from bills where id = p_bill_id for update;
  if not found then raise exception 'ไม่พบบิล'; end if;
  select id, total into v_id, v_total from bill_returns where return_ref = p_return_ref;
  if found then return jsonb_build_object('return_id', v_id, 'total', v_total); end if;
  if v_at - v_bill.created_at > interval '3 days' then raise exception 'เกิน 3 วันแล้ว คืนสินค้าไม่ได้'; end if;

  if coalesce(p_full_return, false) then
    select jsonb_agg(jsonb_build_object('bill_item_id', id, 'quantity', quantity - returned_quantity))
      into v_items from bill_items where bill_id = p_bill_id and quantity > returned_quantity;
  end if;
  if coalesce(jsonb_typeof(v_items),'') <> 'array' or jsonb_array_length(v_items) = 0 then raise exception 'ไม่มีรายการคืน'; end if;

  for v_item in select * from jsonb_to_recordset(v_items) as x(bill_item_id uuid, quantity numeric) loop
    select * into v_line from bill_items where id = v_item.bill_item_id and bill_id = p_bill_id for update;
    if not found or v_item.quantity is null or v_item.quantity <= 0
       or v_item.quantity > v_line.quantity - v_line.returned_quantity then
      raise exception 'จำนวนคืนไม่ถูกต้อง'; end if;
    update bill_items set returned_quantity = returned_quantity + v_item.quantity where id = v_line.id;
    update product_variants set stock_quantity = stock_quantity + v_item.quantity / v_line.fraction_ratio
     where id = v_line.variant_id;
    v_gross := v_gross + v_item.quantity * v_line.unit_price;
  end loop;

  v_total := case when v_bill.subtotal > 0 then round(v_gross * v_bill.total / v_bill.subtotal, 2) else 0 end;
  select coalesce(sum(total),0) into v_prev from bill_returns where bill_id = p_bill_id;
  v_total := least(v_total, v_bill.total - v_prev);

  insert into bill_returns(return_ref, bill_id, items, total, payment_method, created_at)
  values (p_return_ref, p_bill_id, v_items, v_total, v_bill.payment_method, v_at) returning id into v_id;

  if not exists(select 1 from bill_items where bill_id = p_bill_id and returned_quantity < quantity) then
    update bills set status = 'REFUNDED' where id = p_bill_id;
  end if;

  if v_bill.payment_method = 'CASH' then
    v_cash := v_total;
  elsif v_bill.payment_method = 'CREDIT' then
    select debt into v_debt from customers where id = v_bill.customer_id for update;
    update customers set debt = greatest(debt - v_total, 0) where id = v_bill.customer_id;
    v_cash := greatest(v_total - greatest(coalesce(v_debt,0), 0), 0);
  end if;
  if v_cash > 0 then
    insert into cash_entries(op_ref, entry_type, expense, description, created_at)
    values (p_return_ref, 'RETURN', v_cash, 'คืนสินค้า ' || v_bill.bill_number, v_at);
  end if;

  return jsonb_build_object('return_id', v_id, 'total', v_total);
end $$;

create or replace function public.adjust_stock(
  p_variant_id uuid, p_mode text, p_value numeric, p_reason text, p_op_ref text
) returns void
language plpgsql security definer set search_path = public as $$
declare v_old numeric; v_new numeric; v_done int;
begin
  perform require_owner();
  insert into applied_operations(op_ref) values ('adjust:' || p_op_ref) on conflict do nothing;
  get diagnostics v_done = row_count;
  if v_done = 0 then return; end if;
  if p_mode not in ('ADD','SET') or p_value is null or (p_mode = 'SET' and p_value < 0) then raise exception 'ข้อมูลปรับสต็อกไม่ถูกต้อง'; end if;
  select stock_quantity into v_old from product_variants where id = p_variant_id for update;
  if not found then raise exception 'ไม่พบสินค้า'; end if;
  v_new := case when p_mode = 'SET' then p_value else v_old + p_value end;
  update product_variants set stock_quantity = v_new, stock_seeded = true where id = p_variant_id;
  insert into stock_adjustments(variant_id, old_quantity, new_quantity, reason) values (p_variant_id, v_old, v_new, p_reason);
end $$;

create or replace function public.receive_goods(
  p_client_ref text, p_supplier_id uuid, p_doc_ref text, p_terms int,
  p_received_at timestamptz, p_items jsonb, p_delivery_note_paths text[]
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_po uuid; v_item record; v_var product_variants%rowtype; v_total numeric := 0; v_old numeric;
  v_at timestamptz := coalesce(p_received_at, now());
begin
  perform require_owner();
  insert into purchase_orders(client_ref, supplier_id, doc_ref, received_at, delivery_note_paths)
  values (p_client_ref, p_supplier_id, p_doc_ref, v_at, coalesce(p_delivery_note_paths,'{}'))
  on conflict (client_ref) do nothing returning id into v_po;
  if v_po is null then
    return jsonb_build_object('po_id', (select id from purchase_orders where client_ref = p_client_ref));
  end if;
  if coalesce(jsonb_typeof(p_items),'') <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'ไม่มีรายการรับสินค้า'; end if;

  for v_item in select * from jsonb_to_recordset(p_items) as x(variant_id uuid, quantity numeric, unit_cost numeric) order by variant_id loop
    if v_item.quantity is null or v_item.quantity <= 0 or v_item.unit_cost is null or v_item.unit_cost < 0 then raise exception 'จำนวนหรือทุนไม่ถูกต้อง'; end if;
    select * into v_var from product_variants where id = v_item.variant_id for update;
    if not found then raise exception 'ไม่พบสินค้าที่รับเข้า'; end if;
    v_old := greatest(v_var.stock_quantity, 0);
    update product_variants set
      cost_price = round((v_old * v_var.cost_price + v_item.quantity * v_item.unit_cost) / (v_old + v_item.quantity), 4),
      stock_quantity = stock_quantity + v_item.quantity,
      stock_seeded = true
    where id = v_var.id;
    insert into purchase_order_items(po_id, product_id, variant_id, quantity, unit_cost)
    values (v_po, v_var.product_id, v_var.id, v_item.quantity, v_item.unit_cost);
    v_total := v_total + v_item.quantity * v_item.unit_cost;
  end loop;

  update purchase_orders set total = round(v_total, 2) where id = v_po;
  insert into accounts_payable(po_id, supplier_id, doc_ref, amount, credit_terms, created_at)
  values (v_po, p_supplier_id, p_doc_ref, round(v_total, 2), coalesce(p_terms,0), v_at);
  return jsonb_build_object('po_id', v_po);
end $$;

create or replace function public.receive_customer_payment(
  p_customer_id uuid, p_amount numeric, p_op_ref text, p_payment_method text,
  p_reference text, p_at timestamptz
) returns void
language plpgsql security definer set search_path = public as $$
declare v_done int; v_debt numeric;
begin
  perform require_owner();
  insert into applied_operations(op_ref) values ('ar:' || p_op_ref) on conflict do nothing;
  get diagnostics v_done = row_count;
  if v_done = 0 then return; end if;
  if p_payment_method not in ('CASH','TRANSFER') then raise exception 'วิธีรับชำระไม่ถูกต้อง'; end if;
  select debt into v_debt from customers where id = p_customer_id for update;
  if not found or p_amount is null or p_amount <= 0 or p_amount > v_debt then raise exception 'จำนวนรับชำระไม่ถูกต้อง'; end if;
  update customers set debt = debt - p_amount where id = p_customer_id;
  insert into customer_payments(customer_id, amount, payment_method, reference, created_at)
  values (p_customer_id, p_amount, p_payment_method, p_reference, coalesce(p_at, now()));
  if p_payment_method = 'CASH' then
    insert into cash_entries(op_ref, entry_type, income, description, created_at)
    values (p_op_ref, 'AR_PAYMENT', p_amount, p_reference, coalesce(p_at, now()));
  end if;
end $$;

create or replace function public.pay_payable(
  p_payable_id uuid, p_op_ref text, p_payment_method text, p_at timestamptz
) returns void
language plpgsql security definer set search_path = public as $$
declare v_done int; v_ap accounts_payable%rowtype;
begin
  perform require_owner();
  insert into applied_operations(op_ref) values ('ap:' || p_op_ref) on conflict do nothing;
  get diagnostics v_done = row_count;
  if v_done = 0 then return; end if;
  if p_payment_method not in ('CASH','TRANSFER') then raise exception 'วิธีชำระไม่ถูกต้อง'; end if;
  select * into v_ap from accounts_payable where id = p_payable_id for update;
  if not found or v_ap.status <> 'UNPAID' then raise exception 'ไม่พบเจ้าหนี้ค้างชำระ'; end if;
  update accounts_payable set status = 'PAID', paid_method = p_payment_method, paid_at = coalesce(p_at, now()) where id = p_payable_id;
  if p_payment_method = 'CASH' then
    insert into cash_entries(op_ref, entry_type, expense, description, created_at)
    values (p_op_ref, 'AP_PAYMENT', v_ap.amount, 'จ่ายเจ้าหนี้ ' || coalesce(v_ap.doc_ref, v_ap.id::text), coalesce(p_at, now()));
  end if;
end $$;

create or replace function public.record_cash_entry(
  p_type text, p_income numeric, p_expense numeric, p_description text, p_op_ref text, p_at timestamptz
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform require_owner();
  if p_type not in ('INCOME','EXPENSE') or coalesce(p_income,0) < 0 or coalesce(p_expense,0) < 0 then raise exception 'รายการเงินสดไม่ถูกต้อง'; end if;
  insert into cash_entries(op_ref, entry_type, income, expense, description, created_at)
  values (p_op_ref, p_type, coalesce(p_income,0), coalesce(p_expense,0), p_description, coalesce(p_at, now()))
  on conflict (op_ref) do nothing returning id into v_id;
  if v_id is null then select id into v_id from cash_entries where op_ref = p_op_ref; end if;
  return jsonb_build_object('entry_id', v_id);
end $$;

create or replace function public.delete_entity(p_kind text, p_id uuid, p_note text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_owner();
  if p_kind = 'category' then
    update products set updated_at = clock_timestamp()
     where id in (select product_id from product_categories where category_id = p_id);
    delete from categories where id = p_id;
  elsif p_kind = 'product' then
    update products set is_active = false where id = p_id;
  elsif p_kind = 'product-permanent' then
    delete from products where id = p_id;
    insert into product_deletions(product_id, note) values (p_id, p_note)
    on conflict (product_id) do update set note = excluded.note;
  elsif p_kind = 'variant' then
    update product_variants set is_active = false where id = p_id;
  elsif p_kind = 'customer' then
    update customers set is_active = false where id = p_id;
  elsif p_kind = 'supplier' then
    delete from suppliers where id = p_id;
  else
    raise exception 'ไม่รู้จักประเภทข้อมูล: %', p_kind;
  end if;
end $$;

create or replace function public.report_summary(p_from date, p_to date, p_check_refs text[]) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_days jsonb; v_refs jsonb;
  v_start timestamptz := p_from::timestamp at time zone 'Asia/Bangkok';
  v_end timestamptz := (p_to + 1)::timestamp at time zone 'Asia/Bangkok';
begin
  perform require_owner();
  with d as (select g::date as day from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') g),
  s as (
    select (created_at at time zone 'Asia/Bangkok')::date as day, count(*) bills, sum(total) sales,
      coalesce(sum(total) filter (where payment_method='CASH'),0) cash_sales,
      coalesce(sum(total) filter (where payment_method='TRANSFER'),0) transfer_sales,
      coalesce(sum(total) filter (where payment_method='CREDIT'),0) credit_sales
    from bills where created_at >= v_start and created_at < v_end group by 1),
  r as (
    select (created_at at time zone 'Asia/Bangkok')::date as day, sum(total) returns,
      coalesce(sum(total) filter (where payment_method='CASH'),0) cash_returns,
      coalesce(sum(total) filter (where payment_method='TRANSFER'),0) transfer_returns
    from bill_returns where created_at >= v_start and created_at < v_end group by 1),
  c as (
    select (created_at at time zone 'Asia/Bangkok')::date as day, sum(income) cash_in, sum(expense) cash_out
    from cash_entries where created_at >= v_start and created_at < v_end group by 1)
  select coalesce(jsonb_agg(jsonb_build_object(
      'date', to_char(d.day,'YYYY-MM-DD'),
      'bills', coalesce(s.bills,0), 'sales', coalesce(s.sales,0),
      'cash_sales', coalesce(s.cash_sales,0), 'transfer_sales', coalesce(s.transfer_sales,0), 'credit_sales', coalesce(s.credit_sales,0),
      'returns', coalesce(r.returns,0), 'cash_returns', coalesce(r.cash_returns,0), 'transfer_returns', coalesce(r.transfer_returns,0),
      'cash_in', coalesce(c.cash_in,0), 'cash_out', coalesce(c.cash_out,0)) order by d.day), '[]')
    into v_days
    from d left join s using (day) left join r using (day) left join c using (day);

  select coalesce(jsonb_agg(ref), '[]') into v_refs from unnest(coalesce(p_check_refs,'{}')) ref
   where exists(select 1 from bills where bill_number = ref)
      or exists(select 1 from bill_returns where return_ref = ref)
      or exists(select 1 from cash_entries where op_ref = ref)
      or exists(select 1 from applied_operations where op_ref in ('ar:' || ref, 'ap:' || ref));

  return jsonb_build_object('days', v_days, 'known_refs', v_refs);
end $$;

-- จัดกลุ่มสินค้าใน RPC เดียว: ลบสมาชิกเดิมแล้วแทนด้วย snapshot ที่ส่งมา
create or replace function public.replace_product_groups(p_groups jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare g jsonb; v_id uuid;
begin
  perform public.require_owner();
  if jsonb_typeof(coalesce(p_groups, '[]'::jsonb)) <> 'array' then
    raise exception 'รูปแบบข้อมูลกลุ่มสินค้าไม่ถูกต้อง';
  end if;
  for g in select value from jsonb_array_elements(coalesce(p_groups, '[]'::jsonb)) loop
    v_id := (g->>'id')::uuid;
    if nullif(trim(g->>'name'), '') is null then raise exception 'ชื่อกลุ่มสินค้าห้ามว่าง'; end if;
    insert into public.product_groups(id,name,cover_image)
    values(v_id,trim(g->>'name'),nullif(g->>'cover_image',''))
    on conflict(id) do update set name=excluded.name,cover_image=excluded.cover_image,updated_at=now();
    delete from public.product_group_items where group_id=v_id;
    insert into public.product_group_items(group_id,product_id)
      select v_id, value::uuid from jsonb_array_elements_text(coalesce(g->'product_ids','[]'::jsonb)) where true
      on conflict(product_id) do update set group_id=excluded.group_id;
  end loop;
  delete from public.product_groups pg
   where not exists(select 1 from jsonb_array_elements(coalesce(p_groups,'[]'::jsonb)) x where x->>'id'=pg.id::text);
end $$;

-- 6) ความปลอดภัย: เจ้าของร้านเท่านั้น ----------------------------------
do $$
declare t text;
  editable text[] := array['categories','products','product_variants','product_fractions','customers','suppliers','product_groups','product_group_items'];
  readonly text[] := array['app_users','product_categories','product_deletions','bills','bill_items','bill_returns',
    'purchase_orders','purchase_order_items','accounts_payable','customer_payments','cash_entries','stock_adjustments','applied_operations'];
begin
  foreach t in array editable || readonly loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('drop policy if exists owner_all on public.%I', t);
    execute format('drop policy if exists owner_read on public.%I', t);
    if t = any(editable) then
      execute format('grant select, insert, update, delete on public.%I to authenticated', t);
      execute format('create policy owner_all on public.%I for all to authenticated using (public.is_pos_owner()) with check (public.is_pos_owner())', t);
    else
      execute format('grant select on public.%I to authenticated', t);
      execute format('create policy owner_read on public.%I for select to authenticated using (public.is_pos_owner())', t);
    end if;
  end loop;
end $$;

do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname = any(array[
      'touch_updated_at','touch_variant_from_fraction','clear_product_tombstone','pos_schema_version','is_pos_owner','require_owner',
      'bootstrap_first_owner','replace_product_links','replace_product_fractions','replace_product_groups','seed_variant_stock','seed_customer_debt','create_sale','process_return',
      'adjust_stock','receive_goods','receive_customer_payment','pay_payable','record_cash_entry','delete_entity','report_summary'])
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- 7) ที่เก็บไฟล์ใบส่งของ (ส่วนตัว) — รูปสินค้าเก็บในเครื่อง ไม่ต้องมี bucket
insert into storage.buckets (id, name, public) values ('delivery-notes','delivery-notes', false)
on conflict (id) do update set public = false;

drop policy if exists smart_pos_notes_insert on storage.objects;
create policy smart_pos_notes_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'delivery-notes' and public.is_pos_owner());
drop policy if exists smart_pos_notes_select on storage.objects;
create policy smart_pos_notes_select on storage.objects for select to authenticated
  using (bucket_id = 'delivery-notes' and public.is_pos_owner());

-- SMART-POS v1.0.17: run once in Supabase SQL Editor before deploying.
-- Non-destructive: existing category links remain unchanged.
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

-- ตรวจผล: ควรได้ 104 และ 21
select public.pos_schema_version() as schema_version,
  (select count(*) from pg_tables where schemaname = 'public' and tablename = any(array[
    'app_users','categories','products','product_variants','product_fractions','product_categories','product_deletions','product_groups','product_group_items',
    'customers','suppliers','bills','bill_items','bill_returns','purchase_orders','purchase_order_items',
    'accounts_payable','customer_payments','cash_entries','stock_adjustments','applied_operations'])) as tables;
