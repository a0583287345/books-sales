'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Boxes, ChevronLeft, FileSpreadsheet, History, PackagePlus, Printer, ShoppingCart } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useYear } from '@/components/YearContext';
import { PageGuard, Protect } from '@/components/Protect';
import { Button, EmptyState, Field, inputClass, Modal, PageHeader, Spinner } from '@/components/ui';
import { toast } from '@/components/Toaster';
import { dbErrorMessage } from '@/lib/dbErrors';
import { exportToExcel } from '@/lib/excel';
import { ImportButton, ImportExcelModal } from '@/components/ImportExcelModal';
import { stockImporter } from '@/lib/importers';
import { formatDate, normalizeSearch, toNumber } from '@/lib/format';
import { fetchBooks, fetchSuppliers, type Book } from '@/lib/entities';
import { fetchDemand, fetchIyNames, fetchStockLevels, missingOf, type DemandRow, type IyName, type StockLevel } from '@/lib/purchasing';
import { FilterStatus, heCompare, matches, MultiSelect, SearchBox, useStoredState } from '@/components/filters';

// =====================================================================
// מלאי וחוסרים – כתוב בשביל משתמשים לא טכניים:
// לכל ספר "מצב" במשפט אחד (צריך להזמין / ממתין לספק / אפשר לארוז / הושלם), כרטיסי סיכום למעלה,
// ומעט עמודות. כל הפירוט (לפי מוסד, הזמנות רכש, תנועות) – בחלון של הספר. כל המספרים באקסל.
//   במחסן = מלאי בפועל (כולל מה שארוז בשקיות שעוד לא נמסרו) · פנוי = במחסן − ארוז
//   חסר = הזמינו − נמסר − ארוז · צריך להזמין = חסר − פנוי − בדרך מספקים (כולל טיוטות)
// =====================================================================

export default function InventoryPage() {
  return (
    <PageGuard permId="inventory_view">
      <InventoryScreen />
    </PageGuard>
  );
}

type OpenPo = { poId: string; number: number; supplierId: string; status: string; left: number; expected: string | null };

type Data = {
  demand: DemandRow[];
  stock: Map<string, StockLevel>;
  iys: Map<string, IyName>;
  books: Map<string, Book>;
  supplierName: Map<string, string>;
  /** הזמנות רכש פתוחות (טיוטה / נשלחה / חלקית) לכל ספר */
  openPos: Map<string, OpenPo[]>;
};

async function loadData(yearId: string): Promise<Data> {
  const [demand, stock, iys, books, suppliers, { data: pos }] = await Promise.all([
    fetchDemand(yearId),
    fetchStockLevels(),
    fetchIyNames(yearId),
    fetchBooks(),
    fetchSuppliers(),
    supabase
      .from('purchase_orders')
      .select('id, number, supplier_id, status, expected_date, po_items(book_id, qty_ordered, qty_received, shortage_note)')
      .in('status', ['draft', 'sent', 'partial']),
  ]);
  const openPos = new Map<string, OpenPo[]>();
  for (const p of pos ?? []) {
    for (const i of (p.po_items as unknown as { book_id: string; qty_ordered: number; qty_received: number; shortage_note: string | null }[]) ?? []) {
      const left = p.status === 'draft' ? i.qty_ordered : i.shortage_note ? 0 : Math.max(i.qty_ordered - i.qty_received, 0);
      if (left <= 0) continue;
      const list = openPos.get(i.book_id) ?? [];
      list.push({ poId: p.id, number: p.number, supplierId: p.supplier_id, status: p.status, left, expected: p.expected_date });
      openPos.set(i.book_id, list);
    }
  }
  return {
    demand,
    stock,
    iys,
    books: new Map(books.map((b) => [b.id, b])),
    supplierName: new Map(suppliers.map((s) => [s.id, s.name])),
    openPos,
  };
}

// ---------------------------------------------------------------------
// מצב לכל ספר
// ---------------------------------------------------------------------

type Status = 'order' | 'draft' | 'waiting' | 'pack' | 'done' | 'idle';

const STATUS: Record<Status, { label: string; card: string; explain: string; badge: string; card_bg: string }> = {
  order: {
    label: 'צריך להזמין מספק',
    card: 'צריך להזמין מספק',
    explain: 'חסרים ספרים ללקוחות, אין מספיק במחסן, ועוד לא הוזמנו מספק',
    badge: 'bg-red-100 text-red-800 ring-red-200',
    card_bg: 'bg-red-50 ring-red-200 text-red-900',
  },
  draft: {
    label: 'בטיוטה – לשלוח לספק',
    card: 'בטיוטה – לשלוח לספק',
    explain: 'הספר נמצא בהזמנת רכש שעוד לא נשלחה לספק',
    badge: 'bg-orange-100 text-orange-800 ring-orange-200',
    card_bg: 'bg-orange-50 ring-orange-200 text-orange-900',
  },
  waiting: {
    label: 'בדרך מהספק',
    card: 'ממתינים לספק',
    explain: 'מה שחסר כבר הוזמן מהספק ועוד לא הגיע',
    badge: 'bg-amber-100 text-amber-800 ring-amber-200',
    card_bg: 'bg-amber-50 ring-amber-200 text-amber-900',
  },
  pack: {
    label: 'יש במחסן – אפשר לארוז',
    card: 'אפשר לארוז עכשיו',
    explain: 'הספרים במחסן, רק צריך לארוז אותם בשקיות',
    badge: 'bg-blue-100 text-blue-800 ring-blue-200',
    card_bg: 'bg-blue-50 ring-blue-200 text-blue-900',
  },
  done: {
    label: 'הכול טופל',
    card: 'הכול טופל',
    explain: 'כל מה שהזמינו כבר ארוז בשקיות או נמסר',
    badge: 'bg-emerald-100 text-emerald-800 ring-emerald-200',
    card_bg: 'bg-emerald-50 ring-emerald-200 text-emerald-900',
  },
  idle: {
    label: 'במחסן, אין הזמנות',
    card: 'במחסן בלי הזמנות',
    explain: 'יש במחסן, אבל אף אחד לא הזמין את הספר השנה',
    badge: 'bg-slate-100 text-slate-700 ring-slate-200',
    card_bg: 'bg-slate-50 ring-slate-200 text-slate-800',
  },
};
const STATUS_ORDER: Status[] = ['order', 'draft', 'waiting', 'pack', 'done', 'idle'];

type BookSummary = {
  book: Book;
  supplierId: string | null;
  onHand: number; // במחסן
  packed: number; // ארוז בשקיות שלא נמסרו
  free: number; // פנוי לאריזה
  demand: number; // הזמינו לקוחות
  delivered: number; // נמסר
  missing: number; // חסר (לא ארוז ולא נמסר)
  onOrder: number; // נשלח לספק ועוד לא הגיע
  inDraft: number; // בטיוטה
  toOrder: number; // צריך להזמין
  surplus: number; // פנוי מעבר למה שחסר
  status: Status;
  /** כמה יחידות במצב (לכרטיס) */
  qty: number;
};

function summarize(data: Data): BookSummary[] {
  const byBook = new Map<string, { demand: number; delivered: number; missing: number; supplier: string | null }>();
  for (const d of data.demand) {
    const e = byBook.get(d.book_id) ?? { demand: 0, delivered: 0, missing: 0, supplier: null };
    e.demand += d.demand;
    e.delivered += d.delivered;
    e.missing += missingOf(d);
    e.supplier = e.supplier ?? d.supplier_id;
    byBook.set(d.book_id, e);
  }
  const ids = new Set([...byBook.keys(), ...[...data.stock.entries()].filter(([, s]) => s.on_hand !== 0).map(([id]) => id)]);
  return [...ids]
    .map((id): BookSummary | null => {
      const book = data.books.get(id);
      if (!book) return null;
      const s = data.stock.get(id);
      const dm = byBook.get(id) ?? { demand: 0, delivered: 0, missing: 0, supplier: null };
      const onHand = s?.on_hand ?? 0;
      const packed = s?.packed ?? 0;
      const free = onHand - packed;
      const onOrder = s?.on_order ?? 0;
      const inDraft = s?.in_draft ?? 0;
      const missing = dm.missing;
      const afterStock = Math.max(missing - Math.max(free, 0), 0);
      const toOrder = Math.max(afterStock - onOrder - inDraft, 0);
      const surplus = Math.max(free - missing, 0);
      let status: Status;
      let qty: number;
      if (toOrder > 0) [status, qty] = ['order', toOrder];
      else if (afterStock > onOrder) [status, qty] = ['draft', afterStock - onOrder];
      else if (afterStock > 0) [status, qty] = ['waiting', afterStock];
      else if (missing > 0) [status, qty] = ['pack', missing];
      else if (dm.demand > 0) [status, qty] = ['done', dm.demand];
      else [status, qty] = ['idle', onHand];
      const supplierId = dm.supplier ?? data.openPos.get(id)?.[0]?.supplierId ?? null;
      return { book, supplierId, onHand, packed, free, demand: dm.demand, delivered: dm.delivered, missing, onOrder, inDraft, toOrder, surplus, status, qty };
    })
    .filter((x): x is BookSummary => !!x)
    .sort((a, b) => heCompare(a.book.name, b.book.name));
}

/** משפט המצב של ספר, עם הכמות */
function statusText(r: BookSummary): string {
  switch (r.status) {
    case 'order':
      return `צריך להזמין ${r.toOrder}`;
    case 'draft':
      return `${r.qty} בטיוטה – לשלוח לספק`;
    case 'waiting':
      return `${r.qty} בדרך מהספק`;
    case 'pack':
      return `אפשר לארוז ${r.missing}`;
    case 'done':
      return 'הכול טופל';
    default:
      return 'במחסן, אין הזמנות';
  }
}

function StatusBadge({ r }: { r: BookSummary }) {
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${STATUS[r.status].badge}`}>
      {statusText(r)}
    </span>
  );
}

/** מתי הספר צפוי להגיע (הכי מוקדם מהזמנות שנשלחו) */
function expectedOf(data: Data, bookId: string): string | null {
  const dates = (data.openPos.get(bookId) ?? []).filter((p) => p.status !== 'draft' && p.expected).map((p) => p.expected!);
  return dates.length ? dates.sort()[0] : null;
}

// ---------------------------------------------------------------------
// המסך
// ---------------------------------------------------------------------

type Tab = 'books' | 'suppliers' | 'institution';

function InventoryScreen() {
  const { year } = useYear();
  const [data, setData] = useState<Data | null>(null);
  const [tab, setTab] = useState<Tab>('books');
  const yearId = year?.id ?? null;

  const reload = useCallback(async () => {
    if (yearId) setData(await loadData(yearId));
  }, [yearId]);
  useEffect(() => {
    if (!yearId) return;
    let cancelled = false;
    void loadData(yearId).then((d) => !cancelled && setData(d));
    return () => {
      cancelled = true;
    };
  }, [yearId]);

  const rows = useMemo(() => (data ? summarize(data) : []), [data]);

  if (!year) return <EmptyState>יש לפתוח שנת לימודים.</EmptyState>;
  if (!data) return <Spinner />;

  const tabs: [Tab, string][] = [
    ['books', 'מצב לפי ספר'],
    ['suppliers', 'מה להזמין מספקים'],
    ['institution', 'מצב לפי מוסד'],
  ];

  return (
    <div>
      <PageHeader title={`מלאי וחוסרים – ${year.name}`} />
      <div className="mb-4 flex gap-1 overflow-x-auto border-b border-slate-200 print:hidden">
        {tabs.map(([t, label]) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`whitespace-nowrap border-b-2 px-5 py-3 text-base ${tab === t ? 'border-blue-600 font-semibold text-blue-700' : 'border-transparent text-slate-600'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'books' && <BooksTab data={data} rows={rows} yearId={year.id} onChanged={reload} />}
      {tab === 'suppliers' && <SuppliersTab data={data} rows={rows} yearName={year.name} />}
      {tab === 'institution' && <InstitutionTab data={data} rows={rows} yearName={year.name} />}
    </div>
  );
}

// ---------------------------------------------------------------------
// לשונית 1: מצב לפי ספר
// ---------------------------------------------------------------------

const BOOK_FILTERS = { status: [] as string[], supplier: [] as string[] };

function BooksTab({ data, rows, yearId, onChanged }: { data: Data; rows: BookSummary[]; yearId: string; onChanged: () => void }) {
  const [search, setSearch] = useState('');
  const [f, setF] = useStoredState(`inventory:${yearId}`, BOOK_FILTERS);
  const [detail, setDetail] = useState<BookSummary | null>(null);
  const [adjusting, setAdjusting] = useState<Book | null>(null);
  const [history, setHistory] = useState<Book | null>(null);
  const [addingOpening, setAddingOpening] = useState(false);
  const [importingStock, setImportingStock] = useState(false);

  const totals = useMemo(() => {
    const t = { onHand: 0, packed: 0, titles: 0 };
    const by = new Map<Status, { books: number; qty: number }>();
    for (const r of rows) {
      t.onHand += Math.max(r.onHand, 0);
      t.packed += r.packed;
      if (r.onHand > 0) t.titles += 1;
      const e = by.get(r.status) ?? { books: 0, qty: 0 };
      e.books += 1;
      e.qty += r.qty;
      by.set(r.status, e);
    }
    return { ...t, by };
  }, [rows]);

  const supplierOptions = useMemo(
    () =>
      [...new Set(rows.map((r) => r.supplierId ?? ''))]
        .map((id) => ({ value: id, label: id ? data.supplierName.get(id) ?? 'ספק' : 'ללא ספק' }))
        .sort((a, b) => heCompare(a.label, b.label)),
    [rows, data.supplierName]
  );

  const q = normalizeSearch(search);
  const filtered = rows.filter(
    (r) =>
      matches(f.status, r.status) &&
      matches(f.supplier, r.supplierId ?? '') &&
      (!q || normalizeSearch(`${r.book.code} ${r.book.name}`).includes(q))
  );
  const filterActive = !!search || f.status.length > 0 || f.supplier.length > 0;
  const toggleStatus = (s: Status) => setF({ status: f.status.length === 1 && f.status[0] === s ? [] : [s] });

  const exportExcel = () =>
    exportToExcel('מצב מלאי', [
      {
        name: 'מלאי',
        rows: filtered.map((r) => ({
          קוד: r.book.code,
          ספר: r.book.name,
          מצב: statusText(r),
          ספק: r.supplierId ? data.supplierName.get(r.supplierId) : '',
          'במחסן עכשיו': r.onHand,
          'מתוכם ארוזים בשקיות': r.packed,
          'פנוי לאריזה': r.free,
          'הזמינו לקוחות': r.demand,
          'כבר נמסרו': r.delivered,
          'חסר עדיין': r.missing,
          'בדרך מהספק': r.onOrder,
          'בטיוטה (לא נשלח)': r.inDraft,
          'צריך להזמין': r.toOrder,
          'עודף במחסן': r.surplus,
          'צפי הגעה': formatDate(expectedOf(data, r.book.id)),
        })),
      },
    ]);

  return (
    <div className="space-y-4">
      {/* שורת סיכום */}
      <div className="rounded-xl bg-white p-4 text-base shadow-sm">
        <span className="font-semibold">במחסן עכשיו: {totals.onHand} ספרים</span>
        <span className="text-slate-600"> ({totals.titles} סוגי ספרים)</span>
        {totals.packed > 0 && <span className="text-slate-600"> · מתוכם {totals.packed} כבר ארוזים בשקיות ומחכים למסירה</span>}
      </div>

      {/* כרטיסי מצב – לחיצה מסננת */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {STATUS_ORDER.map((s) => {
          const e = totals.by.get(s);
          if (!e && (s === 'draft' || s === 'idle')) return null;
          const on = f.status.length === 1 && f.status[0] === s;
          return (
            <button
              key={s}
              type="button"
              onClick={() => toggleStatus(s)}
              className={`rounded-xl p-3 text-right ring-1 transition ${STATUS[s].card_bg} ${on ? 'ring-2 ring-offset-1' : 'opacity-90 hover:opacity-100'}`}
              title={STATUS[s].explain}
            >
              <div className="text-sm font-medium">{STATUS[s].card}</div>
              <div className="mt-1 text-2xl font-bold">{e?.books ?? 0}</div>
              <div className="text-xs opacity-80">
                {e ? (s === 'done' || s === 'idle' ? 'סוגי ספרים' : `סוגי ספרים · ${e.qty} עותקים`) : 'אין'}
              </div>
            </button>
          );
        })}
      </div>

      <details className="rounded-xl bg-white p-3 text-sm shadow-sm print:hidden">
        <summary className="cursor-pointer font-medium text-blue-700">מה כל מצב אומר?</summary>
        <ul className="mt-2 space-y-1.5">
          {STATUS_ORDER.map((s) => (
            <li key={s} className="flex flex-wrap items-center gap-2">
              <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${STATUS[s].badge}`}>{STATUS[s].label}</span>
              <span className="text-slate-600">{STATUS[s].explain}</span>
            </li>
          ))}
          <li className="pt-1 text-slate-500">
            &quot;במחסן&quot; כולל גם ספרים שכבר ארוזים בשקיות ועוד לא נמסרו. ספר שמגיע למחסן זמין לאריזה לכל מוסד – מי שאורז קודם מקבל.
          </li>
        </ul>
      </details>

      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <SearchBox value={search} onChange={setSearch} placeholder="חיפוש ספר (שם או קוד)..." />
        <MultiSelect
          label="מצב"
          options={STATUS_ORDER.map((s) => ({ value: s, label: STATUS[s].label }))}
          value={f.status}
          onChange={(status) => setF({ status })}
        />
        <MultiSelect label="ספק" options={supplierOptions} value={f.supplier} onChange={(supplier) => setF({ supplier })} />
        <div className="flex-1" />
        <Protect permId="inventory_adjust">
          <Button variant="secondary" onClick={() => setAddingOpening(true)}>
            <PackagePlus className="h-4 w-4" /> מלאי פתיחה
          </Button>
        </Protect>
        <ImportButton editPerm="inventory_adjust" onClick={() => setImportingStock(true)} />
        <Protect permId="export_excel">
          <Button variant="secondary" onClick={exportExcel} disabled={!filtered.length}>
            <FileSpreadsheet className="h-4 w-4" /> אקסל
          </Button>
        </Protect>
      </div>

      <FilterStatus
        active={filterActive}
        shown={filtered.length}
        total={rows.length}
        noun="ספרים"
        onClear={() => {
          setSearch('');
          setF({ status: [], supplier: [] });
        }}
      />

      {filtered.length === 0 ? (
        <EmptyState>{rows.length ? 'אין ספרים שמתאימים לסינון' : 'אין עדיין מלאי או הזמנות.'}</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-3 py-2.5 text-right">ספר</th>
                <th className="px-3 py-2.5 text-right">מה המצב</th>
                <th className="px-3 py-2.5 text-right">במחסן</th>
                <th className="px-3 py-2.5 text-right">הזמינו לקוחות</th>
                <th className="px-3 py-2.5 text-right">חסר עדיין</th>
                <th className="px-3 py-2.5 text-right">בדרך מהספק</th>
                <th className="px-3 py-2.5 print:hidden" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((r) => {
                const exp = expectedOf(data, r.book.id);
                return (
                  <tr key={r.book.id} className="cursor-pointer hover:bg-blue-50" onClick={() => setDetail(r)}>
                    <td className="px-3 py-3">
                      <div className="font-medium">{r.book.name}</div>
                      <div className="text-xs text-slate-400">
                        {r.book.code}
                        {r.supplierId && ` · ${data.supplierName.get(r.supplierId) ?? ''}`}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <StatusBadge r={r} />
                      {r.surplus > 0 && r.demand > 0 && <div className="mt-1 text-xs text-slate-500">ועוד {r.surplus} עודף במחסן</div>}
                    </td>
                    <td className="px-3 py-3">
                      <div className="text-base font-semibold">{r.onHand}</div>
                      {r.packed > 0 && <div className="text-xs text-slate-500">מתוכם {r.packed} ארוזים</div>}
                    </td>
                    <td className="px-3 py-3">
                      <div className="text-base">{r.demand}</div>
                      {r.delivered > 0 && <div className="text-xs text-slate-500">נמסרו {r.delivered}</div>}
                    </td>
                    <td className={`px-3 py-3 text-base ${r.missing ? 'font-semibold text-red-700' : 'text-slate-400'}`}>{r.missing || '—'}</td>
                    <td className="px-3 py-3">
                      {r.onOrder + r.inDraft > 0 ? (
                        <>
                          <div className="text-base">{r.onOrder}</div>
                          {r.inDraft > 0 && <div className="text-xs text-orange-700">ועוד {r.inDraft} בטיוטה</div>}
                          {exp && r.onOrder > 0 && <div className="text-xs text-slate-500">צפי {formatDate(exp)}</div>}
                        </>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-left print:hidden">
                      <span className="inline-flex items-center gap-0.5 text-sm text-blue-700">
                        פירוט <ChevronLeft className="h-4 w-4" />
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {detail && (
        <BookDetailModal
          r={detail}
          data={data}
          onClose={() => setDetail(null)}
          onAdjust={() => setAdjusting(detail.book)}
          onHistory={() => setHistory(detail.book)}
        />
      )}
      {importingStock && (
        <ImportExcelModal
          title="ייבוא מלאי פתיחה / תיקוני מלאי מאקסל"
          templateName="תבנית ייבוא מלאי"
          {...stockImporter([...data.books.values()])}
          onClose={() => setImportingStock(false)}
          onDone={onChanged}
        />
      )}
      {(adjusting || addingOpening) && (
        <AdjustModal
          book={adjusting}
          books={[...data.books.values()]}
          stock={data.stock}
          onClose={() => {
            setAdjusting(null);
            setAddingOpening(false);
          }}
          onDone={async () => {
            setAdjusting(null);
            setAddingOpening(false);
            setDetail(null);
            await onChanged();
          }}
        />
      )}
      {history && <MovementsModal book={history} iys={data.iys} onClose={() => setHistory(null)} />}
    </div>
  );
}

function Num({ label, value, hint, tone }: { label: string; value: number; hint?: string; tone?: string }) {
  return (
    <div className="rounded-xl bg-slate-50 p-3">
      <div className="text-sm text-slate-600">{label}</div>
      <div className={`text-2xl font-bold ${tone ?? ''}`}>{value}</div>
      {hint && <div className="text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

function BookDetailModal({
  r,
  data,
  onClose,
  onAdjust,
  onHistory,
}: {
  r: BookSummary;
  data: Data;
  onClose: () => void;
  onAdjust: () => void;
  onHistory: () => void;
}) {
  const byInst = data.demand
    .filter((d) => d.book_id === r.book.id && (d.demand > 0 || d.packed > 0))
    .map((d) => ({ ...d, name: data.iys.get(d.institution_year_id)?.name ?? '', missing: missingOf(d) }))
    .sort((a, b) => b.missing - a.missing || heCompare(a.name, b.name));
  const pos = data.openPos.get(r.book.id) ?? [];

  return (
    <Modal
      title={r.book.name}
      onClose={onClose}
      footer={
        <>
          <Protect permId="inventory_adjust">
            <Button variant="secondary" onClick={onAdjust}>
              <Boxes className="h-4 w-4" /> תיקון מלאי
            </Button>
          </Protect>
          <Button variant="secondary" onClick={onHistory}>
            <History className="h-4 w-4" /> תנועות מלאי
          </Button>
          <Button variant="secondary" onClick={onClose}>סגירה</Button>
        </>
      }
    >
      <div className={`rounded-xl p-4 ring-1 ${STATUS[r.status].card_bg}`}>
        <div className="text-lg font-bold">{statusText(r)}</div>
        <div className="text-sm">{STATUS[r.status].explain}</div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Num label="במחסן עכשיו" value={r.onHand} hint={r.packed ? `מתוכם ${r.packed} ארוזים בשקיות` : undefined} />
        <Num label="פנוי לאריזה" value={Math.max(r.free, 0)} hint="אפשר לארוז לכל מוסד" />
        <Num label="הזמינו לקוחות" value={r.demand} hint={r.delivered ? `כבר נמסרו ${r.delivered}` : undefined} />
        <Num label="חסר עדיין" value={r.missing} hint="לא ארוז ולא נמסר" tone={r.missing ? 'text-red-700' : 'text-emerald-700'} />
        <Num label="בדרך מהספק" value={r.onOrder} hint={r.inDraft ? `ועוד ${r.inDraft} בטיוטה שלא נשלחה` : undefined} />
        <Num label="צריך להזמין" value={r.toOrder} tone={r.toOrder ? 'text-red-700' : ''} />
        {r.surplus > 0 && <Num label="עודף במחסן" value={r.surplus} hint="פנוי מעבר למה שחסר" />}
      </div>

      <div className="rounded-xl bg-white p-3">
        <h3 className="mb-2 font-semibold">לפי מוסד</h3>
        {byInst.length === 0 ? (
          <p className="text-sm text-slate-500">אף מוסד לא הזמין את הספר השנה.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1 text-right">מוסד</th>
                <th className="py-1 text-right">הזמינו</th>
                <th className="py-1 text-right">נמסרו</th>
                <th className="py-1 text-right">ארוזים</th>
                <th className="py-1 text-right">חסר</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {byInst.map((d) => (
                <tr key={d.institution_year_id}>
                  <td className="py-1.5 font-medium">{d.name}</td>
                  <td className="py-1.5">{d.demand}</td>
                  <td className="py-1.5">{d.delivered}</td>
                  <td className="py-1.5">{d.packed}</td>
                  <td className={`py-1.5 ${d.missing ? 'font-semibold text-red-700' : 'text-emerald-700'}`}>{d.missing || '✓'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="rounded-xl bg-white p-3">
        <h3 className="mb-2 font-semibold">הזמנות רכש פתוחות</h3>
        {pos.length === 0 ? (
          <p className="text-sm text-slate-500">אין הזמנות רכש פתוחות לספר הזה.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1 text-right">הזמנה</th>
                <th className="py-1 text-right">ספק</th>
                <th className="py-1 text-right">עוד לא הגיע</th>
                <th className="py-1 text-right">צפי</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pos.map((p) => (
                <tr key={p.poId}>
                  <td className="py-1.5">
                    <Link href={`/purchase-orders/${p.poId}`} className="font-medium text-blue-700 hover:underline">
                      {p.number}
                    </Link>
                    {p.status === 'draft' && <span className="mr-1 text-xs text-orange-700">(טיוטה – לא נשלחה)</span>}
                  </td>
                  <td className="py-1.5">{data.supplierName.get(p.supplierId) ?? ''}</td>
                  <td className="py-1.5">{p.left}</td>
                  <td className="py-1.5">{formatDate(p.expected) || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------
// לשונית 2: מה להזמין מספקים
// ---------------------------------------------------------------------

function SuppliersTab({ data, rows, yearName }: { data: Data; rows: BookSummary[]; yearName: string }) {
  const [onlyToOrder, setOnlyToOrder] = useState(true);
  const groups = useMemo(() => {
    const list = rows.filter((r) => (onlyToOrder ? r.status === 'order' || r.status === 'draft' : r.missing > 0 && r.status !== 'pack'));
    const by = new Map<string, BookSummary[]>();
    for (const r of list) by.set(r.supplierId ?? '', [...(by.get(r.supplierId ?? '') ?? []), r]);
    return [...by.entries()]
      .map(([sid, books]) => ({
        sid,
        name: sid ? data.supplierName.get(sid) ?? 'ספק' : 'ללא ספק',
        books,
        toOrder: books.reduce((x, b) => x + b.toOrder, 0),
      }))
      .sort((a, b) => heCompare(a.name, b.name));
  }, [rows, data.supplierName, onlyToOrder]);

  const exportExcel = () =>
    exportToExcel(`מה להזמין מספקים – ${yearName}`, [
      {
        name: 'להזמנה',
        rows: groups.flatMap((g) =>
          g.books.map((b) => ({
            ספק: g.name,
            'קוד ספר': b.book.code,
            ספר: b.book.name,
            'חסר ללקוחות': b.missing,
            'יש במחסן (פנוי)': Math.max(b.free, 0),
            'בדרך מהספק': b.onOrder,
            'בטיוטה (לא נשלח)': b.inDraft,
            'צריך להזמין': b.toOrder,
            'צפי הגעה': formatDate(expectedOf(data, b.book.id)),
          }))
        ),
      },
    ]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <div className="flex rounded-lg bg-slate-100 p-1 text-sm">
          <button type="button" onClick={() => setOnlyToOrder(true)} className={`rounded-md px-3 py-1.5 ${onlyToOrder ? 'bg-white font-semibold shadow' : 'text-slate-600'}`}>
            רק מה שצריך להזמין
          </button>
          <button type="button" onClick={() => setOnlyToOrder(false)} className={`rounded-md px-3 py-1.5 ${!onlyToOrder ? 'bg-white font-semibold shadow' : 'text-slate-600'}`}>
            כל מה שחסר (כולל מה שבדרך)
          </button>
        </div>
        <div className="flex-1" />
        <Link href="/purchase-orders/plan">
          <Button>
            <ShoppingCart className="h-4 w-4" /> לתכנון הזמנות רכש
          </Button>
        </Link>
        <Protect permId="export_excel">
          <Button variant="secondary" onClick={exportExcel} disabled={!groups.length}>
            <FileSpreadsheet className="h-4 w-4" /> אקסל
          </Button>
        </Protect>
        <Button variant="secondary" onClick={() => window.print()}>
          <Printer className="h-4 w-4" /> הדפסה
        </Button>
      </div>
      <h2 className="hidden text-xl font-bold print:block">מה להזמין מספקים – {yearName}</h2>

      {groups.length === 0 ? (
        <EmptyState>{onlyToOrder ? 'אין כרגע מה להזמין – כל מה שחסר כבר במחסן או בדרך. 🎉' : 'אין חוסרים שמחכים לספק.'}</EmptyState>
      ) : (
        groups.map((g) => (
          <div key={g.sid || 'none'} className="rounded-xl bg-white p-4 shadow-sm print:break-inside-avoid print:shadow-none">
            <div className="mb-2 flex flex-wrap items-baseline gap-3">
              <h3 className="text-lg font-bold">{g.name}</h3>
              {g.toOrder > 0 && <span className="text-sm font-semibold text-red-700">צריך להזמין {g.toOrder} עותקים</span>}
            </div>
            <table className="w-full text-sm">
              <thead className="text-slate-500">
                <tr>
                  <th className="py-1.5 text-right">ספר</th>
                  <th className="py-1.5 text-right">חסר ללקוחות</th>
                  <th className="py-1.5 text-right">יש במחסן</th>
                  <th className="py-1.5 text-right">כבר הוזמן</th>
                  <th className="py-1.5 text-right">צריך להזמין</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {g.books.map((b) => {
                  const exp = expectedOf(data, b.book.id);
                  return (
                    <tr key={b.book.id}>
                      <td className="py-2 font-medium">{b.book.name}</td>
                      <td className="py-2">{b.missing}</td>
                      <td className="py-2">{Math.max(b.free, 0)}</td>
                      <td className="py-2">
                        {b.onOrder + b.inDraft || '—'}
                        {b.inDraft > 0 && <span className="text-xs text-orange-700"> ({b.inDraft} בטיוטה)</span>}
                        {exp && b.onOrder > 0 && <div className="text-xs text-slate-500">צפי {formatDate(exp)}</div>}
                      </td>
                      <td className={`py-2 text-base font-bold ${b.toOrder ? 'text-red-700' : 'text-slate-400'}`}>{b.toOrder || '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ))
      )}
      <p className="text-xs text-slate-500">
        &quot;צריך להזמין&quot; = חסר ללקוחות, פחות מה שיש במחסן, פחות מה שכבר הוזמן מהספק (כולל טיוטות). ההזמנה עצמה נעשית במסך &quot;תכנון הזמנות רכש&quot;.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------
// לשונית 3: מצב לפי מוסד
// ---------------------------------------------------------------------

function InstitutionTab({ data, rows, yearName }: { data: Data; rows: BookSummary[]; yearName: string }) {
  const iyList = useMemo(
    () => [...data.iys.values()].filter((iy) => data.demand.some((d) => d.institution_year_id === iy.id && d.demand > 0)).sort((a, b) => heCompare(a.name, b.name)),
    [data]
  );
  const [iyId, setIyId] = useState(iyList[0]?.id ?? '');
  const byBook = useMemo(() => new Map(rows.map((r) => [r.book.id, r])), [rows]);
  const list = data.demand
    .filter((d) => d.institution_year_id === iyId && d.demand > 0)
    .map((d) => ({ ...d, book: data.books.get(d.book_id), missing: missingOf(d), sum: byBook.get(d.book_id) }))
    .sort((a, b) => b.missing - a.missing || heCompare(a.book?.name ?? '', b.book?.name ?? ''));
  const iy = data.iys.get(iyId);
  const t = list.reduce((x, r) => ({ demand: x.demand + r.demand, delivered: x.delivered + r.delivered, packed: x.packed + r.packed, missing: x.missing + r.missing }), {
    demand: 0,
    delivered: 0,
    packed: 0,
    missing: 0,
  });

  /** מה יקרה עם מה שחסר למוסד הזה */
  const whatNext = (r: (typeof list)[number]): { text: string; cls: string } => {
    if (!r.missing) return { text: '✓ הכול טופל', cls: 'text-emerald-700' };
    const s = r.sum;
    if (s && s.free > 0) return { text: 'יש במחסן – אפשר לארוז', cls: 'text-blue-700' };
    if (s && s.onOrder > 0) {
      const exp = expectedOf(data, r.book_id);
      return { text: `בדרך מהספק${exp ? ` (צפי ${formatDate(exp)})` : ''}`, cls: 'text-amber-700' };
    }
    if (s && s.inDraft > 0) return { text: 'בטיוטת הזמנת רכש – עוד לא נשלחה לספק', cls: 'text-orange-700' };
    return { text: 'צריך להזמין מהספק', cls: 'font-semibold text-red-700' };
  };

  const exportExcel = () =>
    exportToExcel(`מצב מוסד – ${iy?.name ?? ''} – ${yearName}`, [
      {
        name: iy?.name ?? 'מוסד',
        rows: list.map((r) => ({
          'קוד ספר': r.book?.code,
          ספר: r.book?.name,
          הזמינו: r.demand,
          נמסרו: r.delivered,
          'ארוזים (מחכים למסירה)': r.packed,
          חסר: r.missing,
          'מה הלאה': whatNext(r).text,
          ספק: r.supplier_id ? data.supplierName.get(r.supplier_id) : '',
        })),
      },
    ]);

  if (iyList.length === 0) return <EmptyState>אין הזמנות במוסדות בשנה הזו.</EmptyState>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <select className={`${inputClass} w-auto text-base`} value={iyId} onChange={(e) => setIyId(e.target.value)}>
          {iyList.map((x) => (
            <option key={x.id} value={x.id}>{x.name}</option>
          ))}
        </select>
        <div className="flex-1" />
        <Protect permId="export_excel">
          <Button variant="secondary" onClick={exportExcel}>
            <FileSpreadsheet className="h-4 w-4" /> אקסל
          </Button>
        </Protect>
        <Button variant="secondary" onClick={() => window.print()}>
          <Printer className="h-4 w-4" /> הדפסה
        </Button>
      </div>
      <h2 className="hidden text-xl font-bold print:block">
        {iy?.name} – מצב ספרים – {yearName}
      </h2>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Num label="הזמינו" value={t.demand} hint="עותקים בכל ההזמנות" />
        <Num label="כבר נמסרו" value={t.delivered} tone="text-emerald-700" />
        <Num label="ארוזים, מחכים למסירה" value={t.packed} tone="text-blue-700" />
        <Num label="עוד חסרים" value={t.missing} tone={t.missing ? 'text-red-700' : 'text-emerald-700'} />
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              <th className="px-3 py-2.5 text-right">ספר</th>
              <th className="px-3 py-2.5 text-right">הזמינו</th>
              <th className="px-3 py-2.5 text-right">נמסרו</th>
              <th className="px-3 py-2.5 text-right">ארוזים</th>
              <th className="px-3 py-2.5 text-right">חסר</th>
              <th className="px-3 py-2.5 text-right">מה הלאה</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {list.map((r) => {
              const w = whatNext(r);
              return (
                <tr key={r.book_id}>
                  <td className="px-3 py-2.5 font-medium">{r.book?.name}</td>
                  <td className="px-3 py-2.5">{r.demand}</td>
                  <td className="px-3 py-2.5">{r.delivered}</td>
                  <td className="px-3 py-2.5">{r.packed}</td>
                  <td className={`px-3 py-2.5 text-base ${r.missing ? 'font-bold text-red-700' : 'text-slate-400'}`}>{r.missing || '—'}</td>
                  <td className={`px-3 py-2.5 ${w.cls}`}>{w.text}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-slate-500">
        &quot;יש במחסן&quot; – הספר נמצא במחסן ופנוי. הוא לא שמור למוסד מסוים: מי שאורז קודם מקבל.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------
// חלונות: תיקון מלאי ותנועות
// ---------------------------------------------------------------------

function AdjustModal({
  book,
  books,
  stock,
  onClose,
  onDone,
}: {
  book: Book | null;
  books: Book[];
  stock: Map<string, StockLevel>;
  onClose: () => void;
  onDone: () => void;
}) {
  const [bookId, setBookId] = useState(book?.id ?? '');
  const [kind, setKind] = useState<'opening' | 'adjust'>(book ? 'adjust' : 'opening');
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState(book ? '' : 'מלאי משנה קודמת');
  const [saving, setSaving] = useState(false);
  const s = stock.get(bookId);

  const run = async () => {
    const q = toNumber(qty);
    if (!bookId) return toast.error('יש לבחור ספר');
    if (!q) return toast.error('יש להזין כמות');
    setSaving(true);
    const { error } = await supabase.rpc('adjust_stock', { p_book: bookId, p_qty: q, p_kind: kind, p_reason: reason });
    setSaving(false);
    if (error) return toast.error(dbErrorMessage(error.message));
    toast.success('המלאי עודכן');
    onDone();
  };

  return (
    <Modal
      title={book ? `תיקון מלאי: ${book.name}` : 'מלאי פתיחה'}
      onClose={onClose}
      size="md"
      footer={
        <>
          <Button variant="success" onClick={run} loading={saving}>שמירה</Button>
          <Button variant="secondary" onClick={onClose}>ביטול</Button>
        </>
      }
    >
      <div className="grid gap-3 rounded-xl bg-white p-4 sm:grid-cols-2">
        {!book && (
          <Field label="ספר" className="sm:col-span-2">
            <select className={inputClass} value={bookId} onChange={(e) => setBookId(e.target.value)}>
              <option value="">בחירה...</option>
              {books
                .filter((b) => b.is_active)
                .sort((a, b) => a.name.localeCompare(b.name, 'he'))
                .map((b) => (
                  <option key={b.id} value={b.id}>{b.code} – {b.name}</option>
                ))}
            </select>
          </Field>
        )}
        <Field label="סוג">
          <select className={inputClass} value={kind} onChange={(e) => setKind(e.target.value as 'opening' | 'adjust')}>
            <option value="opening">מלאי פתיחה (משנים קודמות)</option>
            <option value="adjust">תיקון (ספירה, נזק, אבדן)</option>
          </select>
        </Field>
        <Field label="כמות" hint="חיובית להוספה, שלילית להורדה (למשל ‎-3)">
          <input className={inputClass} dir="ltr" value={qty} onChange={(e) => setQty(e.target.value)} />
        </Field>
        <Field label="סיבה" className="sm:col-span-2">
          <input className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {bookId && (
          <p className="text-sm text-slate-500 sm:col-span-2">
            כרגע במלאי: {s?.on_hand ?? 0} · ארוז בשקיות: {s?.packed ?? 0}
          </p>
        )}
      </div>
    </Modal>
  );
}

const KIND_LABELS: Record<string, string> = {
  opening: 'מלאי פתיחה',
  adjust: 'תיקון',
  receipt: 'קליטה מספק',
  supplier_return: 'החזרה לספק',
  delivered: 'נמסר ללקוח',
};

function MovementsModal({ book, iys, onClose }: { book: Book; iys: Map<string, IyName>; onClose: () => void }) {
  const [rows, setRows] = useState<{ id: number; qty: number; kind: string; reason: string | null; created_at: string; created_by_name: string | null; institution_year_id: string | null }[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    void supabase
      .from('stock_movements')
      .select('id, qty, kind, reason, created_at, created_by_name, institution_year_id')
      .eq('book_id', book.id)
      .order('id', { ascending: false })
      .limit(200)
      .then(({ data }) => !cancelled && setRows(data ?? []));
    return () => {
      cancelled = true;
    };
  }, [book.id]);

  return (
    <Modal title={`תנועות מלאי: ${book.name}`} onClose={onClose}>
      {!rows ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <p className="text-sm text-slate-400">אין תנועות.</p>
      ) : (
        <table className="w-full rounded-xl bg-white text-sm">
          <thead className="text-slate-500">
            <tr>
              <th className="px-3 py-2 text-right">תאריך</th>
              <th className="px-3 py-2 text-right">סוג</th>
              <th className="px-3 py-2 text-right">כמות</th>
              <th className="px-3 py-2 text-right">פרטים</th>
              <th className="px-3 py-2 text-right">ע״י</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="px-3 py-1.5">{new Date(r.created_at).toLocaleDateString('he-IL')}</td>
                <td className="px-3 py-1.5">{KIND_LABELS[r.kind] ?? r.kind}</td>
                <td className={`px-3 py-1.5 font-medium ${r.qty > 0 ? 'text-emerald-700' : 'text-red-600'}`} dir="ltr" style={{ textAlign: 'right' }}>
                  {r.qty > 0 ? `+${r.qty}` : r.qty}
                </td>
                <td className="px-3 py-1.5 text-slate-600">
                  {r.reason}
                  {r.institution_year_id && ` · ${iys.get(r.institution_year_id)?.name ?? ''}`}
                </td>
                <td className="px-3 py-1.5 text-slate-500">{r.created_by_name}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  );
}

