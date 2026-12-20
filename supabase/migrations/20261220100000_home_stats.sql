-- =====================================================================
-- מסך ראשי חדש (שלב ט׳): מוסדות פעילים, הזמנות פעילות, ספרים חסרים (מתוכם בדרך / צריך להזמין),
-- הזמנות להכנה / מוכנות חלקית / מוכנות שלא נמסרו, חובות.
-- חישוב הספרים זהה ל-summarize במסך המלאי: חסר = נדרש − נמסר − ארוז (לכל מוסד), ואז לכל ספר:
-- אפשר לארוז מהמלאי הפנוי → השאר בדרך מהספק / בטיוטה → השאר צריך להזמין.
-- =====================================================================

create function public.home_stats(p_year uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  res jsonb;
  money_ok boolean := public.has_permission('finance_view');
begin
  perform public.require_permission('dashboard_view');

  with
  dem as (  -- נדרש לכל מוסד וספר
    select o.institution_year_id iy, oi.book_id bk, sum(oi.qty)::integer q
    from public.order_items oi join public.orders o on o.id = oi.order_id
    where o.year_id = p_year and o.status <> 'cancelled' and oi.status = 'active'
    group by 1, 2),
  pk as (   -- ארוז בשקיות פתוחות
    select o.institution_year_id iy, oi.book_id bk, sum(bi.qty)::integer q
    from public.bag_items bi join public.bags b on b.id = bi.bag_id
    join public.order_items oi on oi.id = bi.order_item_id join public.orders o on o.id = oi.order_id
    where o.year_id = p_year and b.status not in ('cancelled', 'delivered')
    group by 1, 2),
  dl as (   -- נמסר
    select sm.institution_year_id iy, sm.book_id bk, (-sum(sm.qty))::integer q
    from public.stock_movements sm join public.institution_years iy on iy.id = sm.institution_year_id
    where sm.kind = 'delivered' and iy.year_id = p_year
    group by 1, 2),
  miss as (  -- חסר לכל ספר (סכום על המוסדות)
    select dem.bk, sum(greatest(dem.q - coalesce(pk.q, 0) - coalesce(dl.q, 0), 0))::integer q
    from dem left join pk on pk.iy = dem.iy and pk.bk = dem.bk left join dl on dl.iy = dem.iy and dl.bk = dem.bk
    group by dem.bk),
  stock as (
    select m.bk,
           coalesce((select sum(sm.qty) from public.stock_movements sm where sm.book_id = m.bk), 0)::integer
             - coalesce((select sum(bi.qty) from public.bag_items bi join public.bags b on b.id = bi.bag_id
                         join public.order_items oi on oi.id = bi.order_item_id
                         where oi.book_id = m.bk and b.status not in ('cancelled', 'delivered')), 0)::integer free,
           coalesce((select sum(case when po.status in ('sent', 'partial') and i.shortage_note is null
                                     then greatest(i.qty_ordered - i.qty_received, 0) else 0 end
                                + case when po.status = 'draft' then i.qty_ordered else 0 end)
                     from public.po_items i join public.purchase_orders po on po.id = i.po_id
                     where i.book_id = m.bk), 0)::integer coming
    from miss m where m.q > 0),
  per_book as (
    select m.q missing,
           least(m.q, greatest(s.free, 0)) in_stock,
           least(greatest(m.q - greatest(s.free, 0), 0), s.coming) coming,
           greatest(m.q - greatest(s.free, 0) - s.coming, 0) to_order
    from miss m join stock s on s.bk = m.bk)
  select jsonb_build_object(
    'institutions', (select count(*) from public.institution_years iy join public.institutions i on i.id = iy.institution_id
                     where iy.year_id = p_year and i.is_active),
    'orders_active', (select count(*) from public.orders where year_id = p_year and status not in ('cancelled', 'delivered')),
    'orders_total', (select count(*) from public.orders where year_id = p_year and status <> 'cancelled'),
    'orders_pending', (select count(*) from public.orders where year_id = p_year and status = 'pending'),
    'orders_to_prepare', (select count(*) from public.orders where year_id = p_year and status = 'new'),
    'orders_partial', (select count(*) from public.orders where year_id = p_year and status in ('preparing', 'partial')),
    'orders_ready', (select count(*) from public.orders where year_id = p_year and status = 'ready'),
    'books_missing', coalesce((select sum(missing) from per_book), 0),
    'books_in_stock', coalesce((select sum(in_stock) from per_book), 0),
    'books_coming', coalesce((select sum(coming) from per_book), 0),
    'books_to_order', coalesce((select sum(to_order) from per_book), 0),
    'debt', case when money_ok then jsonb_build_object(
        'amount', coalesce((select sum(balance) from public.orders where year_id = p_year and balance > 0 and status <> 'cancelled'), 0),
        'orders', (select count(*) from public.orders where year_id = p_year and balance > 0 and status <> 'cancelled')) end)
  into res;
  return res;
end;
$$;

revoke execute on function public.home_stats(uuid) from public, anon;
grant execute on function public.home_stats(uuid) to authenticated;
