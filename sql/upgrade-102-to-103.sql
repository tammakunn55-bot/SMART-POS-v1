-- SMART-POS: อัปเกรดฐานข้อมูล schema 102 -> 103 (สำรองข้อมูลก่อน แล้ววางทั้งไฟล์ใน SQL Editor)
begin;
do $$ begin
  if public.pos_schema_version() not in (102, 103) then raise exception 'ไฟล์นี้ใช้กับ schema 102 เท่านั้น'; end if;
end $$;

alter table public.bills add column if not exists review_note text;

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
  v_at timestamptz := coalesce(p_sold_at, now()); v_done int; v_notes text[] := '{}'; v_left numeric;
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
    -- บิลเกิดขึ้นจริงแล้ว: รับเสมอ แล้วติดธงให้ตรวจ
    update product_variants set stock_quantity = stock_quantity - v_qty / v_ratio
     where id = v_var.id returning stock_quantity into v_left;
    if v_left < -0.000005 and not coalesce(p_allow_negative,false) then
      v_notes := v_notes || ('สต็อกติดลบ: ' || coalesce(v_item->>'item_name','-'));
    end if;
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
    perform 1 from customers where id = p_customer_id for update;
    if not found then raise exception 'ไม่พบลูกค้าสำหรับขายเชื่อ'; end if;
    if exists(select 1 from customers where id = p_customer_id and debt + v_total > credit_limit) then
      v_notes := v_notes || 'เกินวงเงินเครดิต'::text; end if;
    update customers set debt = debt + v_total where id = p_customer_id;
  elsif p_payment_method = 'CASH' then
    insert into cash_entries(op_ref, entry_type, income, description, created_at)
    values (p_bill_number, 'SALE', v_total, 'ขายสินค้า ' || p_bill_number, v_at);
  end if;

  if cardinality(v_notes) > 0 then update bills set review_note = array_to_string(v_notes, ', ') where id = v_bill; end if;

  return jsonb_build_object('bill_id', v_bill, 'bill_items', v_map, 'review_note', array_to_string(v_notes, ', '));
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

create or replace function public.pos_schema_version() returns int
language plpgsql immutable set search_path = public as $$ begin return 103; end $$;

revoke all on function public.replace_product_fractions(uuid[], jsonb) from public, anon;
grant execute on function public.replace_product_fractions(uuid[], jsonb) to authenticated;

notify pgrst, 'reload schema';
commit;
select public.pos_schema_version() as schema_version; -- ควรได้ 103
