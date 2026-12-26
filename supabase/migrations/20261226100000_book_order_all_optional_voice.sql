-- 1. סדר הספרים ברשימת הכיתה קובע בכל מקום (קישור, טלפון, הזמנה, אריזה, מדבקות, מיילים)
-- 2. אין יותר "חובה/רשות" – כל הספרים רשות (העמודה is_required נשארת במסד, לא בשימוש)
-- 3. קול ומהירות ההקראה בקו הטלפוני

-- המיקום של ספר ברשימת הכיתה; ספר שכבר לא ברשימה – בסוף
create function public.book_sort(p_class uuid, p_book uuid)
returns integer
language sql stable
set search_path to ''
as $$
  select coalesce((select cb.sort_order from public.class_books cb where cb.class_id = p_class and cb.book_id = p_book), 2147483647);
$$;
revoke all on function public.book_sort(uuid, uuid) from public, anon, authenticated;

-- שמירת סדר חדש לרשימת הכיתה – פעולה אחת, שורה אחת ביומן
create function public.reorder_class_books(p_class uuid, p_ids uuid[])
returns void
language plpgsql security definer
set search_path to ''
as $$
begin
  perform public.require_permission('classes_manage');
  if (select count(distinct x) from unnest(p_ids) x) <> cardinality(p_ids)
     or (select count(*) from public.class_books where class_id = p_class) <> cardinality(p_ids)
     or exists (select 1 from public.class_books where class_id = p_class and id <> all (p_ids)) then
    raise exception 'רשימת הספרים השתנתה בינתיים – יש לרענן את המסך ולסדר שוב';
  end if;
  perform set_config('app.skip_row_audit', 'on', true);
  update public.class_books cb set sort_order = t.ord
  from unnest(p_ids) with ordinality as t(id, ord)
  where cb.id = t.id and cb.class_id = p_class and cb.sort_order is distinct from t.ord;
  perform set_config('app.skip_row_audit', 'off', true);
  insert into public.audit_logs (action, entity, entity_id, description)
  values ('update', 'classes', p_class::text,
          format('שונה סדר הספרים בכיתה "%s"', (select name from public.classes where id = p_class)));
end;
$$;
revoke all on function public.reorder_class_books(uuid, uuid[]) from public, anon;
grant execute on function public.reorder_class_books(uuid, uuid[]) to authenticated;

-- הכול רשות
alter table public.class_books alter column is_required set default false;
alter table public.order_items alter column is_required set default false;
select set_config('app.skip_row_audit', 'on', true);
update public.class_books cb set is_required = false
from public.classes c
join public.institution_years iy on iy.id = c.institution_year_id
join public.academic_years y on y.id = iy.year_id
where c.id = cb.class_id and cb.is_required and y.status <> 'closed';
select set_config('app.skip_row_audit', 'off', true);

-- קול ומהירות (ריק = ברירת המחדל של ימות המשיח); tts_synced = מה שעודכן בפועל בשלוחה ("קול|מהירות")
alter table public.ivr_settings
  add column tts_voice text check (tts_voice ~ '^[A-Za-z0-9_-]{1,40}$'),
  add column tts_rate smallint not null default 0 check (tts_rate between -10 and 10),
  add column tts_synced text;
