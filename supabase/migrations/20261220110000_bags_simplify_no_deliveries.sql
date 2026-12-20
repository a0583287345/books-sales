-- =====================================================================
-- שלב ט׳ – הכנת שקיות ומסירה (2026-12-20)
-- 1. בלי "לוקטה"/"נבדקה": סיום אריזה → ישר "ממתינה לאיסוף" (status = 'ready'). אין "חזרה לליקוט".
-- 2. בלי משלוחים למוסדות: אין יותר סטטוס הזמנה "הועברה ליום המכירה" (sent).
-- 3. ת"ז ומחירים במדבקות ובדף התכולה.
-- מעדכן פונקציות קיימות → להריץ ב-SQL Editor של Supabase.
-- =====================================================================

-- ---------- 1. אריזה: ישר למוכנה ----------
create or replace function public.save_bag(p_order uuid, p_lines jsonb, p_bag uuid default null, p_notes text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  o public.orders%rowtype;
  bg public.bags%rowtype;
  ln jsonb;
  it public.order_items%rowtype;
  q integer;
  other_bags integer;
  avail integer;
  bname text;
  summary text := '';
  n integer := 0;
  missing integer;
  used jsonb := '{}'::jsonb;  -- כמה כבר נלקח בשקית הזאת לכל ספר (אותו ספר בכמה שורות)
  used_q integer;
  who text := public.my_full_name();
begin
  perform public.require_permission('picking_do');
  select * into o from public.orders where id = p_order;
  if o.id is null then raise exception 'ההזמנה לא נמצאה'; end if;
  if o.status in ('cancelled', 'delivered') then
    raise exception 'אי אפשר לארוז הזמנה במצב "%"', public.order_status_label(o.status);
  end if;

  if p_bag is null then
    insert into public.bags (order_id, bag_no, code, created_by_name, notes)
    select p_order, coalesce(max(bag_no), 0) + 1, o.number || '-' || (coalesce(max(bag_no), 0) + 1), who,
           nullif(trim(coalesce(p_notes, '')), '')
    from public.bags where order_id = p_order
    returning * into bg;
  else
    select * into bg from public.bags where id = p_bag and order_id = p_order;
    if bg.id is null then raise exception 'השקית לא נמצאה'; end if;
    if bg.status in ('delivered', 'cancelled') then raise exception 'אי אפשר לשנות שקית שנמסרה או פורקה'; end if;
    delete from public.bag_items where bag_id = bg.id;
    update public.bags set notes = coalesce(nullif(trim(coalesce(p_notes, '')), ''), notes) where id = bg.id;
  end if;

  for ln in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    q := coalesce((ln->>'qty')::integer, 0);
    if q <= 0 then continue; end if;
    select * into it from public.order_items where id = (ln->>'order_item_id')::uuid and order_id = p_order;
    if it.id is null or it.status <> 'active' then raise exception 'פריט לא שייך להזמנה או שבוטל'; end if;
    select name into bname from public.books where id = it.book_id;
    other_bags := public.item_packed(it.id);
    if other_bags + q > it.qty then
      raise exception '"%": בהזמנה % עותקים, וכבר ארוזים % בשקיות אחרות', bname, it.qty, other_bags;
    end if;
    -- נעילה לפי ספר, כדי ששתי אריזות במקביל לא יחרגו מהמלאי
    perform pg_advisory_xact_lock(hashtext('pack:' || it.book_id::text));
    used_q := coalesce((used->>it.book_id::text)::integer, 0);
    avail := public.book_available(it.book_id, bg.id) - used_q;
    if q > avail then
      raise exception '"%": במלאי פנויים לאריזה רק % עותקים (השאר כבר ארוז בשקיות אחרות)', bname, greatest(avail, 0);
    end if;
    used := used || jsonb_build_object(it.book_id::text, used_q + q);
    insert into public.bag_items (bag_id, order_item_id, qty) values (bg.id, it.id, q);
    summary := summary || case when summary = '' then '' else ', ' end || bname || ' × ' || q;
    n := n + q;
  end loop;
  if n = 0 then raise exception 'לא נבחרו ספרים לשקית'; end if;

  select coalesce(sum(greatest(oi.qty - public.item_packed(oi.id), 0)), 0) into missing
  from public.order_items oi where oi.order_id = p_order and oi.status = 'active';

  -- סיום אריזה = ממתינה לאיסוף (אין שלב בדיקה)
  update public.bags
     set status = 'ready', picked_at = now(), picked_by_name = who,
         checked_at = null, checked_by_name = null, ready_at = now(), ready_by_name = who,
         is_partial = missing > 0
   where id = bg.id;

  insert into public.order_events (order_id, user_name, event, description)
  values (p_order, who, 'bag',
          format('שקית %s נארזה: %s%s', bg.bag_no, summary, case when missing > 0 then format(' (חסרים עוד %s עותקים)', missing) else '' end));
  perform public.sync_order_from_bags(p_order);
  return bg.id;
end;
$function$;

-- ---------- שינוי מצב שקית: רק פירוק ומסירה (ו"ready" לשקית ישנה שנשארה בליקוט) ----------
create or replace function public.set_bag_status(p_bag uuid, p_status text, p_received_by text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  bg public.bags%rowtype;
  o public.orders%rowtype;
  r record;
  who text := public.my_full_name();
  label text;
begin
  select * into bg from public.bags where id = p_bag;
  if bg.id is null then raise exception 'השקית לא נמצאה'; end if;
  select * into o from public.orders where id = bg.order_id;
  if bg.status in ('delivered', 'cancelled') then
    raise exception 'השקית כבר % – אין שינויים', case bg.status when 'delivered' then 'נמסרה' else 'פורקה' end;
  end if;

  if p_status = 'ready' then
    perform public.require_permission('picking_do');
    if bg.status = 'ready' then return; end if;
    if not exists (select 1 from public.bag_items where bag_id = p_bag) then raise exception 'השקית ריקה'; end if;
    update public.bags set status = 'ready', ready_at = now(), ready_by_name = who where id = p_bag;
    label := 'ממתינה לאיסוף';
  elsif p_status = 'cancelled' then
    perform public.require_permission('picking_do');
    update public.bags set status = 'cancelled', delivery_id = null where id = p_bag;
    label := 'פורקה (הספרים חזרו למדף)';
  elsif p_status = 'delivered' then
    perform public.require_permission('pickups_do');
    if bg.status = 'picking' then raise exception 'השקית עדיין בליקוט'; end if;
    if nullif(trim(coalesce(p_received_by, '')), '') is null then raise exception 'יש לרשום מי אסף את השקית'; end if;
    -- הספרים יוצאים מהמלאי
    for r in
      select oi.book_id, sum(bi.qty)::integer q
      from public.bag_items bi join public.order_items oi on oi.id = bi.order_item_id
      where bi.bag_id = p_bag group by oi.book_id
    loop
      insert into public.stock_movements (book_id, qty, kind, institution_year_id, order_id, reason, created_by_name)
      values (r.book_id, -r.q, 'delivered', o.institution_year_id, o.id, format('מסירת שקית %s', bg.code), who);
    end loop;
    update public.bags set status = 'delivered', delivered_at = now(), delivered_by_name = who,
           received_by = trim(p_received_by)
     where id = p_bag;
    label := 'נמסרה ל' || trim(p_received_by);
  else
    raise exception 'מצב לא מוכר';
  end if;

  insert into public.order_events (order_id, user_name, event, description)
  values (bg.order_id, who, 'bag', format('שקית %s %s', bg.bag_no, label));
  perform public.sync_order_from_bags(bg.order_id);
end;
$function$;

-- ---------- 2. סטטוס הזמנה בלי "הועברה ליום המכירה" ----------
create or replace function public.sync_order_from_bags(p_order uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  o public.orders%rowtype;
  q integer; p integer; d integer;
  open_not_ready integer;
  target text;
begin
  select * into o from public.orders where id = p_order;
  if o.id is null or o.status = 'cancelled' then return; end if;
  select coalesce(sum(qty), 0) into q from public.order_items where order_id = p_order and status = 'active';
  select coalesce(sum(bi.qty) filter (where b.status <> 'cancelled'), 0),
         coalesce(sum(bi.qty) filter (where b.status = 'delivered'), 0)
    into p, d
  from public.bag_items bi join public.bags b on b.id = bi.bag_id where b.order_id = p_order;
  select count(*) filter (where status in ('picking', 'picked', 'checked'))
    into open_not_ready
  from public.bags where order_id = p_order;

  target := case
    when q > 0 and d >= q then 'delivered'
    when open_not_ready > 0 then 'preparing'
    when q > 0 and p >= q then 'ready'
    when p > 0 then 'partial'
    when o.status = 'pending' then 'pending'
    else 'new' end;

  if target is distinct from o.status then
    perform set_config('app.bag_sync', 'on', true);
    update public.orders set status = target where id = p_order;
    perform set_config('app.bag_sync', 'off', true);
  end if;
end;
$function$;

-- ---------- 3. ת"ז ומחירים ----------
create or replace function public.bag_labels(p_bags uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  perform public.require_any_permission(array['labels_print', 'picking_do']);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', bg.id, 'code', bg.code, 'bag_no', bg.bag_no,
      'bag_count', (select count(*) from public.bags x where x.order_id = o.id and x.status <> 'cancelled'),
      'is_partial', bg.is_partial, 'order_number', o.number, 'student_name', o.student_name,
      'customer_name', c.last_name || ' ' || c.first_name, 'inst_name', i.name, 'class_name', cl.name,
      'id_number', cp.id_number,
      'delivery_method', o.delivery_method, 'balance', o.balance, 'total', o.total,
      'items', (select jsonb_agg(jsonb_build_object('name', b.name, 'code', b.code, 'qty', bi.qty) order by b.name)
                from public.bag_items bi join public.order_items oi on oi.id = bi.order_item_id
                join public.books b on b.id = oi.book_id where bi.bag_id = bg.id))
      order by i.name, cl.name, o.student_name, bg.bag_no)
    from public.bags bg
    join public.orders o on o.id = bg.order_id
    join public.customers c on c.id = o.customer_id
    left join public.customer_private cp on cp.customer_id = c.id
    join public.classes cl on cl.id = o.class_id
    join public.institution_years iy on iy.id = o.institution_year_id
    join public.institutions i on i.id = iy.institution_id
    where bg.id = any (p_bags)), '[]'::jsonb);
end;
$function$;

create or replace function public.order_pack_details(p_order uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare res jsonb;
begin
  perform public.require_any_permission(array['picking_do', 'bags_check', 'pickups_do', 'labels_print', 'shipments_manage', 'shipments_view']);
  select jsonb_build_object(
    'order', jsonb_build_object(
      'id', o.id, 'number', o.number, 'status', o.status, 'delivery_method', o.delivery_method,
      'student_name', o.student_name, 'customer_name', c.last_name || ' ' || c.first_name,
      'customer_phone', c.phone, 'id_number', cp.id_number,
      'institution_year_id', o.institution_year_id, 'inst_name', i.name, 'class_name', cl.name,
      'subtotal', o.subtotal, 'discount', o.discount,
      'total', o.total, 'paid_amount', o.paid_amount, 'balance', o.balance, 'notes', o.notes, 'year_name', y.name,
      'sale_day_date', iy.sale_day_date),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', oi.id, 'book_id', oi.book_id, 'book_name', b.name, 'book_code', b.code, 'qty', oi.qty,
        'unit_price', oi.unit_price,
        'packed', public.item_packed(oi.id),
        'delivered', coalesce((select sum(bi.qty) from public.bag_items bi join public.bags bg on bg.id = bi.bag_id
                               where bi.order_item_id = oi.id and bg.status = 'delivered'), 0),
        'available', public.book_available(oi.book_id))
        order by b.name)
      from public.order_items oi join public.books b on b.id = oi.book_id
      where oi.order_id = o.id and oi.status = 'active'), '[]'::jsonb),
    'bags', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', bg.id, 'bag_no', bg.bag_no, 'code', bg.code, 'status', bg.status, 'is_partial', bg.is_partial,
        'delivery_id', bg.delivery_id, 'notes', bg.notes, 'picked_by_name', bg.picked_by_name, 'checked_by_name', bg.checked_by_name,
        'delivered_at', bg.delivered_at, 'received_by', bg.received_by, 'delivered_by_name', bg.delivered_by_name,
        'label_printed_at', bg.label_printed_at,
        'items', coalesce((select jsonb_agg(jsonb_build_object('order_item_id', bi.order_item_id, 'qty', bi.qty))
                           from public.bag_items bi where bi.bag_id = bg.id), '[]'::jsonb))
        order by bg.bag_no)
      from public.bags bg where bg.order_id = o.id), '[]'::jsonb))
  into res
  from public.orders o
  join public.customers c on c.id = o.customer_id
  left join public.customer_private cp on cp.customer_id = c.id
  join public.classes cl on cl.id = o.class_id
  join public.institution_years iy on iy.id = o.institution_year_id
  join public.institutions i on i.id = iy.institution_id
  join public.academic_years y on y.id = o.year_id
  where o.id = p_order;
  return res;
end;
$function$;

-- ---------- 4. נתונים קיימים ----------
-- שקיות שלוקטו/נבדקו → ממתינות לאיסוף; שקית בליקוט עם ספרים → גם
update public.bags
   set status = 'ready', ready_at = coalesce(ready_at, checked_at, picked_at, now()),
       ready_by_name = coalesce(ready_by_name, checked_by_name, picked_by_name)
 where status in ('picked', 'checked')
    or (status = 'picking' and exists (select 1 from public.bag_items bi where bi.bag_id = bags.id));
-- הזמנות: חישוב מחדש (גם מי שהיה "הועברה ליום המכירה")
select public.sync_order_from_bags(id) from public.orders where status not in ('cancelled', 'delivered');
