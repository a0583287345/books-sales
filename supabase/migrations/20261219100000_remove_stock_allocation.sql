-- ביטול הקצאת מלאי למוסדות (2026-12-19)
-- מעכשיו: אחרי קליטה הספרים זמינים לאריזה לכל מוסד שצריך אותם – מי שאורז קודם מקבל.
--   זמין לאריזה = מלאי בפועל − ארוז בשקיות שעוד לא נמסרו (כל המוסדות)
--   חסר למוסד   = נדרש − נמסר − ארוז (שלא נמסר)
-- הקובץ מעדכן פונקציות קיימות → להריץ ידנית ב-SQL Editor של Supabase.

begin;

-- ---------- עזר: ארוז שלא נמסר (כל המוסדות) וזמין לאריזה ----------
create or replace function public.book_packed_open(p_book uuid, p_except_bag uuid default null)
returns integer language sql stable security definer set search_path = '' as $$
  select coalesce(sum(bi.qty), 0)::integer
  from public.bag_items bi
  join public.bags b on b.id = bi.bag_id
  join public.order_items oi on oi.id = bi.order_item_id
  where oi.book_id = p_book
    and b.status not in ('cancelled', 'delivered')
    and (p_except_bag is null or b.id <> p_except_bag);
$$;

create or replace function public.book_available(p_book uuid, p_except_bag uuid default null)
returns integer language sql stable security definer set search_path = '' as $$
  select public.book_on_hand(p_book) - public.book_packed_open(p_book, p_except_bag);
$$;

revoke execute on function public.book_packed_open(uuid, uuid) from public, anon;
revoke execute on function public.book_available(uuid, uuid) from public, anon;

-- ---------- תיקון מלאי: אי אפשר לרדת מתחת למה שארוז בשקיות ----------
create or replace function public.adjust_stock(p_book uuid, p_qty integer, p_kind text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare on_hand integer; packed integer;
begin
  perform public.require_permission('inventory_adjust');
  if p_kind not in ('opening', 'adjust') then raise exception 'סוג תנועה לא מוכר'; end if;
  if coalesce(p_qty, 0) = 0 then raise exception 'יש להזין כמות (חיובית להוספה, שלילית להורדה)'; end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'יש לרשום סיבה'; end if;
  on_hand := public.book_on_hand(p_book);
  packed := public.book_packed_open(p_book);
  if on_hand + p_qty < packed then
    raise exception 'אחרי התיקון יהיו במלאי % יחידות, אבל % כבר ארוזות בשקיות שלא נמסרו – יש לפרק שקיות קודם',
      on_hand + p_qty, packed;
  end if;
  insert into public.stock_movements (book_id, qty, kind, reason, created_by_name)
  values (p_book, p_qty, p_kind, trim(p_reason), public.my_full_name());
  insert into public.audit_logs (action, entity, entity_id, description)
  values ('update', 'stock', p_book::text,
          format('%s מלאי "%s": %s%s (%s)', case p_kind when 'opening' then 'מלאי פתיחה' else 'תיקון' end,
                 (select name from public.books where id = p_book), case when p_qty > 0 then '+' else '' end, p_qty, trim(p_reason)));
end;
$$;

-- ---------- החזרת עודף לספק (הפונקציה הישנה, בלי הרשאת הרצה – לעקביות) ----------
create or replace function public.return_to_supplier(p_po_item uuid, p_qty integer, p_kind text, p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  it public.po_items%rowtype;
  already integer;
  allowed integer;
  free integer;
begin
  perform public.require_permission('po_manage');
  select * into it from public.po_items where id = p_po_item;
  if it.id is null then raise exception 'הפריט לא נמצא'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'כמות לא תקינה'; end if;
  select coalesce(sum(qty), 0) into already from public.po_returns where po_item_id = p_po_item and kind = p_kind;
  allowed := case p_kind when 'damaged' then it.qty_damaged when 'wrong' then it.qty_wrong
                         when 'excess' then greatest(it.qty_received - it.qty_ordered, 0) else 0 end - already;
  if p_qty > allowed then raise exception 'אפשר להחזיר עד % יחידות מהסוג הזה', greatest(allowed, 0); end if;
  if p_kind = 'excess' then
    free := public.book_available(it.book_id);
    if p_qty > free then raise exception 'במלאי הפנוי יש רק % יחידות (השאר ארוז בשקיות)', greatest(free, 0); end if;
    insert into public.stock_movements (book_id, qty, kind, po_item_id, reason, created_by_name)
    values (it.book_id, -p_qty, 'supplier_return', it.id, coalesce(nullif(trim(p_reason), ''), 'החזרת עודף לספק'), public.my_full_name());
  end if;
  insert into public.po_returns (po_item_id, qty, kind, reason, created_by_name)
  values (p_po_item, p_qty, p_kind, nullif(trim(coalesce(p_reason, '')), ''), public.my_full_name());
  perform set_config('app.po_internal', 'on', true);
  update public.po_items set qty_returned = qty_returned + p_qty where id = p_po_item;
  perform set_config('app.po_internal', 'off', true);
  insert into public.audit_logs (action, entity, entity_id, description)
  values ('return', 'po_items', p_po_item::text,
          format('הוחזרו לספק %s יחידות (%s) של "%s"', p_qty,
                 case p_kind when 'damaged' then 'פגומים' when 'wrong' then 'שגויים' else 'עודף' end,
                 (select name from public.books where id = it.book_id)));
end;
$$;

-- ---------- החזרה לספק: עודף רק מהמלאי הפנוי (לא ארוז) ----------
create or replace function public.create_supplier_return(p_supplier uuid, p_lines jsonb, p_notes text default null,
                                                         p_date date default null, p_year uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  rid uuid;
  rnum integer;
  who text := public.my_full_name();
  ln jsonb;
  bk uuid;
  q integer;
  k text;
  rsn text;
  target_item uuid;
  left_q integer;
  pend integer;
  take integer;
  free integer;
  it record;
  bname text;
  summary text := '';
begin
  perform public.require_permission('po_manage');
  if not exists (select 1 from public.suppliers where id = p_supplier) then raise exception 'הספק לא נמצא'; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'לא נבחרו ספרים להחזרה'; end if;

  insert into public.supplier_returns (supplier_id, year_id, return_date, notes, created_by_name)
  values (p_supplier, p_year, coalesce(p_date, public.israel_today()), nullif(trim(coalesce(p_notes, '')), ''), who)
  returning id, number into rid, rnum;

  for ln in select * from jsonb_array_elements(p_lines) loop
    bk := (ln->>'book_id')::uuid;
    q := coalesce((ln->>'qty')::integer, 0);
    k := ln->>'kind';
    rsn := nullif(trim(coalesce(ln->>'reason', '')), '');
    target_item := nullif(ln->>'po_item_id', '')::uuid;
    if q <= 0 then continue; end if;
    select name into bname from public.books where id = bk;
    if bname is null then raise exception 'ספר לא נמצא'; end if;

    if k = 'surplus' then
      free := public.book_available(bk);
      if q > free then
        raise exception '"%": במלאי הפנוי יש רק % יחידות (השאר ארוז בשקיות)', bname, greatest(free, 0);
      end if;
      insert into public.supplier_return_lines (return_id, book_id, qty, kind, po_item_id, reason)
      values (rid, bk, q, 'surplus', target_item, rsn);
      insert into public.stock_movements (book_id, qty, kind, po_item_id, reason, created_by_name)
      values (bk, -q, 'supplier_return', target_item,
              format('החזרה לספק מס׳ %s%s', rnum, coalesce(' – ' || rsn, '')), who);

    elsif k in ('damaged', 'wrong') then
      left_q := q;
      for it in
        select i.id from public.po_items i join public.purchase_orders po on po.id = i.po_id
        where po.supplier_id = p_supplier and po.status <> 'cancelled' and i.book_id = bk
          and (target_item is null or i.id = target_item)
        order by po.created_at, po.number
      loop
        exit when left_q <= 0;
        pend := public.po_item_return_pending(it.id, k);
        if pend <= 0 then continue; end if;
        take := least(pend, left_q);
        insert into public.supplier_return_lines (return_id, book_id, qty, kind, po_item_id, reason)
        values (rid, bk, take, k, it.id, rsn);
        perform set_config('app.po_internal', 'on', true);
        update public.po_items set qty_returned = qty_returned + take where id = it.id;
        perform set_config('app.po_internal', 'off', true);
        left_q := left_q - take;
      end loop;
      if left_q > 0 then
        raise exception '"%": אפשר להחזיר רק % יחידות %', bname, q - left_q,
          case k when 'damaged' then 'פגומות' else 'שגויות' end;
      end if;
    else
      raise exception 'סוג החזרה לא מוכר';
    end if;

    summary := summary || case when summary = '' then '' else ', ' end ||
               format('%s × %s (%s)', bname, q, case k when 'damaged' then 'פגום' when 'wrong' then 'שגוי' else 'מהמלאי' end);
  end loop;

  if summary = '' then raise exception 'לא הוזנו כמויות'; end if;

  insert into public.audit_logs (action, entity, entity_id, description)
  values ('create', 'supplier_returns', rid::text,
          format('החזרה לספק "%s" מס׳ %s: %s', (select name from public.suppliers where id = p_supplier), rnum, summary));
  return rid;
end;
$$;

-- ---------- אריזה: עד המלאי הזמין (בלי הקצאה) ----------
create or replace function public.save_bag(p_order uuid, p_lines jsonb, p_bag uuid default null, p_notes text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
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
begin
  perform public.require_permission('picking_do');
  select * into o from public.orders where id = p_order;
  if o.id is null then raise exception 'ההזמנה לא נמצאה'; end if;
  if o.status in ('cancelled', 'delivered') then
    raise exception 'אי אפשר לארוז הזמנה במצב "%"', public.order_status_label(o.status);
  end if;

  if p_bag is null then
    insert into public.bags (order_id, bag_no, code, created_by_name, notes)
    select p_order, coalesce(max(bag_no), 0) + 1, o.number || '-' || (coalesce(max(bag_no), 0) + 1), public.my_full_name(),
           nullif(trim(coalesce(p_notes, '')), '')
    from public.bags where order_id = p_order
    returning * into bg;
  else
    select * into bg from public.bags where id = p_bag and order_id = p_order;
    if bg.id is null then raise exception 'השקית לא נמצאה'; end if;
    if bg.status in ('delivered', 'cancelled') then raise exception 'אי אפשר לשנות שקית שנמסרה או בוטלה'; end if;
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

  update public.bags
     set status = 'picked', picked_at = now(), picked_by_name = public.my_full_name(),
         checked_at = null, checked_by_name = null, ready_at = null, ready_by_name = null,
         is_partial = missing > 0
   where id = bg.id;

  insert into public.order_events (order_id, user_name, event, description)
  values (p_order, public.my_full_name(), 'bag',
          format('שקית %s נארזה: %s%s', bg.bag_no, summary, case when missing > 0 then format(' (חסרים עוד %s עותקים)', missing) else '' end));
  perform public.sync_order_from_bags(p_order);
  return bg.id;
end;
$$;

-- ---------- מסירת שקית: רק תנועת "נמסר" (אין הקצאה להקטין) ----------
create or replace function public.set_bag_status(p_bag uuid, p_status text, p_received_by text default null)
returns void language plpgsql security definer set search_path = '' as $$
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
    raise exception 'השקית כבר % – אין שינויים', case bg.status when 'delivered' then 'נמסרה' else 'בוטלה' end;
  end if;

  if p_status = 'checked' then
    perform public.require_permission('bags_check');
    if bg.status not in ('picked', 'ready') then raise exception 'יש לסיים את הליקוט לפני הבדיקה'; end if;
    update public.bags set status = 'checked', checked_at = now(), checked_by_name = who where id = p_bag;
    label := 'נבדקה';
  elsif p_status = 'ready' then
    perform public.require_permission('bags_check');
    if bg.status not in ('picked', 'checked') then raise exception 'יש לסיים את הליקוט לפני שהשקית מוכנה'; end if;
    update public.bags set status = 'ready', ready_at = now(), ready_by_name = who,
           checked_at = coalesce(checked_at, now()), checked_by_name = coalesce(checked_by_name, who)
     where id = p_bag;
    label := 'מוכנה למסירה';
  elsif p_status = 'picking' then
    perform public.require_permission('picking_do');
    update public.bags set status = 'picking', checked_at = null, checked_by_name = null, ready_at = null, ready_by_name = null
     where id = p_bag;
    label := 'נפתחה לאריזה מחדש';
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
$$;

-- ---------- פרטי אריזה: לכל ספר – כמה פנוי במלאי ----------
create or replace function public.order_pack_details(p_order uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare res jsonb;
begin
  perform public.require_any_permission(array['picking_do', 'bags_check', 'pickups_do', 'labels_print', 'shipments_manage', 'shipments_view']);
  select jsonb_build_object(
    'order', jsonb_build_object(
      'id', o.id, 'number', o.number, 'status', o.status, 'delivery_method', o.delivery_method,
      'student_name', o.student_name, 'customer_name', c.last_name || ' ' || c.first_name,
      'customer_phone', c.phone, 'institution_year_id', o.institution_year_id, 'inst_name', i.name, 'class_name', cl.name,
      'total', o.total, 'paid_amount', o.paid_amount, 'balance', o.balance, 'notes', o.notes, 'year_name', y.name,
      'sale_day_date', iy.sale_day_date),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', oi.id, 'book_id', oi.book_id, 'book_name', b.name, 'book_code', b.code, 'qty', oi.qty,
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
  join public.classes cl on cl.id = o.class_id
  join public.institution_years iy on iy.id = o.institution_year_id
  join public.institutions i on i.id = iy.institution_id
  join public.academic_years y on y.id = o.year_id
  where o.id = p_order;
  return res;
end;
$$;

-- ---------- פונקציות שמחזירות עמודות חדשות (drop + create) ----------
drop function if exists public.dashboard_stats(uuid);
drop function if exists public.pack_availability(uuid);
drop function if exists public.stock_levels();
drop function if exists public.demand_by_institution(uuid);
drop function if exists public.supplier_return_candidates(uuid);

-- כמה עותקים אפשר לארוז עכשיו לכל הזמנה (לפי המלאי הפנוי; רמז למסך הכנת שקיות)
create function public.pack_availability(p_year uuid)
returns table (order_id uuid, can_pack integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_any_permission(array['picking_do', 'bags_check', 'inventory_view']);
  return query
  with rem as (
    select oi.order_id oid, oi.book_id bk, greatest(oi.qty - public.item_packed(oi.id), 0) q
    from public.order_items oi join public.orders o on o.id = oi.order_id
    where o.year_id = p_year and o.status not in ('cancelled', 'delivered') and oi.status = 'active'),
  bks as (select distinct bk from rem where q > 0),
  av as (select bks.bk, greatest(public.book_available(bks.bk), 0) a from bks)
  select rem.oid, sum(least(rem.q, av.a))::integer
  from rem join av on av.bk = rem.bk
  where rem.q > 0
  group by rem.oid;
end;
$$;

create function public.stock_levels()
returns table (book_id uuid, on_hand integer, packed integer, on_order integer, in_draft integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_any_permission(array['inventory_view', 'po_view', 'receiving_do']);
  return query
  with m as (select sm.book_id bk, sum(sm.qty)::integer q from public.stock_movements sm group by sm.book_id),
       pk as (select oi.book_id bk, sum(bi.qty)::integer q
              from public.bag_items bi join public.bags b on b.id = bi.bag_id
              join public.order_items oi on oi.id = bi.order_item_id
              where b.status not in ('cancelled', 'delivered') group by oi.book_id),
       o as (select i.book_id bk,
                    sum(case when po.status in ('sent', 'partial') and i.shortage_note is null
                             then greatest(i.qty_ordered - i.qty_received, 0) else 0 end)::integer open_q,
                    sum(case when po.status = 'draft' then i.qty_ordered else 0 end)::integer draft_q
             from public.po_items i join public.purchase_orders po on po.id = i.po_id group by i.book_id),
       ids as (select m.bk from m union select pk.bk from pk union select o.bk from o)
  select ids.bk, coalesce(m.q, 0), coalesce(pk.q, 0), coalesce(o.open_q, 0), coalesce(o.draft_q, 0)
  from ids left join m on m.bk = ids.bk left join pk on pk.bk = ids.bk left join o on o.bk = ids.bk;
end;
$$;

-- packed = ארוז בשקיות שעוד לא נמסרו, לכל מוסד
create function public.demand_by_institution(p_year uuid)
returns table (institution_year_id uuid, book_id uuid, supplier_id uuid, demand integer, packed integer, ordered integer, ordered_draft integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_any_permission(array['inventory_view', 'po_view', 'receiving_do']);
  return query
  with d as (
    select o.institution_year_id iy, oi.book_id bk, max(cb.supplier_id::text)::uuid sup, sum(oi.qty)::integer q
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
    left join public.class_books cb on cb.id = oi.class_book_id
    where o.year_id = p_year and o.status <> 'cancelled' and oi.status = 'active'
    group by o.institution_year_id, oi.book_id),
  a as (
    select o.institution_year_id iy, oi.book_id bk, sum(bi.qty)::integer q
    from public.bag_items bi
    join public.bags b on b.id = bi.bag_id
    join public.order_items oi on oi.id = bi.order_item_id
    join public.orders o on o.id = oi.order_id
    where o.year_id = p_year and b.status not in ('cancelled', 'delivered')
    group by o.institution_year_id, oi.book_id),
  p as (
    select pa.institution_year_id iy, i.book_id bk,
           sum(case when po.status <> 'draft' then pa.qty else 0 end)::integer q,
           sum(case when po.status = 'draft' then pa.qty else 0 end)::integer dq,
           max(po.supplier_id::text)::uuid sup
    from public.po_item_allocations pa
    join public.po_items i on i.id = pa.po_item_id
    join public.purchase_orders po on po.id = i.po_id
    where po.year_id = p_year and po.status <> 'cancelled' and pa.institution_year_id is not null
    group by pa.institution_year_id, i.book_id),
  k as (select d.iy, d.bk from d union select a.iy, a.bk from a union select p.iy, p.bk from p)
  select k.iy, k.bk, coalesce(d.sup, p.sup), coalesce(d.q, 0), coalesce(a.q, 0), coalesce(p.q, 0), coalesce(p.dq, 0)
  from k left join d on d.iy = k.iy and d.bk = k.bk
         left join a on a.iy = k.iy and a.bk = k.bk
         left join p on p.iy = k.iy and p.bk = k.bk;
end;
$$;

create function public.supplier_return_candidates(p_supplier uuid)
returns table (book_id uuid, damaged_pending integer, wrong_pending integer, on_hand integer, packed integer,
               free integer, unmet integer, surplus integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_any_permission(array['po_view', 'po_manage']);
  return query
  with sup_books as (
    select bs.book_id bk from public.book_suppliers bs where bs.supplier_id = p_supplier
    union
    select i.book_id from public.po_items i join public.purchase_orders po on po.id = i.po_id
     where po.supplier_id = p_supplier and po.status <> 'cancelled'),
  dw as (
    select i.book_id bk,
           sum(public.po_item_return_pending(i.id, 'damaged'))::integer d,
           sum(public.po_item_return_pending(i.id, 'wrong'))::integer w
    from public.po_items i join public.purchase_orders po on po.id = i.po_id
    where po.supplier_id = p_supplier and po.status <> 'cancelled' and (i.qty_damaged > 0 or i.qty_wrong > 0)
    group by i.book_id),
  m as (select sm.book_id bk, sum(sm.qty)::integer q from public.stock_movements sm
        where sm.book_id in (select bk from sup_books) group by sm.book_id),
  -- ארוז בשקיות שלא נמסרו (לפי מוסד)
  pk as (
    select o.institution_year_id iy, oi.book_id bk, sum(bi.qty)::integer q
    from public.bag_items bi
    join public.bags b on b.id = bi.bag_id
    join public.order_items oi on oi.id = bi.order_item_id
    join public.orders o on o.id = oi.order_id
    where b.status not in ('cancelled', 'delivered') and oi.book_id in (select bk from sup_books)
    group by o.institution_year_id, oi.book_id),
  a as (select pk.bk, sum(pk.q)::integer q from pk group by pk.bk),
  dem as (
    select o.institution_year_id iy, oi.book_id bk, sum(oi.qty)::integer q
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
    join public.academic_years y on y.id = o.year_id
    where y.status <> 'closed' and o.status <> 'cancelled' and oi.status = 'active'
      and oi.book_id in (select bk from sup_books)
    group by o.institution_year_id, oi.book_id),
  dlv as (
    select sm.institution_year_id iy, sm.book_id bk, (-sum(sm.qty))::integer q
    from public.stock_movements sm
    where sm.kind = 'delivered' and sm.book_id in (select bk from sup_books)
    group by sm.institution_year_id, sm.book_id),
  un as (
    select dem.bk, sum(greatest(dem.q - coalesce(dlv.q, 0) - coalesce(pk.q, 0), 0))::integer q
    from dem left join dlv on dlv.iy = dem.iy and dlv.bk = dem.bk
             left join pk on pk.iy = dem.iy and pk.bk = dem.bk
    group by dem.bk)
  select sb.bk,
         coalesce(dw.d, 0), coalesce(dw.w, 0),
         coalesce(m.q, 0), coalesce(a.q, 0),
         coalesce(m.q, 0) - coalesce(a.q, 0),
         coalesce(un.q, 0),
         greatest(coalesce(m.q, 0) - coalesce(a.q, 0) - coalesce(un.q, 0), 0)
  from sup_books sb
  left join dw on dw.bk = sb.bk
  left join m on m.bk = sb.bk
  left join a on a.bk = sb.bk
  left join un on un.bk = sb.bk
  where coalesce(dw.d, 0) + coalesce(dw.w, 0) > 0 or coalesce(m.q, 0) - coalesce(a.q, 0) > 0;
end;
$$;

create function public.dashboard_stats(p_year uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  res jsonb;
  money_ok boolean := public.has_permission('finance_view');
begin
  perform public.require_permission('dashboard_view');
  select jsonb_build_object(
    'institutions', (select count(*) from public.institution_years where year_id = p_year),
    'orders', (select count(*) from public.orders where year_id = p_year and status <> 'cancelled'),
    'orders_by_status', coalesce((select jsonb_object_agg(status, n) from (
        select status, count(*) n from public.orders where year_id = p_year group by status) t), '{}'::jsonb),
    'orders_unhandled', (select count(*) from public.orders where year_id = p_year and status in ('new', 'pending')),
    -- חסר = נדרש − נמסר − ארוז
    'books_missing', coalesce((
        select sum(greatest(d.demand - d.packed - coalesce(dl.delivered, 0), 0))
        from public.demand_by_institution(p_year) d
        left join public.delivered_by_institution(p_year) dl
          on dl.institution_year_id = d.institution_year_id and dl.book_id = d.book_id), 0),
    'books_to_order', coalesce((select sum(greatest(d.demand - d.ordered - d.ordered_draft, 0)) from public.demand_by_institution(p_year) d), 0),
    'po_open', (select count(*) from public.purchase_orders where year_id = p_year and status in ('draft', 'sent', 'partial')),
    'orders_to_pack', (select count(*) from public.orders o where o.year_id = p_year and o.status not in ('cancelled', 'delivered')
                         and (select coalesce(sum(oi.qty), 0) from public.order_items oi where oi.order_id = o.id and oi.status = 'active')
                           > public.order_packed_qty(o.id)),
    'bags_in_progress', (select count(*) from public.bags b join public.orders o on o.id = b.order_id
                         where o.year_id = p_year and b.status in ('picking', 'picked', 'checked')),
    'bags_ready', (select count(*) from public.bags b join public.orders o on o.id = b.order_id
                   where o.year_id = p_year and b.status = 'ready'),
    'deliveries_open', (select count(*) from public.institution_deliveries d join public.institution_years iy on iy.id = d.institution_year_id
                        where iy.year_id = p_year and d.status in ('planned', 'sent')),
    'money', case when money_ok then jsonb_build_object(
        'sales_total', coalesce((select sum(total) from public.orders where year_id = p_year and status <> 'cancelled'), 0),
        'received', coalesce((select sum(p.amount) from public.payments p join public.orders o on o.id = p.order_id
                              where o.year_id = p_year and not p.voided and p.kind in ('payment', 'refund')), 0),
        'open_debt', coalesce((select sum(balance) from public.orders where year_id = p_year and balance > 0 and status <> 'cancelled'), 0),
        'expenses', coalesce((select sum(amount) from public.expenses where year_id = p_year), 0)
                    + coalesce((select sum(d.cost) from public.institution_deliveries d join public.institution_years iy on iy.id = d.institution_year_id
                                where iy.year_id = p_year and d.status <> 'cancelled'), 0),
        'supplier_owed', coalesce((select sum(balance) from public.supplier_balances(p_year)), 0)) end)
  into res;
  return res;
end;
$$;

revoke execute on function public.pack_availability(uuid) from public, anon;
revoke execute on function public.stock_levels() from public, anon;
revoke execute on function public.demand_by_institution(uuid) from public, anon;
revoke execute on function public.supplier_return_candidates(uuid) from public, anon;
revoke execute on function public.dashboard_stats(uuid) from public, anon;
grant execute on function public.pack_availability(uuid) to authenticated;
grant execute on function public.stock_levels() to authenticated;
grant execute on function public.demand_by_institution(uuid) to authenticated;
grant execute on function public.supplier_return_candidates(uuid) to authenticated;
grant execute on function public.dashboard_stats(uuid) to authenticated;

-- ---------- הסרת ההקצאה ----------
drop function if exists public.set_allocation(uuid, uuid, integer);
drop function if exists public.book_allocated(uuid);
drop table if exists public.stock_allocations;

-- הרשאת inventory_allocate – הוסרה מהרשימה; מנקים מהתפקידים ומהחריגות
update public.roles set permissions = permissions - 'inventory_allocate' where permissions ? 'inventory_allocate';
update public.user_profiles set permission_overrides = permission_overrides - 'inventory_allocate'
 where permission_overrides ? 'inventory_allocate';

commit;
