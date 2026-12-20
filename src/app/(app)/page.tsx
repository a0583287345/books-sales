'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { BookOpen, Boxes, HandHeart, PackageOpen, School, ShoppingBag, ShoppingCart, Wallet } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/components/AuthContext';
import { useYear } from '@/components/YearContext';
import { LockedPage } from '@/components/Protect';
import { Spinner } from '@/components/ui';
import { money } from '@/lib/format';

// =====================================================================
// מסך ראשי – תמונת מצב לשנה הנבחרת (סעיף 17 באפיון)
// =====================================================================

type Stats = {
  institutions: number;
  orders_active: number;
  orders_total: number;
  orders_pending: number;
  orders_to_prepare: number;
  orders_partial: number;
  orders_ready: number;
  books_missing: number;
  books_in_stock: number;
  books_coming: number;
  books_to_order: number;
  debt: { amount: number; orders: number } | null;
};

export default function Home() {
  const { access, stateOf } = useAuth();
  const state = stateOf('dashboard_view');
  if (state === 'locked') return <LockedPage permId="dashboard_view" />;
  if (state !== 'allowed') return <Welcome name={access?.fullName} />;
  return <Dashboard name={access?.fullName} />;
}

function Welcome({ name }: { name?: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
      <BookOpen className="h-12 w-12 text-blue-600" aria-hidden />
      <h1 className="text-2xl font-bold">שלום{name ? `, ${name}` : ''}</h1>
      <p className="text-slate-500">בחרו מסך מהתפריט.</p>
    </div>
  );
}

function Dashboard({ name }: { name?: string }) {
  const { year } = useYear();
  const [s, setS] = useState<Stats | null>(null);
  const yearId = year?.id ?? null;

  useEffect(() => {
    if (!yearId) return;
    let cancelled = false;
    void supabase.rpc('home_stats', { p_year: yearId }).then(({ data }) => !cancelled && setS((data as unknown as Stats) ?? null));
    return () => {
      cancelled = true;
    };
  }, [yearId]);

  if (!year) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
        <h1 className="text-2xl font-bold">שלום{name ? `, ${name}` : ''}</h1>
        <Link href="/years" className="text-blue-700 underline">לפתיחת שנת הלימודים הראשונה</Link>
      </div>
    );
  }
  if (!s) return <Spinner />;

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold">
        שלום{name ? `, ${name}` : ''} <span className="text-base font-normal text-slate-500">· {year.name}</span>
      </h1>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile href="/institutions" icon={<School />} label="מוסדות פעילים" value={s.institutions} />
        <Tile
          href="/orders"
          icon={<ShoppingCart />}
          label="הזמנות פעילות"
          value={s.orders_active}
          sub={s.orders_pending ? `${s.orders_pending} ממתינות לאישור` : `מתוך ${s.orders_total} הזמנות (כולל שנמסרו)`}
          alert={s.orders_pending > 0}
        />
        <Tile
          href="/inventory"
          icon={<Boxes />}
          label="ספרים חסרים"
          value={s.books_missing}
          lines={
            s.books_missing
              ? [
                  s.books_in_stock ? `${s.books_in_stock} במלאי – אפשר לארוז` : '',
                  s.books_coming ? `${s.books_coming} הוזמנו מספקים` : '',
                  s.books_to_order ? `${s.books_to_order} צריך להזמין` : 'הכול הוזמן',
                ].filter(Boolean)
              : ['אין חוסרים']
          }
          alert={s.books_to_order > 0}
        />
        {s.debt && (
          <Tile
            href="/finance"
            icon={<Wallet />}
            label="חובות"
            value={money(s.debt.amount)}
            sub={s.debt.orders ? `${s.debt.orders} הזמנות עם יתרה לתשלום` : 'אין חובות'}
            alert={s.debt.amount > 0}
          />
        )}
        <Tile href="/bags" icon={<ShoppingBag />} label="הזמנות להכנה" value={s.orders_to_prepare} sub="עוד לא נארז כלום" />
        <Tile href="/bags" icon={<PackageOpen />} label="הוכנו חלקית" value={s.orders_partial} sub="חסרים ספרים להשלמה" />
        <Tile href="/shipments" icon={<HandHeart />} label="מוכנות ולא נמסרו" value={s.orders_ready} sub="ממתינות לאיסוף" />
      </div>
    </div>
  );
}

function Tile({
  href,
  icon,
  label,
  value,
  sub,
  lines,
  alert,
}: {
  href: string;
  icon: React.ReactNode;
  label: string;
  value: number | string;
  sub?: string;
  lines?: string[];
  alert?: boolean;
}) {
  return (
    <Link href={href} className="flex gap-3 rounded-xl bg-white p-4 shadow-sm transition hover:shadow-md">
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg [&>svg]:h-5 [&>svg]:w-5 ${alert ? 'bg-red-50 text-red-600' : 'bg-blue-50 text-blue-600'}`}>{icon}</span>
      <span className="min-w-0">
        <span className="block text-sm text-slate-500">{label}</span>
        <span className={`block text-2xl font-bold ${alert ? 'text-red-600' : ''}`}>{value}</span>
        {sub && <span className="block truncate text-xs text-slate-400">{sub}</span>}
        {lines?.map((l) => (
          <span key={l} className="block truncate text-xs text-slate-500">
            {l}
          </span>
        ))}
      </span>
    </Link>
  );
}
