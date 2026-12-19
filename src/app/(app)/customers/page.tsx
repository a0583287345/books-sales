'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { FileSpreadsheet, Plus } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/components/AuthContext';
import { LockedText, PageGuard, Protect } from '@/components/Protect';
import PhoneLink from '@/components/PhoneLink';
import { CustomerOrders } from '@/components/customers/CustomerHistory';
import { EmailSection } from '@/components/email/EmailSection';
import { Button, EmptyState, Field, inputClass, Modal, PageHeader, Spinner } from '@/components/ui';
import { toast } from '@/components/Toaster';
import { dbErrorMessage } from '@/lib/dbErrors';
import { exportToExcel } from '@/lib/excel';
import { ImportButton, ImportExcelModal } from '@/components/ImportExcelModal';
import { customersImporter, type CustomersImportCtx, type EnrollIy } from '@/lib/importers';
import { normalizeSearch, nullIfEmpty, toNumber } from '@/lib/format';
import { FilterStatus, heCompare, matches, MultiSelect, SearchBox, useStoredState } from '@/components/filters';
import { useYear } from '@/components/YearContext';
import { validIsraeliId } from '@/lib/online';

export default function CustomersPage() {
  return (
    <PageGuard permId="customers_view">
      <CustomersScreen />
    </PageGuard>
  );
}

type Customer = {
  id: string;
  number: number;
  first_name: string;
  last_name: string;
  phone: string | null;
  phone2: string | null;
  email: string | null;
  notes: string | null;
  parent_name: string | null;
  email_opt_out: boolean;
  phone_digits: string | null;
  source: string | null;
};
const CUSTOMER_COLUMNS = 'id, number, first_name, last_name, phone, phone2, email, notes, parent_name, phone_digits, email_opt_out, source';

/** מקור הלקוח – ערוץ ההגעה (נקבע ביצירת הכרטיס) */
const CUSTOMER_SOURCE_LABELS: Record<string, string> = {
  office: 'במשרד',
  online: 'בקישור',
  phone: 'בקו הטלפוני',
  import: 'ייבוא מאקסל',
  enrollment: 'רשימת תלמידים',
};
const DEFAULT_FILTERS = { source: [] as string[], inst: [] as string[] };

type Enrollment = { iyId: string; inst: string; cls: string | null };
const SHOW_LIMIT = 300;

async function fetchCustomers(): Promise<Customer[]> {
  const { data, error } = await supabase.from('customers').select(CUSTOMER_COLUMNS).order('last_name').order('first_name');
  if (error) toast.error(dbErrorMessage(error.message));
  return data ?? [];
}

const digits = (s: string) => s.replace(/\D/g, '');

function CustomersScreen() {
  const { hasPermission } = useAuth();
  const { year } = useYear();
  const yearId = year?.id ?? null;
  const [customers, setCustomers] = useState<Customer[] | null>(null);
  // רישום התלמידים בשנה הנבחרת (מוסד / כיתה) + מוסדות השנה (לסינון ולייבוא)
  const [enrolled, setEnrolled] = useState<Map<string, Enrollment>>(new Map());
  const [iys, setIys] = useState<EnrollIy[]>([]);
  const [importCtx, setImportCtx] = useState<CustomersImportCtx | null>(null);
  const [search, setSearch] = useState('');
  const [f, setF] = useStoredState('customers', DEFAULT_FILTERS);
  const [editing, setEditing] = useState<Customer | 'new' | null>(null);
  const [importing, setImporting] = useState(false);

  const loadEnrollments = useCallback(async (y: string | null) => {
    if (!y) return { map: new Map<string, Enrollment>(), iys: [] as EnrollIy[] };
    const [{ data: en }, { data: iy }] = await Promise.all([
      supabase.from('student_enrollments').select('customer_id, institution_year_id, class_id').eq('year_id', y),
      supabase.from('institution_years').select('id, institutions(name, number), classes(id, name, sort_order)').eq('year_id', y),
    ]);
    const list: EnrollIy[] = (iy ?? [])
      .map((r) => {
        const i = r.institutions as unknown as { name: string; number: number } | null;
        return {
          id: r.id,
          name: i?.name ?? '',
          number: i?.number ?? 0,
          classes: ((r.classes as unknown as { id: string; name: string; sort_order: number }[]) ?? [])
            .sort((a, b) => a.sort_order - b.sort_order || heCompare(a.name, b.name))
            .map((c) => ({ id: c.id, name: c.name })),
        };
      })
      .sort((a, b) => heCompare(a.name, b.name));
    const byIy = new Map(list.map((x) => [x.id, x]));
    const map = new Map<string, Enrollment>();
    for (const e of en ?? []) {
      const x = byIy.get(e.institution_year_id);
      map.set(e.customer_id, { iyId: e.institution_year_id, inst: x?.name ?? '', cls: x?.classes.find((c) => c.id === e.class_id)?.name ?? null });
    }
    return { map, iys: list };
  }, []);

  const reload = useCallback(async () => {
    const [c, e] = await Promise.all([fetchCustomers(), loadEnrollments(yearId)]);
    setCustomers(c);
    setEnrolled(e.map);
    setIys(e.iys);
  }, [yearId, loadEnrollments]);
  useEffect(() => {
    let cancelled = false;
    void Promise.all([fetchCustomers(), loadEnrollments(yearId)]).then(([c, e]) => {
      if (cancelled) return;
      setCustomers(c);
      setEnrolled(e.map);
      setIys(e.iys);
    });
    return () => {
      cancelled = true;
    };
  }, [yearId, loadEnrollments]);

  const openImport = async () => {
    const canPrivate = hasPermission('customers_view_private');
    const byIdNumber = new Map<string, Customer>();
    if (canPrivate) {
      const { data } = await supabase.from('customer_private').select('customer_id, id_number').not('id_number', 'is', null);
      const byId = new Map((customers ?? []).map((c) => [c.id, c]));
      for (const p of data ?? []) {
        const c = byId.get(p.customer_id);
        const d = (p.id_number ?? '').replace(/\D/g, '');
        if (c && d) byIdNumber.set(d.padStart(9, '0'), c);
      }
    }
    setImportCtx({ yearId, iys, byIdNumber, canPrivate, canEnroll: hasPermission('students_manage') });
    setImporting(true);
  };

  const filtered = useMemo(() => {
    const q = normalizeSearch(search);
    const qDigits = digits(search);
    return (customers ?? []).filter(
      (c) =>
        matches(f.source, c.source ?? 'office') &&
        matches(f.inst, enrolled.get(c.id)?.iyId ?? 'none') &&
        (!q ||
          normalizeSearch(`${c.first_name} ${c.last_name} ${c.last_name} ${c.first_name} ${c.parent_name ?? ''}`).includes(q) ||
          String(c.number) === q ||
          (qDigits.length >= 3 && (c.phone_digits ?? '').includes(qDigits)))
    );
  }, [customers, search, f.source, f.inst, enrolled]);
  const filterActive = !!search || f.source.length > 0 || f.inst.length > 0;
  const clearAll = () => {
    setSearch('');
    setF({ source: [], inst: [] });
  };

  const exportExcel = () =>
    exportToExcel('לקוחות', [
      {
        name: 'לקוחות',
        rows: filtered.map((c) => ({
          'מספר לקוח': c.number,
          'שם משפחה': c.last_name,
          'שם פרטי': c.first_name,
          'שם ההורה': c.parent_name,
          טלפון: c.phone,
          'טלפון נוסף': c.phone2,
          אימייל: c.email,
          מקור: CUSTOMER_SOURCE_LABELS[c.source ?? 'office'],
          מוסד: enrolled.get(c.id)?.inst ?? '',
          כיתה: enrolled.get(c.id)?.cls ?? '',
          הערות: c.notes,
        })),
      },
    ]);

  if (!customers) return <Spinner />;

  return (
    <div>
      <PageHeader title="לקוחות">
        <Protect permId="export_excel">
          <Button variant="secondary" onClick={exportExcel} disabled={!filtered.length}>
            <FileSpreadsheet className="h-4 w-4" /> אקסל
          </Button>
        </Protect>
        <ImportButton editPerm="customers_create" onClick={() => void openImport()} />
        <Protect permId="customers_create">
          <Button onClick={() => setEditing('new')}>
            <Plus className="h-4 w-4" /> לקוח חדש
          </Button>
        </Protect>
      </PageHeader>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchBox value={search} onChange={setSearch} placeholder="חיפוש לפי שם התלמיד/ההורה, מספר לקוח או טלפון..." className="w-full sm:w-96" />
        <MultiSelect
          label="מקור"
          options={Object.entries(CUSTOMER_SOURCE_LABELS).map(([value, label]) => ({ value, label }))}
          value={f.source}
          onChange={(source) => setF({ source })}
        />
        <MultiSelect
          label={`רשום ב${year ? ` (${year.name})` : ''}`}
          options={[{ value: 'none', label: 'לא רשום למוסד' }, ...iys.map((x) => ({ value: x.id, label: x.name }))]}
          value={f.inst}
          onChange={(inst) => setF({ inst })}
        />
      </div>
      <FilterStatus active={filterActive} shown={filtered.length} total={customers.length} noun="לקוחות" onClear={clearAll}>
        {filtered.length > SHOW_LIMIT && <span className="text-xs">(מוצגים {SHOW_LIMIT} – צמצמו בחיפוש)</span>}
      </FilterStatus>

      {filtered.length === 0 ? (
        <EmptyState>{customers.length ? 'לא נמצא לקוח מתאים' : 'עדיין אין לקוחות'}</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-3 py-2 text-right">מס׳ לקוח</th>
                <th className="px-3 py-2 text-right">שם התלמיד</th>
                <th className="px-3 py-2 text-right">שם ההורה</th>
                <th className="px-3 py-2 text-right">טלפון</th>
                <th className="px-3 py-2 text-right">טלפון נוסף</th>
                <th className="px-3 py-2 text-right">רשום ב</th>
                <th className="px-3 py-2 text-right">מקור</th>
                <th className="px-3 py-2 text-right">הערות</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.slice(0, SHOW_LIMIT).map((c) => (
                <tr key={c.id} className="cursor-pointer hover:bg-blue-50" onClick={() => setEditing(c)}>
                  <td className="px-3 py-2.5 text-slate-500">{c.number}</td>
                  <td className="px-3 py-2.5 font-medium">
                    {c.last_name} {c.first_name}
                  </td>
                  <td className="px-3 py-2.5 text-slate-600">{c.parent_name}</td>
                  <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                    <Protect permId="customers_view_contact">{c.phone && <PhoneLink phone={c.phone} />}</Protect>
                  </td>
                  <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                    <Protect permId="customers_view_contact">{c.phone2 && <PhoneLink phone={c.phone2} />}</Protect>
                  </td>
                  <td className="px-3 py-2.5 text-slate-600">
                    {enrolled.get(c.id) ? `${enrolled.get(c.id)!.inst}${enrolled.get(c.id)!.cls ? ` / ${enrolled.get(c.id)!.cls}` : ''}` : ''}
                  </td>
                  <td className="px-3 py-2.5 text-slate-500">{CUSTOMER_SOURCE_LABELS[c.source ?? 'office']}</td>
                  <td className="max-w-xs truncate px-3 py-2.5 text-slate-500">{c.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {importing && importCtx && (
        <ImportExcelModal
          title={`ייבוא לקוחות (תלמידים) מאקסל${year ? ` – רישום למוסדות בשנת ${year.name}` : ''}`}
          templateName="תבנית ייבוא לקוחות"
          {...customersImporter(customers, importCtx)}
          onClose={() => setImporting(false)}
          onDone={reload}
        />
      )}
      {editing && (
        <CustomerModal
          key={editing === 'new' ? 'new' : editing.id}
          customer={editing === 'new' ? null : editing}
          all={customers}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await reload();
          }}
        />
      )}
    </div>
  );
}


function CustomerModal({
  customer,
  all,
  onClose,
  onSaved,
}: {
  customer: Customer | null;
  all: Customer[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { hasPermission } = useAuth();
  const canEdit = customer ? hasPermission('customers_edit') : hasPermission('customers_create');
  const canSeeContact = hasPermission('customers_view_contact');
  const canSeePrivate = hasPermission('customers_view_private');
  const [form, setForm] = useState({
    number: customer?.number?.toString() ?? '',
    first_name: customer?.first_name ?? '',
    last_name: customer?.last_name ?? '',
    phone: customer?.phone ?? '',
    phone2: customer?.phone2 ?? '',
    email: customer?.email ?? '',
    notes: customer?.notes ?? '',
    parent_name: customer?.parent_name ?? '',
  });
  const [optOut, setOptOut] = useState(customer?.email_opt_out ?? false);
  const { year } = useYear();
  const canEnroll = hasPermission('students_manage');
  const [idNumber, setIdNumber] = useState('');
  const [privLoaded, setPrivLoaded] = useState(!customer);
  // שיוך לשנה הנבחרת: מוסד וכיתה (רשימת התלמידים – מזהה את התלמיד בקו הטלפוני)
  const [iys, setIys] = useState<{ id: string; name: string; classes: { id: string; name: string }[] }[]>([]);
  const [enr, setEnr] = useState<{ iy: string; cls: string }>({ iy: '', cls: '' });
  const [enrOrig, setEnrOrig] = useState<{ iy: string; cls: string }>({ iy: '', cls: '' });
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    if (!customer || !canSeePrivate) return;
    let cancelled = false;
    void supabase
      .from('customer_private')
      .select('id_number')
      .eq('customer_id', customer.id)
      .maybeSingle()
      .then(({ data }) => {
        if (cancelled) return;
        setIdNumber(data?.id_number ?? '');
        setPrivLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [customer, canSeePrivate]);

  useEffect(() => {
    if (!year) return;
    let cancelled = false;
    void Promise.all([
      supabase.from('institution_years').select('id, institutions(name), classes(id, name, sort_order)').eq('year_id', year.id),
      customer
        ? supabase.from('student_enrollments').select('institution_year_id, class_id').eq('customer_id', customer.id).eq('year_id', year.id).maybeSingle()
        : Promise.resolve({ data: null }),
    ]).then(([a, b]) => {
      if (cancelled) return;
      setIys(
        (a.data ?? [])
          .map((r) => ({
            id: r.id,
            name: (r.institutions as unknown as { name: string } | null)?.name ?? '',
            classes: ((r.classes as unknown as { id: string; name: string; sort_order: number }[]) ?? [])
              .sort((x, y) => x.sort_order - y.sort_order || heCompare(x.name, y.name))
              .map((c) => ({ id: c.id, name: c.name })),
          }))
          .sort((x, y) => heCompare(x.name, y.name))
      );
      const e = b.data as { institution_year_id: string; class_id: string | null } | null;
      const v = { iy: e?.institution_year_id ?? '', cls: e?.class_id ?? '' };
      setEnr(v);
      setEnrOrig(v);
    });
    return () => {
      cancelled = true;
    };
  }, [year, customer]);

  // אזהרת כפילות: לקוח אחר עם אותו טלפון
  const duplicates = useMemo(() => {
    const ds = [digits(form.phone), digits(form.phone2)].filter((d) => d.length >= 7);
    if (!ds.length) return [];
    return all.filter((c) => c.id !== customer?.id && ds.some((d) => (c.phone_digits ?? '').split(' ').includes(d)));
  }, [form.phone, form.phone2, all, customer?.id]);

  const save = async () => {
    if (!form.first_name.trim() || !form.last_name.trim()) return toast.error('יש להזין שם פרטי ושם משפחה');
    if (canSeePrivate && idNumber.trim() && !validIsraeliId(idNumber)) return toast.error('מספר תעודת הזהות לא תקין');
    setSaving(true);
    const payload = {
      first_name: form.first_name.trim(),
      last_name: form.last_name.trim(),
      email: nullIfEmpty(form.email),
      notes: nullIfEmpty(form.notes),
      parent_name: nullIfEmpty(form.parent_name),
      email_opt_out: optOut,
      // בלי הרשאת צפייה בטלפונים – לא נוגעים בהם בעריכה
      ...(canSeeContact || !customer ? { phone: nullIfEmpty(form.phone), phone2: nullIfEmpty(form.phone2) } : {}),
      ...(toNumber(form.number) ? { number: toNumber(form.number)! } : {}),
    };
    const { data, error } = customer
      ? await supabase.from('customers').update(payload).eq('id', customer.id).select('id').single()
      : await supabase.from('customers').insert(payload).select('id').single();
    if (error) {
      setSaving(false);
      return toast.error(dbErrorMessage(error.message));
    }
    if (canSeePrivate && privLoaded) {
      const idn = idNumber.replace(/\D/g, '');
      const { error: pErr } = await supabase
        .from('customer_private')
        .upsert({ customer_id: data.id, id_number: idn ? idn.padStart(9, '0') : null });
      if (pErr) toast.error(`תעודת הזהות לא נשמרה: ${dbErrorMessage(pErr.message)}`);
    }
    if (canEnroll && year && (enr.iy !== enrOrig.iy || enr.cls !== enrOrig.cls)) {
      const { error: eErr } = enr.iy
        ? await supabase
            .from('student_enrollments')
            .upsert(
              { customer_id: data.id, year_id: year.id, institution_year_id: enr.iy, class_id: enr.cls || null },
              { onConflict: 'customer_id,year_id' }
            )
        : await supabase.from('student_enrollments').delete().eq('customer_id', data.id).eq('year_id', year.id);
      if (eErr) toast.error(`השיוך למוסד לא נשמר: ${dbErrorMessage(eErr.message)}`);
    }
    setSaving(false);
    toast.success('הלקוח נשמר');
    onSaved();
  };

  const remove = async () => {
    if (!customer) return;
    if (!window.confirm(`למחוק את הלקוח ${customer.first_name} ${customer.last_name}?`)) return;
    const { error } = await supabase.from('customers').delete().eq('id', customer.id);
    if (error) return toast.error(dbErrorMessage(error.message));
    toast.success('הלקוח נמחק');
    onSaved();
  };

  return (
    <Modal
      title={customer ? `לקוח ${customer.number}: ${customer.first_name} ${customer.last_name}` : 'לקוח חדש'}
      onClose={onClose}
      footer={
        canEdit ? (
          <>
            <Button variant="success" onClick={save} loading={saving}>שמירה</Button>
            <Button variant="secondary" onClick={onClose}>ביטול</Button>
            <div className="flex-1" />
            {customer && (
              <Protect permId="customers_delete">
                <Button variant="danger" onClick={remove}>מחיקה</Button>
              </Protect>
            )}
          </>
        ) : undefined
      }
    >
      <fieldset disabled={!canEdit} className="grid gap-3 rounded-xl bg-white p-4 sm:grid-cols-3">
        <Field label="מספר לקוח" hint={customer ? undefined : 'ריק = מספר אוטומטי'}>
          <input className={inputClass} inputMode="numeric" value={form.number} onChange={(e) => set('number', e.target.value)} />
        </Field>
        <Field label="שם פרטי (התלמיד)">
          <input className={inputClass} value={form.first_name} onChange={(e) => set('first_name', e.target.value)} />
        </Field>
        <Field label="שם משפחה">
          <input className={inputClass} value={form.last_name} onChange={(e) => set('last_name', e.target.value)} />
        </Field>
        {canSeeContact || !customer ? (
          <>
            <Field label="טלפון נייד">
              <input className={inputClass} dir="ltr" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
            </Field>
            <Field label="טלפון נוסף">
              <input className={inputClass} dir="ltr" value={form.phone2} onChange={(e) => set('phone2', e.target.value)} />
            </Field>
          </>
        ) : (
          <div className="flex items-end pb-2 sm:col-span-2">
            <LockedText text="אין הרשאה לצפייה בטלפונים" />
          </div>
        )}
        {canSeePrivate ? (
          <Field label="תעודת זהות" hint="מזהה את התלמיד בקו הטלפוני ובהזמנה בקישור">
            <input className={inputClass} dir="ltr" inputMode="numeric" value={idNumber} onChange={(e) => setIdNumber(e.target.value)} />
          </Field>
        ) : (
          <div className="flex items-end pb-2">
            <LockedText text="אין הרשאה לצפייה בתעודת זהות" />
          </div>
        )}
        <Field label="שם ההורה" hint="רשות">
          <input className={inputClass} value={form.parent_name} onChange={(e) => set('parent_name', e.target.value)} />
        </Field>
        <Field label="אימייל">
          <input className={inputClass} dir="ltr" value={form.email} onChange={(e) => set('email', e.target.value)} />
        </Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm text-slate-600">
          <input type="checkbox" checked={optOut} onChange={(e) => setOptOut(e.target.checked)} /> ביקש לא לקבל מיילים פרסומיים
        </label>
        {duplicates.length > 0 && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 sm:col-span-3">
            הטלפון הזה קיים גם אצל{' '}
            {duplicates.map((d) => `${d.first_name} ${d.last_name} (מס׳ ${d.number})`).join(', ')}. אם זה אח/אחות – תקין;
            אם זה אותו תלמיד – עדיף להשתמש בכרטיס הקיים.
          </p>
        )}
        <Field label="הערות" className="sm:col-span-3">
          <textarea className={inputClass} rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} />
        </Field>
      </fieldset>

      {year && (
        <fieldset disabled={!canEdit || !canEnroll} className="rounded-xl bg-white p-4">
          <h3 className="mb-1 font-semibold">רשום בשנה {year.name}</h3>
          <p className="mb-3 text-xs text-slate-500">
            תלמיד שרשום למוסד מזוהה בקו הטלפוני לפי תעודת הזהות, וההזמנה שלו נכנסת מיד (בלי אישור המשרד).
            {!canEnroll && ' (אין הרשאה לשנות – "רשימות תלמידים למוסדות")'}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="מוסד">
              <select className={inputClass} value={enr.iy} onChange={(e) => setEnr({ iy: e.target.value, cls: '' })}>
                <option value="">לא רשום</option>
                {iys.map((x) => (
                  <option key={x.id} value={x.id}>{x.name}</option>
                ))}
              </select>
            </Field>
            <Field label="כיתה" hint="רשות – בלי כיתה, בטלפון יתבקש לבחור">
              <select className={inputClass} value={enr.cls} disabled={!enr.iy} onChange={(e) => setEnr({ ...enr, cls: e.target.value })}>
                <option value="">ללא כיתה</option>
                {(iys.find((x) => x.id === enr.iy)?.classes ?? []).map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </Field>
          </div>
        </fieldset>
      )}

      {customer && <CustomerOrders customerId={customer.id} />}
      {customer && (
        <EmailSection
          target={{
            type: 'customer',
            id: customer.id,
            email: customer.email,
            name: `${customer.first_name} ${customer.last_name}`,
            values: { תלמיד: `${customer.first_name} ${customer.last_name}`, הורה: customer.parent_name ?? '' },
          }}
        />
      )}
    </Modal>
  );
}
