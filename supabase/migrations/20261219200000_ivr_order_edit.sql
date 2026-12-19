-- קו טלפוני – עריכת הזמנה קיימת כבקשת שינוי (2026-12-19). רק הוספה.
--   הורה עם הזמנה קיימת: שמיעת ההזמנה / עריכה ברשימה רציפה / ביטול כל ההזמנה → בקשת שינוי שהמשרד מאשר
--   (אותו מסך ואותו אישור כמו בקשות מהקישור; decide_change_request מבצע לפי הכללים הרגילים)

-- מקור הבקשה: קישור / טלפון
alter table public.online_change_requests add column source text not null default 'online'
  check (source in ('online', 'phone'));

-- מצב "הזמנה קיימת": גם עריכה (ברירת מחדל חדשה)
alter table public.ivr_settings drop constraint if exists ivr_settings_existing_mode_check;
alter table public.ivr_settings add constraint ivr_settings_existing_mode_check check (existing_mode in ('say', 'edit', 'transfer'));
alter table public.ivr_settings alter column existing_mode set default 'edit';
update public.ivr_settings set existing_mode = 'edit' where existing_mode = 'say';

-- פריטי ההזמנה להקראה ולעריכה: האם אפשר לבקש להוריד (לא ארוז / לא נמסר / לפני מועד הביטול)
create function public.ivr_order_items(p_order uuid)
returns table (book_id uuid, name text, price numeric, can_remove boolean, reason text)
language sql stable security definer set search_path = '' as $$
  select oi.book_id, coalesce(nullif(trim(b.spoken_name), ''), b.name), oi.unit_price * oi.qty,
         public.item_packed(oi.id) = 0
           and (oi.cancel_deadline is null or public.israel_today() <= oi.cancel_deadline),
         case when public.item_packed(oi.id) > 0 then 'packed'
              when oi.cancel_deadline is not null and public.israel_today() > oi.cancel_deadline then 'deadline' end
  from public.order_items oi join public.books b on b.id = oi.book_id
  where oi.order_id = p_order and oi.status = 'active'
  order by b.name;
$$;

-- בקשת שינוי מהטלפון (רק service_role). אותן בדיקות כמו בקישור + אי אפשר להוריד ארוז / אחרי מועד הביטול
create function public.ivr_request_change(p_order uuid, p_customer uuid, p_add uuid[], p_remove uuid[], p_cancel boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  o public.orders;
  v_add uuid[] := array(select distinct x from unnest(coalesce(p_add, '{}')) x);
  v_remove uuid[] := array(select distinct x from unnest(coalesce(p_remove, '{}')) x);
  v_cancel boolean := coalesce(p_cancel, false);
  bad text;
  req uuid;
  descr text;
begin
  select * into o from public.orders where id = p_order and customer_id = p_customer;
  if o.id is null then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if o.status in ('cancelled', 'delivered') or public.ivr_iy_state(o.institution_year_id) <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', 'locked');
  end if;
  if (select count(*) from public.online_change_requests where order_id = o.id and created_at > now() - interval '1 day') >= 10 then
    return jsonb_build_object('ok', false, 'reason', 'too_many');
  end if;

  if v_cancel then
    v_add := '{}'; v_remove := '{}';
    if exists (select 1 from public.bags where order_id = o.id and status <> 'cancelled')
       or exists (select 1 from public.order_items oi where oi.order_id = o.id and oi.status = 'active'
                  and oi.cancel_deadline is not null and public.israel_today() > oi.cancel_deadline) then
      return jsonb_build_object('ok', false, 'reason', 'cannot_cancel');
    end if;
  else
    select b.name into bad from unnest(v_add) x
      left join public.class_books cb on cb.class_id = o.class_id and cb.book_id = x
      left join public.books b on b.id = x
      left join public.institution_years iy on iy.id = o.institution_year_id
    where cb.id is null
       or (coalesce(cb.order_deadline, iy.order_deadline) is not null and public.israel_today() > coalesce(cb.order_deadline, iy.order_deadline))
       or exists (select 1 from public.order_items oi where oi.order_id = o.id and oi.book_id = x and oi.status = 'active')
    limit 1;
    if found then return jsonb_build_object('ok', false, 'reason', 'bad_add', 'book', bad); end if;
    if exists (select 1 from unnest(v_remove) x
               where not exists (select 1 from public.ivr_order_items(o.id) i where i.book_id = x and i.can_remove)) then
      return jsonb_build_object('ok', false, 'reason', 'bad_remove');
    end if;
    if cardinality(v_add) = 0 and cardinality(v_remove) = 0 then
      return jsonb_build_object('ok', false, 'reason', 'empty');
    end if;
  end if;

  update public.online_change_requests set status = 'replaced' where order_id = o.id and status = 'pending';
  insert into public.online_change_requests (order_id, add_books, remove_books, delivery_method, cancel_order, note, source)
  values (o.id, v_add, v_remove, null, v_cancel, case when v_cancel then 'ביטול ההזמנה בקו הטלפוני' end, 'phone')
  returning id into req;

  descr := case when v_cancel then 'בקשה לבטל את ההזמנה'
    else concat_ws('; ',
      case when cardinality(v_add) > 0 then 'להוסיף: ' || (select string_agg(b.name, ', ') from public.books b where b.id = any(v_add)) end,
      case when cardinality(v_remove) > 0 then 'להוריד: ' || (select string_agg(b.name, ', ') from public.books b where b.id = any(v_remove)) end)
    end;
  insert into public.order_events (order_id, user_name, event, description)
  values (o.id, 'קו טלפוני', 'change_request', 'בקשת שינוי מהקו הטלפוני (ממתינה לאישור): ' || descr);

  return jsonb_build_object('ok', true, 'request_id', req);
end;
$$;

revoke execute on function public.ivr_order_items(uuid) from public, anon, authenticated;
revoke execute on function public.ivr_request_change(uuid, uuid, uuid[], uuid[], boolean) from public, anon, authenticated;
grant execute on function public.ivr_order_items(uuid) to service_role;
grant execute on function public.ivr_request_change(uuid, uuid, uuid[], uuid[], boolean) to service_role;
