-- שלב ו׳ – קו הזמנות טלפוני (ימות המשיח), 2026-12-19
-- רק יצירת דברים חדשים.
--   student_enrollments – רשימת תלמידים לכל מוסד (וכיתה) בשנה: ת"ז ← מוסד
--   ivr_settings        – הגדרות הקו (שורה אחת)
--   ivr_calls           – יומן שיחות + מצב השיחה (רק השרת כותב, service_role)
--   ivr_save_order      – יצירת ההזמנה מהטלפון (רק service_role)

-- ---------- רשימת תלמידים ----------
create table public.student_enrollments (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers (id) on delete cascade,
  year_id uuid not null references public.academic_years (id) on delete cascade,
  institution_year_id uuid not null references public.institution_years (id) on delete cascade,
  class_id uuid references public.classes (id) on delete set null,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (customer_id, year_id)
);
create index student_enrollments_iy on public.student_enrollments (institution_year_id);
create index student_enrollments_class on public.student_enrollments (class_id);

-- השנה והתאמת הכיתה נקבעות לפי המכירה במוסד
create function public.student_enrollments_fill()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  select iy.year_id into new.year_id from public.institution_years iy where iy.id = new.institution_year_id;
  if new.year_id is null then raise exception 'המוסד לא נמצא בשנה הזו'; end if;
  if new.class_id is not null and not exists (
       select 1 from public.classes c where c.id = new.class_id and c.institution_year_id = new.institution_year_id) then
    raise exception 'הכיתה לא שייכת למוסד הזה';
  end if;
  return new;
end;
$$;
create trigger student_enrollments_fill before insert or update on public.student_enrollments
  for each row execute function public.student_enrollments_fill();
create trigger student_enrollments_updated_at before update on public.student_enrollments
  for each row execute function public.set_updated_at();
create trigger student_enrollments_audit after insert or update or delete on public.student_enrollments
  for each row execute function public.audit_row('רישום תלמיד למוסד');

alter table public.student_enrollments enable row level security;
create policy student_enrollments_select on public.student_enrollments for select to authenticated
  using ((select public.has_permission('customers_view')) or (select public.has_permission('students_manage')));
create policy student_enrollments_insert on public.student_enrollments for insert to authenticated
  with check ((select public.has_permission('students_manage')));
create policy student_enrollments_update on public.student_enrollments for update to authenticated
  using ((select public.has_permission('students_manage'))) with check ((select public.has_permission('students_manage')));
create policy student_enrollments_delete on public.student_enrollments for delete to authenticated
  using ((select public.has_permission('students_manage')));

-- ---------- הגדרות הקו ----------
create table public.ivr_settings (
  id integer primary key default 1 check (id = 1),
  enabled boolean not null default true,
  -- שם התלמיד ברישום עצמי: זיהוי דיבור (דורש יחידות בימות המשיח) או הקלטה
  name_by_voice boolean not null default false,
  greeting text,
  office_phone text,
  closed_message text,
  updated_at timestamptz not null default now()
);
insert into public.ivr_settings (id) values (1);
create trigger ivr_settings_updated_at before update on public.ivr_settings
  for each row execute function public.set_updated_at();
create trigger ivr_settings_audit after update on public.ivr_settings
  for each row execute function public.audit_row('הגדרות קו טלפוני');
alter table public.ivr_settings enable row level security;
create policy ivr_settings_select on public.ivr_settings for select to authenticated
  using ((select public.has_permission('ivr_view')) or (select public.has_permission('ivr_settings')));
create policy ivr_settings_update on public.ivr_settings for update to authenticated
  using ((select public.has_permission('ivr_settings'))) with check ((select public.has_permission('ivr_settings')));

-- ---------- יומן שיחות ----------
create table public.ivr_calls (
  id bigint generated always as identity primary key,
  call_id text not null unique,
  phone text,
  did text,
  id_number text,
  customer_id uuid references public.customers (id) on delete set null,
  order_id uuid references public.orders (id) on delete set null,
  step text not null default 'start',
  state jsonb not null default '{}'::jsonb,
  -- ordered / pending / existing / not_found / closed / invalid / abandoned
  result text,
  name_recording text,
  name_text text,
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ended_at timestamptz
);
create index ivr_calls_started on public.ivr_calls (started_at desc);
create index ivr_calls_customer on public.ivr_calls (customer_id);
alter table public.ivr_calls enable row level security;
create policy ivr_calls_select on public.ivr_calls for select to authenticated
  using ((select public.has_permission('ivr_view')));

-- ---------- יצירת הזמנה מהטלפון ----------
-- p_status: new (תלמיד מזוהה ברשימה, אישור מלא) / pending (רישום עצמי או ניתוק באמצע)
create function public.ivr_save_order(
  p_customer uuid, p_id_number text, p_phone text, p_class uuid, p_books uuid[], p_delivery text,
  p_status text, p_name_text text default null, p_name_recording text default null,
  p_review jsonb default null, p_replace_order uuid default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  iy public.institution_years;
  y text;
  v_cust uuid := p_customer;
  v_idn text := public.norm_id_number(p_id_number);
  v_phone text := left(regexp_replace(coalesce(p_phone, ''), '[^0-9+]', '', 'g'), 30);
  v_first text;
  v_last text;
  v_delivery text := coalesce(p_delivery, 'pickup');
  v_status text := case when p_status = 'new' then 'new' else 'pending' end;
  v_order uuid;
  v_code text;
  o public.orders;
  bad text;
  review jsonb := coalesce(p_review, '{}'::jsonb);
begin
  select * into iy from public.institution_years where id = (select institution_year_id from public.classes where id = p_class);
  if iy.id is null then raise exception 'הכיתה לא נמצאה'; end if;
  select status into y from public.academic_years where id = iy.year_id;
  if y = 'closed' then raise exception 'שנת הלימודים סגורה'; end if;
  if coalesce(array_length(p_books, 1), 0) = 0 then raise exception 'לא נבחרו ספרים'; end if;
  if exists (select 1 from unnest(p_books) b where not exists
               (select 1 from public.class_books cb where cb.class_id = p_class and cb.book_id = b)) then
    raise exception 'ספר שלא ברשימת הכיתה';
  end if;
  select bk.name into bad from unnest(p_books) b
    join public.class_books cb on cb.class_id = p_class and cb.book_id = b
    join public.books bk on bk.id = b
   where coalesce(cb.order_deadline, iy.order_deadline) is not null
     and public.israel_today() > coalesce(cb.order_deadline, iy.order_deadline)
   limit 1;
  if bad is not null then raise exception 'עבר המועד להזמנת "%"', bad; end if;
  if v_delivery not in ('pickup', 'institution_day') or (v_delivery = 'institution_day' and iy.sale_day_date is null) then
    v_delivery := 'pickup';
  end if;

  -- לקוח: קיים לפי ת"ז, או חדש (רישום עצמי)
  if v_cust is null and v_idn is not null then
    select c.id into v_cust from public.customers c join public.customer_private p on p.customer_id = c.id
     where public.norm_id_number(p.id_number) = v_idn order by c.created_at limit 1;
  end if;
  if v_cust is null then
    v_first := nullif(split_part(trim(coalesce(p_name_text, '')), ' ', 1), '');
    v_last := nullif(trim(substr(trim(coalesce(p_name_text, '')), length(coalesce(v_first, '')) + 1)), '');
    insert into public.customers (first_name, last_name, phone, notes)
    values (left(coalesce(v_first, 'לא ידוע'), 60), left(coalesce(v_last, '(קו טלפוני)'), 60), nullif(v_phone, ''),
            'נוצר מרישום עצמי בקו הטלפוני' || case when p_name_recording is not null then ' · הקלטת שם: ' || p_name_recording else '' end)
    returning id into v_cust;
    if v_idn is not null then
      insert into public.customer_private (customer_id, id_number) values (v_cust, v_idn);
    end if;
    review := review || jsonb_build_object('name', coalesce(nullif(trim(coalesce(p_name_text, '')), ''), 'לא ידוע – רישום עצמי בטלפון'));
  else
    update public.customers c set phone = coalesce(c.phone, nullif(v_phone, '')) where c.id = v_cust;
  end if;

  -- הזמנה טלפונית קודמת שלא הושלמה – מוחלפת בחדשה
  if p_replace_order is not null then
    update public.orders set status = 'cancelled', cancel_reason = 'הוחלפה בהזמנה טלפונית חדשה'
     where id = p_replace_order and customer_id = v_cust and status = 'pending' and source = 'phone'
       and not exists (select 1 from public.bags where order_id = p_replace_order and status <> 'cancelled');
  end if;

  if exists (select 1 from public.orders where customer_id = v_cust and class_id = p_class and status <> 'cancelled') then
    raise exception 'כבר קיימת הזמנה לתלמיד בכיתה הזו';
  end if;

  insert into public.orders (class_id, customer_id, student_name, delivery_method, notes, source, status,
                             needs_review, review_details)
  select p_class, v_cust, c.first_name || ' ' || c.last_name, v_delivery, nullif(trim(coalesce(p_note, '')), ''), 'phone', v_status,
         review <> '{}'::jsonb, case when review <> '{}'::jsonb then review end
  from public.customers c where c.id = v_cust
  returning id into v_order;

  perform set_config('app.order_creating', 'on', true);
  insert into public.order_items (order_id, book_id, qty)
  select v_order, cb.book_id, greatest(cb.qty_per_student, 1)
  from public.class_books cb
  where cb.class_id = p_class and cb.book_id in (select distinct unnest(p_books));
  perform set_config('app.order_creating', 'off', true);

  insert into public.order_events (order_id, user_name, event, description)
  select v_order, 'קו טלפוני', 'items',
         'ספרים בהזמנה: ' || string_agg(b.name || ' × ' || oi.qty, ', ' order by b.name)
         || case when v_status = 'pending' then ' · ממתינה לאישור' else '' end
  from public.order_items oi join public.books b on b.id = oi.book_id
  where oi.order_id = v_order;

  v_code := public.random_link_code();
  insert into public.order_links (code, kind, institution_year_id, class_id, order_id)
  values (v_code, 'order', iy.id, p_class, v_order);

  select * into o from public.orders where id = v_order;
  return jsonb_build_object('order_id', v_order, 'number', o.number, 'total', o.total, 'status', o.status,
                            'customer_id', v_cust, 'view_code', v_code);
end;
$$;

-- אישור הזמנה טלפונית שממתינה (תלמיד מזוהה שאישר בשיחה חוזרת)
create function public.ivr_confirm_order(p_order uuid, p_customer uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  update public.orders set status = 'new'
   where id = p_order and customer_id = p_customer and status = 'pending' and source = 'phone'
   returning * into o;
  if o.id is null then raise exception 'ההזמנה לא נמצאה'; end if;
  insert into public.order_events (order_id, user_name, event, description)
  values (o.id, 'קו טלפוני', 'status', 'ההזמנה אושרה בשיחה חוזרת');
  return jsonb_build_object('order_id', o.id, 'number', o.number, 'total', o.total);
end;
$$;

revoke execute on function public.ivr_save_order(uuid, text, text, uuid, uuid[], text, text, text, text, jsonb, uuid, text) from public, anon, authenticated;
revoke execute on function public.ivr_confirm_order(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.student_enrollments_fill() from public, anon, authenticated;
grant execute on function public.ivr_save_order(uuid, text, text, uuid, uuid[], text, text, text, text, jsonb, uuid, text) to service_role;
grant execute on function public.ivr_confirm_order(uuid, uuid) to service_role;
