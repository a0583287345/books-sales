-- סדר הספרים לפי רשימת הכיתה בכל המסכים, ההדפסות, המיילים והטלפון (עדכון פונקציות קיימות – להריץ ב-SQL Editor)
-- דורש קודם: 20261226100000_book_order_all_optional_voice.sql

CREATE OR REPLACE FUNCTION public.bag_labels(p_bags uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      'items', (select jsonb_agg(jsonb_build_object('name', b.name, 'code', b.code, 'qty', bi.qty) order by public.book_sort(o.class_id, oi.book_id), b.name)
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
$function$
;

CREATE OR REPLACE FUNCTION public.order_pack_details(p_order uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
        order by public.book_sort(o.class_id, oi.book_id), b.name)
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
$function$
;

CREATE OR REPLACE FUNCTION public.order_email_data(p_orders uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  res jsonb;
  def_pay text;
  def_pickup text;
begin
  perform public.require_permission('emails_send');
  select s.default_payment_instructions, s.default_pickup_info into def_pay, def_pickup from public.email_settings s where s.id = 1;

  select coalesce(jsonb_agg(x order by x->>'inst_name', x->>'class_name', x->>'student_name'), '[]'::jsonb) into res
  from (
    select jsonb_build_object(
      'order_id', o.id, 'number', o.number, 'status', o.status, 'delivery_method', o.delivery_method,
      'student_name', o.student_name, 'customer_id', c.id, 'parent_name', c.parent_name,
      'email', c.email, 'email_opt_out', c.email_opt_out, 'phone', c.phone,
      'inst_name', i.name, 'class_name', cl.name, 'sale_day_date', iy.sale_day_date, 'sale_day_notes', iy.sale_day_notes,
      'total', o.total, 'paid_amount', o.paid_amount, 'balance', o.balance,
      'qty_total', coalesce((select sum(oi.qty) from public.order_items oi where oi.order_id = o.id and oi.status = 'active'), 0),
      'qty_ready', coalesce((select sum(bi.qty) from public.bag_items bi join public.bags b on b.id = bi.bag_id
                             where b.order_id = o.id and b.status = 'ready'), 0),
      'qty_delivered', coalesce((select sum(bi.qty) from public.bag_items bi join public.bags b on b.id = bi.bag_id
                                 where b.order_id = o.id and b.status = 'delivered'), 0),
      'books', coalesce((select jsonb_agg(jsonb_build_object('name', bk.name, 'qty', oi.qty) order by public.book_sort(o.class_id, oi.book_id), bk.name)
                         from public.order_items oi join public.books bk on bk.id = oi.book_id
                         where oi.order_id = o.id and oi.status = 'active'), '[]'::jsonb),
      'payment_instructions', coalesce(nullif(trim(cl.payment_instructions), ''), nullif(trim(iy.payment_instructions), ''), def_pay),
      'pickup_info', coalesce(nullif(trim(cl.pickup_info), ''), nullif(trim(iy.pickup_info), ''), def_pickup),
      'last_ready_email', (select max(coalesce(e.sent_at, e.created_at)) from public.email_outbox e
                           where e.order_id = o.id and e.kind in ('ready', 'ready_partial') and e.status in ('sent', 'queued')),
      'last_reminder_email', (select max(coalesce(e.sent_at, e.created_at)) from public.email_outbox e
                              where e.order_id = o.id and e.kind = 'payment_reminder' and e.status in ('sent', 'queued'))
    ) x
    from public.orders o
    join public.customers c on c.id = o.customer_id
    join public.classes cl on cl.id = o.class_id
    join public.institution_years iy on iy.id = o.institution_year_id
    join public.institutions i on i.id = iy.institution_id
    where o.id = any(p_orders)
  ) t;
  return res;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.online_confirm_data(p_view_code text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'order_id', o.id, 'number', o.number, 'customer_id', o.customer_id, 'student_name', o.student_name,
    'parent_name', c.parent_name, 'email', c.email, 'created_at', o.created_at, 'source', o.source,
    'inst_name', i.name, 'class_name', cl.name, 'total', o.total, 'paid_amount', o.paid_amount, 'balance', o.balance,
    'delivery_method', o.delivery_method, 'sale_day_date', iy.sale_day_date, 'sale_day_notes', iy.sale_day_notes,
    'books', coalesce((select jsonb_agg(jsonb_build_object('name', b.name, 'qty', oi.qty) order by public.book_sort(o.class_id, oi.book_id), b.name)
                       from public.order_items oi join public.books b on b.id = oi.book_id
                       where oi.order_id = o.id and oi.status = 'active'), '[]'::jsonb),
    'already_sent', exists (select 1 from public.email_outbox e where e.order_id = o.id and e.kind = 'order_confirm'))
    || public._class_texts(o.class_id)
  from public.order_links l
  join public.orders o on o.id = l.order_id
  join public.customers c on c.id = o.customer_id
  join public.classes cl on cl.id = o.class_id
  join public.institution_years iy on iy.id = o.institution_year_id
  join public.institutions i on i.id = iy.institution_id
  where l.kind = 'order' and l.code = p_view_code;
$function$
;

CREATE OR REPLACE FUNCTION public.change_request_mail_data(p_request uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'request_id', r.id, 'status', r.status, 'created_at', r.created_at, 'decided_at', r.decided_at,
    'reason', r.decision_reason, 'note', r.note, 'cancel_order', r.cancel_order, 'delivery_method_req', r.delivery_method,
    'received_emailed', r.received_emailed, 'decision_emailed', r.decision_emailed,
    'add', (select coalesce(jsonb_agg(b.name order by public.book_sort(o.class_id, b.id), b.name), '[]'::jsonb) from public.books b where b.id = any(r.add_books)),
    'remove', (select coalesce(jsonb_agg(b.name order by public.book_sort(o.class_id, b.id), b.name), '[]'::jsonb) from public.books b where b.id = any(r.remove_books)),
    'view_code', (select code from public.order_links l where l.kind = 'order' and l.order_id = o.id),
    'order_id', o.id, 'number', o.number, 'customer_id', o.customer_id, 'student_name', o.student_name,
    'parent_name', c.parent_name, 'email', c.email,
    'inst_name', i.name, 'class_name', cl.name, 'total', o.total, 'paid_amount', o.paid_amount, 'balance', o.balance,
    'delivery_method', o.delivery_method, 'sale_day_date', iy.sale_day_date, 'sale_day_notes', iy.sale_day_notes,
    'books', coalesce((select jsonb_agg(jsonb_build_object('name', b.name, 'qty', oi.qty) order by public.book_sort(o.class_id, oi.book_id), b.name)
                       from public.order_items oi join public.books b on b.id = oi.book_id
                       where oi.order_id = o.id and oi.status = 'active'), '[]'::jsonb))
    || public._class_texts(o.class_id)
  from public.online_change_requests r
  join public.orders o on o.id = r.order_id
  join public.customers c on c.id = o.customer_id
  join public.classes cl on cl.id = o.class_id
  join public.institution_years iy on iy.id = o.institution_year_id
  join public.institutions i on i.id = iy.institution_id
  where r.id = p_request;
$function$
;

CREATE OR REPLACE FUNCTION public.public_order_form(p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  l public.order_links;
  st text;
  iy public.institution_years;
  base jsonb;
  o public.orders;
begin
  select * into l from public.order_links where code = trim(coalesce(p_code, ''));
  st := public._online_link_state(l);
  base := jsonb_build_object('contact', (select nullif(trim(public_contact), '') from public.email_settings where id = 1));
  if st = 'not_found' then return base || jsonb_build_object('state', st); end if;

  select * into iy from public.institution_years where id = l.institution_year_id;
  base := base || jsonb_build_object(
    'kind', l.kind,
    'institution', (select name from public.institutions where id = iy.institution_id),
    'year', (select name from public.academic_years where id = iy.year_id),
    'deadline', iy.order_deadline,
    'open_date', iy.sale_open_date);

  if l.kind = 'order' then
    if not l.is_active then return base || jsonb_build_object('state', 'inactive'); end if;
    select * into o from public.orders where id = l.order_id;
    return base || jsonb_build_object('state', 'ok', 'order', jsonb_build_object(
      'number', o.number, 'status', o.status, 'student_name', o.student_name,
      'class_name', (select name from public.classes where id = o.class_id),
      'created_at', o.created_at, 'delivery_method', o.delivery_method,
      'total', o.total, 'paid_amount', o.paid_amount, 'balance', o.balance,
      'books', coalesce((select jsonb_agg(jsonb_build_object('name', b.name, 'qty', oi.qty, 'price', oi.unit_price) order by public.book_sort(o.class_id, oi.book_id), b.name)
                         from public.order_items oi join public.books b on b.id = oi.book_id
                         where oi.order_id = o.id and oi.status = 'active'), '[]'::jsonb),
      'sale_day_date', iy.sale_day_date)
      || public._class_texts(o.class_id));
  end if;

  if st <> 'ok' then return base || jsonb_build_object('state', st); end if;

  return base || jsonb_build_object(
    'state', 'ok',
    'sale_day_date', iy.sale_day_date,
    'sale_day_notes', iy.sale_day_notes,
    'classes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'name', c.name,
        'books', coalesce((
          select jsonb_agg(jsonb_build_object(
            'book_id', cb.book_id, 'name', b.name, 'qty', cb.qty_per_student, 'price', cb.sale_price,
            'required', cb.is_required,
            'closed', coalesce(cb.order_deadline, iy.order_deadline) is not null
                      and public.israel_today() > coalesce(cb.order_deadline, iy.order_deadline))
            order by cb.sort_order, b.name)
          from public.class_books cb join public.books b on b.id = cb.book_id
          where cb.class_id = c.id), '[]'::jsonb))
        || public._class_texts(c.id)
        order by c.sort_order, c.name)
      from public.classes c
      where c.institution_year_id = iy.id
        and (l.kind = 'institution' or c.id = l.class_id)
        and exists (select 1 from public.class_books cb where cb.class_id = c.id)
        and not exists (select 1 from public.order_links cl where cl.kind = 'class' and cl.class_id = c.id
                        and not cl.is_active and l.kind = 'institution')), '[]'::jsonb));
end;
$function$
;

CREATE OR REPLACE FUNCTION public.public_order_view(p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  l public.order_links;
  o public.orders;
  iy public.institution_years;
  st text;
  pend public.online_change_requests;
  last_dec public.online_change_requests;
  names jsonb;
begin
  select * into l from public.order_links where code = trim(coalesce(p_code, '')) and kind = 'order';
  if l.id is null then return jsonb_build_object('state', 'not_found'); end if;
  if not l.is_active then return jsonb_build_object('state', 'inactive'); end if;
  select * into o from public.orders where id = l.order_id;
  select * into iy from public.institution_years where id = o.institution_year_id;
  st := public._online_link_state(l);

  select * into pend from public.online_change_requests where order_id = o.id and status = 'pending' order by created_at desc limit 1;
  select * into last_dec from public.online_change_requests where order_id = o.id and status in ('approved', 'rejected')
    order by decided_at desc limit 1;
  select coalesce(jsonb_object_agg(b.id, b.name), '{}'::jsonb) into names
  from public.books b
  where b.id = any(coalesce(pend.add_books, '{}') || coalesce(pend.remove_books, '{}'));

  return jsonb_build_object(
    'state', 'ok',
    'contact', (select nullif(trim(public_contact), '') from public.email_settings where id = 1),
    'institution', (select name from public.institutions where id = iy.institution_id),
    'year', (select name from public.academic_years where id = iy.year_id),
    'deadline', iy.order_deadline,
    'sale_day_date', iy.sale_day_date,
    'can_change', st = 'ok' and o.status not in ('cancelled', 'delivered'),
    'order', jsonb_build_object(
      'number', o.number, 'status', o.status, 'student_name', o.student_name,
      'class_name', (select name from public.classes where id = o.class_id),
      'created_at', o.created_at, 'delivery_method', o.delivery_method,
      'total', o.total, 'paid_amount', o.paid_amount, 'balance', o.balance,
      'books', coalesce((select jsonb_agg(jsonb_build_object('book_id', oi.book_id, 'name', b.name, 'qty', oi.qty, 'price', oi.unit_price)
                                         order by public.book_sort(o.class_id, oi.book_id), b.name)
                         from public.order_items oi join public.books b on b.id = oi.book_id
                         where oi.order_id = o.id and oi.status = 'active'), '[]'::jsonb),
      'sale_day_date', iy.sale_day_date) || public._class_texts(o.class_id),
    'class_books', coalesce((public._public_classes(o.institution_year_id, o.class_id))->0->'books', '[]'::jsonb),
    'pending', case when pend.id is null then null else jsonb_build_object(
      'created_at', pend.created_at, 'cancel_order', pend.cancel_order, 'delivery_method', pend.delivery_method, 'note', pend.note,
      'add', (select coalesce(jsonb_agg(names->>(x::text)), '[]'::jsonb) from unnest(pend.add_books) x),
      'remove', (select coalesce(jsonb_agg(names->>(x::text)), '[]'::jsonb) from unnest(pend.remove_books) x)) end,
    'last_decision', case when last_dec.id is null then null else jsonb_build_object(
      'status', last_dec.status, 'decided_at', last_dec.decided_at, 'reason', last_dec.decision_reason) end);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.ivr_class_books(p_class uuid)
 RETURNS TABLE(book_id uuid, name text, price numeric, qty integer, required boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select cb.book_id, b.name, cb.sale_price, greatest(cb.qty_per_student, 1), cb.is_required
  from public.class_books cb
  join public.books b on b.id = cb.book_id
  join public.classes c on c.id = cb.class_id
  join public.institution_years iy on iy.id = c.institution_year_id
  where cb.class_id = p_class
    and (coalesce(cb.order_deadline, iy.order_deadline) is null
         or public.israel_today() <= coalesce(cb.order_deadline, iy.order_deadline))
  order by cb.sort_order, b.name;
$function$
;

CREATE OR REPLACE FUNCTION public.ivr_order_items(p_order uuid)
 RETURNS TABLE(book_id uuid, name text, price numeric, can_remove boolean, reason text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select oi.book_id, coalesce(nullif(trim(b.spoken_name), ''), b.name), oi.unit_price * oi.qty,
         public.item_packed(oi.id) = 0
           and (oi.cancel_deadline is null or public.israel_today() <= oi.cancel_deadline),
         case when public.item_packed(oi.id) > 0 then 'packed'
              when oi.cancel_deadline is not null and public.israel_today() > oi.cancel_deadline then 'deadline' end
  from public.order_items oi join public.books b on b.id = oi.book_id
  where oi.order_id = p_order and oi.status = 'active'
  order by public.book_sort((select o.class_id from public.orders o where o.id = p_order), oi.book_id), b.name;
$function$
;

CREATE OR REPLACE FUNCTION public.copy_class_books(p_source_class uuid, p_target_class uuid, p_replace boolean DEFAULT false)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  n integer;
  shift integer;
begin
  perform public.require_permission('classes_copy');
  if p_source_class = p_target_class then raise exception 'כיתת המקור והיעד זהות'; end if;
  perform set_config('app.skip_row_audit', 'on', true);
  if p_replace then delete from public.class_books where class_id = p_target_class; end if;
  -- ספרים שנוספים לרשימה קיימת – אחרי הקיימים
  select coalesce(max(sort_order), 0) into shift from public.class_books where class_id = p_target_class;
  insert into public.class_books (class_id, book_id, qty_per_student, sale_price, supplier_id, is_required,
                                  order_deadline, cancel_deadline, notes, sort_order)
  select p_target_class, book_id, qty_per_student, sale_price, supplier_id, is_required,
         order_deadline, cancel_deadline, notes, sort_order + shift
  from public.class_books where class_id = p_source_class
  on conflict (class_id, book_id) do nothing;
  get diagnostics n = row_count;
  perform set_config('app.skip_row_audit', 'off', true);
  insert into public.audit_logs (action, entity, entity_id, description)
  values ('copy', 'classes', p_target_class::text,
          format('הועתקו %s ספרים מכיתה "%s" לכיתה "%s"%s', n,
                 (select name from public.classes where id = p_source_class),
                 (select name from public.classes where id = p_target_class),
                 case when p_replace then ' (במקום הרשימה הקודמת)' else '' end));
  return n;
end;
$function$
;
