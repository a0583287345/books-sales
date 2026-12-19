-- שלב ו׳ – שליפות לקו הטלפוני (רק service_role). רק יצירה.

-- מצב ההזמנה במוסד: ok / closed_year / not_open / locked (כמו בקישור הציבורי)
create function public.ivr_iy_state(p_iy uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
declare iy public.institution_years; y text;
begin
  select * into iy from public.institution_years where id = p_iy;
  if iy.id is null then return 'not_found'; end if;
  select status into y from public.academic_years where id = iy.year_id;
  if y = 'closed' then return 'closed_year'; end if;
  if iy.sale_open_date is not null and public.israel_today() < iy.sale_open_date then return 'not_open'; end if;
  if iy.order_deadline is not null and public.israel_today() > iy.order_deadline then return 'locked'; end if;
  if iy.order_deadline is null and iy.sale_close_date is not null and public.israel_today() > iy.sale_close_date then
    return 'locked';
  end if;
  return 'ok';
end;
$$;

-- זיהוי לפי ת"ז: הלקוח, הרישום שלו בשנה הנוכחית, וההזמנות שלו בשנה הנוכחית
create function public.ivr_identify(p_id_number text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_idn text := public.norm_id_number(p_id_number);
  v_year uuid;
  c public.customers;
  res jsonb;
begin
  select id into v_year from public.academic_years where is_current limit 1;
  select cu.* into c from public.customers cu join public.customer_private p on p.customer_id = cu.id
   where public.norm_id_number(p.id_number) = v_idn order by cu.created_at limit 1;
  res := jsonb_build_object('year_id', v_year, 'customer', null, 'enrollment', null, 'orders', '[]'::jsonb);
  if c.id is null then return res; end if;
  res := res || jsonb_build_object('customer', jsonb_build_object(
    'id', c.id, 'first_name', c.first_name, 'last_name', c.last_name, 'email', c.email));
  res := res || jsonb_build_object('enrollment', (
    select jsonb_build_object('iy_id', e.institution_year_id, 'inst_name', i.name, 'class_id', e.class_id,
                              'class_name', cl.name, 'state', public.ivr_iy_state(e.institution_year_id),
                              'sale_day', iy.sale_day_date)
    from public.student_enrollments e
    join public.institution_years iy on iy.id = e.institution_year_id
    join public.institutions i on i.id = iy.institution_id
    left join public.classes cl on cl.id = e.class_id
    where e.customer_id = c.id and e.year_id = v_year));
  res := res || jsonb_build_object('orders', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', o.id, 'number', o.number, 'status', o.status, 'source', o.source, 'total', o.total, 'class_id', o.class_id,
      'iy_id', o.institution_year_id,
      'items', (select coalesce(sum(oi.qty), 0) from public.order_items oi where oi.order_id = o.id and oi.status = 'active'),
      'has_bags', exists (select 1 from public.bags b where b.order_id = o.id and b.status <> 'cancelled'))
      order by o.created_at desc)
    from public.orders o where o.customer_id = c.id and o.year_id = v_year and o.status <> 'cancelled'), '[]'::jsonb));
  return res;
end;
$$;

-- מוסדות שההזמנה בהם פתוחה בשנה הנוכחית
create function public.ivr_open_institutions()
returns table (iy_id uuid, number integer, name text, sale_day date)
language sql stable security definer set search_path = '' as $$
  select iy.id, i.number, i.name, iy.sale_day_date
  from public.institution_years iy
  join public.institutions i on i.id = iy.institution_id
  join public.academic_years y on y.id = iy.year_id
  where y.is_current and public.ivr_iy_state(iy.id) = 'ok'
    and exists (select 1 from public.classes c where c.institution_year_id = iy.id)
  order by i.name;
$$;

-- ספרים לכיתה (רק כאלה שעוד אפשר להזמין), חובה קודם
create function public.ivr_class_books(p_class uuid)
returns table (book_id uuid, name text, price numeric, qty integer, required boolean)
language sql stable security definer set search_path = '' as $$
  select cb.book_id, b.name, cb.sale_price, greatest(cb.qty_per_student, 1), cb.is_required
  from public.class_books cb
  join public.books b on b.id = cb.book_id
  join public.classes c on c.id = cb.class_id
  join public.institution_years iy on iy.id = c.institution_year_id
  where cb.class_id = p_class
    and (coalesce(cb.order_deadline, iy.order_deadline) is null
         or public.israel_today() <= coalesce(cb.order_deadline, iy.order_deadline))
  order by cb.is_required desc, cb.sort_order, b.name;
$$;

revoke execute on function public.ivr_iy_state(uuid) from public, anon, authenticated;
revoke execute on function public.ivr_identify(text) from public, anon, authenticated;
revoke execute on function public.ivr_open_institutions() from public, anon, authenticated;
revoke execute on function public.ivr_class_books(uuid) from public, anon, authenticated;
grant execute on function public.ivr_iy_state(uuid) to service_role;
grant execute on function public.ivr_identify(text) to service_role;
grant execute on function public.ivr_open_institutions() to service_role;
grant execute on function public.ivr_class_books(uuid) to service_role;
