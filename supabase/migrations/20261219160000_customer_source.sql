-- מקור הלקוח – ערוץ ההגעה (2026-12-19). רק הוספה (עמודה, פונקציה וטריגר חדשים).
--   office = נוצר במשרד (מסך לקוחות / הזמנה חדשה) · online = הזמנה בקישור · phone = קו טלפוני (רישום עצמי)
--   import = ייבוא מאקסל · enrollment = רשימת תלמידים של מוסד
alter table public.customers add column source text
  check (source in ('office', 'online', 'phone', 'import', 'enrollment'));

-- נקבע אוטומטית ביצירה כשלא נשלח: לפי ההערה שהפונקציות הציבוריות כותבות, אחרת – במשרד
create function public.customers_set_source()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.source is null then
    new.source := case
      when coalesce(new.notes, '') like 'נוצר מהזמנה בקישור%' then 'online'
      when coalesce(new.notes, '') like 'נוצר מרישום עצמי בקו הטלפוני%' then 'phone'
      else 'office' end;
  end if;
  return new;
end;
$$;
revoke execute on function public.customers_set_source() from public, anon, authenticated;
create trigger customers_set_source before insert on public.customers
  for each row execute function public.customers_set_source();

-- לקוחות קיימים: לפי ההערה, אחרת לפי ההזמנה הראשונה, אחרת במשרד (בלי שורה ביומן לכל לקוח)
select set_config('app.skip_row_audit', 'on', true);
update public.customers c set source = case
  when coalesce(c.notes, '') like 'נוצר מהזמנה בקישור%' then 'online'
  when coalesce(c.notes, '') like 'נוצר מרישום עצמי בקו הטלפוני%' then 'phone'
  when (select o.source from public.orders o where o.customer_id = c.id order by o.created_at limit 1) = 'online' then 'online'
  when (select o.source from public.orders o where o.customer_id = c.id order by o.created_at limit 1) = 'phone' then 'phone'
  else 'office' end
where c.source is null;
