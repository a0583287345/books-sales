'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, PhoneCall, RotateCcw, Save, Settings2, Volume2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/components/AuthContext';
import { Protect } from '@/components/Protect';
import PhoneLink from '@/components/PhoneLink';
import { Button, EmptyState, Field, inputClass, Spinner } from '@/components/ui';
import { toast } from '@/components/Toaster';
import { dbErrorMessage } from '@/lib/dbErrors';
import { callServerApi } from '@/lib/apiClient';
import { normalizeSearch } from '@/lib/format';
import { FilterStatus, matches, MultiSelect, SearchBox, useStoredState } from '@/components/filters';
import { NameRecordingPlayer } from '@/components/ivr/NameRecordingPlayer';
import {
  IVR_MAIN_STAGES,
  IVR_RATES,
  IVR_SIDE_STAGES,
  IVR_TEXT_DEFAULTS,
  IVR_TEXTS,
  IVR_VAR_HELP,
  IVR_VOICES,
  voiceKey,
  type IvrMode,
  type IvrStage,
  type IvrTextKey,
} from '@/lib/ivr/texts';

// =====================================================================
// קו טלפוני (ימות המשיח) – לשונית בהגדרות: יומן שיחות + הגדרות, מצבים ונוסחי ההקראה.
// השרת (/api/ivr/yemot) קורא את ההגדרות בכל שיחה – שינוי נכנס לתוקף מהשיחה הבאה.
// =====================================================================

type Tab = 'calls' | 'settings';

/** לשונית "קו טלפוני" בהגדרות: יומן שיחות + הגדרות ונוסחים */
export function PhoneLineTab() {
  const { hasPermission } = useAuth();
  const canSettings = hasPermission('ivr_settings');
  const canView = hasPermission('ivr_view');
  const [tab, setTab] = useState<Tab>(canView ? 'calls' : 'settings');
  const tabs: [Tab, string, boolean][] = [
    ['calls', 'יומן שיחות', canView],
    ['settings', 'הגדרות ונוסחים', canSettings],
  ];
  return (
    <div>
      <div className="mb-4 flex gap-1">
        {tabs
          .filter(([, , ok]) => ok)
          .map(([t, label]) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`whitespace-nowrap rounded-full px-4 py-2 text-sm ${tab === t ? 'bg-blue-600 text-white' : 'bg-white text-slate-700 ring-1 ring-slate-200'}`}
            >
              {label}
            </button>
          ))}
      </div>
      {tab === 'calls' && canView && <CallsTab />}
      {tab === 'settings' && canSettings && <SettingsTab />}
    </div>
  );
}

// ---------------------------------------------------------------------
// יומן שיחות
// ---------------------------------------------------------------------

const RESULT_LABELS: Record<string, string> = {
  ordered: 'הזמנה נקלטה',
  pending: 'נקלטה – ממתינה לאישור',
  hangup_saved: 'נותק באמצע – נשמר כממתינה',
  existing: 'כבר יש הזמנה',
  change_requested: 'ביקש שינוי בהזמנה (לאישור)',
  cancel_requested: 'ביקש לבטל את ההזמנה (לאישור)',
  not_found: 'לא ברשימת התלמידים',
  wrong_details: 'אמר שהפרטים לא נכונים',
  invalid: 'יותר מדי טעויות הקשה',
  closed: 'המכירה / הקו סגורים',
  abandoned: 'ניתק בלי הזמנה',
  error: 'תקלה',
  transfer: 'הועבר למשרד',
};
const resultLabel = (r: string | null) => {
  if (!r) return 'בשיחה / לא הסתיים';
  if (r.endsWith('_transfer')) return `${RESULT_LABELS[r.replace('_transfer', '')] ?? ''} – הועבר למשרד`;
  return RESULT_LABELS[r] ?? r;
};
const resultKey = (r: string | null) => (r?.endsWith('_transfer') ? 'transfer' : r ?? 'open');
const RESULT_TONE: Record<string, string> = {
  ordered: 'bg-emerald-100 text-emerald-800',
  pending: 'bg-blue-100 text-blue-800',
  hangup_saved: 'bg-amber-100 text-amber-800',
  change_requested: 'bg-blue-100 text-blue-800',
  cancel_requested: 'bg-amber-100 text-amber-800',
  error: 'bg-red-100 text-red-800',
  invalid: 'bg-red-50 text-red-700',
  transfer: 'bg-violet-100 text-violet-800',
};

const STEP_LABELS: Record<string, string> = {
  start: 'פתיחה',
  id: 'הקשת תעודת זהות',
  confirm_student: 'אישור פרטי התלמיד',
  selfreg: 'הצעה להירשם',
  resume: 'הזמנה שלא הושלמה',
  inst: 'בחירת מוסד',
  inst_number: 'בחירת מוסד',
  class: 'בחירת כיתה',
  optional: 'בחירת ספרים',
  delivery: 'אופן מסירה',
  name: 'הקלטת שם',
  summary: 'סיכום ואישור',
  empty: 'לא נבחרו ספרים',
  existing_menu: 'תפריט הזמנה קיימת',
  edit_item: 'עריכת הזמנה',
  edit_summary: 'סיכום בקשת השינוי',
  cancel_confirm: 'אישור ביטול ההזמנה',
  done: 'הסתיים',
};

type CallRow = {
  id: number;
  phone: string | null;
  id_number: string | null;
  step: string;
  result: string | null;
  started_at: string;
  ended_at: string | null;
  name_recording: string | null;
  name_text: string | null;
  customers: { number: number; first_name: string; last_name: string } | null;
  orders: { id: string; number: number; status: string } | null;
};

function CallsTab() {
  const { hasPermission } = useAuth();
  const [rows, setRows] = useState<CallRow[] | null>(null);
  const [search, setSearch] = useState('');
  const [f, setF] = useStoredState('phone-line:calls', { result: [] as string[] });

  useEffect(() => {
    let cancelled = false;
    void supabase
      .from('ivr_calls')
      .select('id, phone, id_number, step, result, started_at, ended_at, name_recording, name_text, customers(number, first_name, last_name), orders(id, number, status)')
      .order('started_at', { ascending: false })
      .limit(500)
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) toast.error(dbErrorMessage(error.message));
        setRows((data ?? []) as unknown as CallRow[]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const resultOptions = useMemo(
    () =>
      [...new Set((rows ?? []).map((r) => resultKey(r.result)))].map((k) => ({
        value: k,
        label: k === 'open' ? 'בשיחה / לא הסתיים' : RESULT_LABELS[k] ?? k,
      })),
    [rows]
  );

  if (!rows) return <Spinner />;
  const q = normalizeSearch(search);
  const digits = search.replace(/\D/g, '');
  const filtered = rows.filter(
    (r) =>
      matches(f.result, resultKey(r.result)) &&
      (!q ||
        (digits.length >= 3 && ((r.phone ?? '').includes(digits) || (r.id_number ?? '').includes(digits))) ||
        normalizeSearch(`${r.customers?.first_name ?? ''} ${r.customers?.last_name ?? ''}`).includes(q) ||
        String(r.orders?.number ?? '') === search.trim())
  );
  const seePrivate = hasPermission('customers_view_private');

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox value={search} onChange={setSearch} placeholder="טלפון, ת״ז, שם או מס׳ הזמנה..." />
        <MultiSelect label="תוצאה" options={resultOptions} value={f.result} onChange={(result) => setF({ result })} />
      </div>
      <FilterStatus
        active={!!search || f.result.length > 0}
        shown={filtered.length}
        total={rows.length}
        noun="שיחות"
        onClear={() => {
          setSearch('');
          setF({ result: [] });
        }}
      />
      {filtered.length === 0 ? (
        <EmptyState>{rows.length ? 'אין שיחות שמתאימות לסינון' : 'עדיין לא היו שיחות לקו.'}</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-3 py-2.5 text-right">מתי</th>
                <th className="px-3 py-2.5 text-right">טלפון</th>
                <th className="px-3 py-2.5 text-right">תלמיד</th>
                <th className="px-3 py-2.5 text-right">איך הסתיים</th>
                <th className="px-3 py-2.5 text-right">שלב אחרון</th>
                <th className="px-3 py-2.5 text-right">הזמנה</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((r) => {
                const secs = r.ended_at ? Math.round((new Date(r.ended_at).getTime() - new Date(r.started_at).getTime()) / 1000) : null;
                const key = resultKey(r.result);
                return (
                  <tr key={r.id}>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      {new Date(r.started_at).toLocaleString('he-IL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                      {secs !== null && <div className="text-xs text-slate-400">{secs >= 60 ? `${Math.floor(secs / 60)} דק׳ ${secs % 60} שנ׳` : `${secs} שנ׳`}</div>}
                    </td>
                    <td className="px-3 py-2.5">
                      <Protect permId="customers_view_contact">{r.phone && <PhoneLink phone={r.phone} />}</Protect>
                    </td>
                    <td className="px-3 py-2.5">
                      {r.customers ? (
                        <span className="font-medium">
                          {r.customers.last_name} {r.customers.first_name}
                        </span>
                      ) : (
                        <span className="text-slate-400">{r.id_number ? 'לא מזוהה' : '—'}</span>
                      )}
                      {r.id_number && <div className="text-xs text-slate-400">ת״ז {seePrivate ? r.id_number : `•••••${r.id_number.slice(-4)}`}</div>}
                      {r.name_text && <div className="text-xs text-slate-500">אמר: {r.name_text}</div>}
                      {r.name_recording && (
                        <div className="mt-1">
                          <NameRecordingPlayer call={r.id} compact />
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${RESULT_TONE[key] ?? 'bg-slate-100 text-slate-700'}`}>{resultLabel(r.result)}</span>
                    </td>
                    <td className="px-3 py-2.5 text-slate-600">{STEP_LABELS[r.step] ?? r.step}</td>
                    <td className="px-3 py-2.5">
                      {r.orders ? (
                        <Link href={`/orders/${r.orders.id}`} className="font-medium text-blue-700 hover:underline">
                          {r.orders.number}
                        </Link>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------
// הגדרות ונוסחים
// ---------------------------------------------------------------------

type SettingsRow = IvrMode & {
  enabled: boolean;
  office_phone: string | null;
  transfer_phone: string | null;
  transfer_synced_phone: string | null;
  transfer_synced_at: string | null;
  texts: Partial<Record<IvrTextKey, string>>;
  tts_voice: string | null;
  tts_rate: number;
  tts_synced: string | null;
};

const TEXT_DEF = new Map(IVR_TEXTS.map((t) => [t.key, t]));

function Choice<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: [T, string][] }) {
  return (
    <div className="flex flex-col gap-1.5">
      {options.map(([v, label]) => (
        <label key={v} className={`flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 ring-1 ${value === v ? 'bg-blue-50 ring-blue-300' : 'ring-slate-200 hover:bg-slate-50'}`}>
          <input type="radio" checked={value === v} onChange={() => onChange(v)} />
          <span>{label}</span>
        </label>
      ))}
    </div>
  );
}

function SettingsTab() {
  const [st, setSt] = useState<SettingsRow | null>(null);
  const [saved, setSaved] = useState<SettingsRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [yemotFiles, setYemotFiles] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('ivr_settings').select('*').eq('id', 1).single();
    if (error) return toast.error(dbErrorMessage(error.message));
    const row = { ...(data as unknown as SettingsRow), texts: ((data?.texts ?? {}) as SettingsRow['texts']) };
    setSt(row);
    setSaved(row);
  }, []);
  useEffect(() => {
    let cancelled = false;
    void supabase
      .from('ivr_settings')
      .select('*')
      .eq('id', 1)
      .single()
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) return toast.error(dbErrorMessage(error.message));
        const row = { ...(data as unknown as SettingsRow), texts: ((data?.texts ?? {}) as SettingsRow['texts']) };
        setSt(row);
        setSaved(row);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!st || !saved) return <Spinner />;
  const set = (patch: Partial<SettingsRow>) => setSt({ ...st, ...patch });
  const setText = (k: IvrTextKey, v: string) => set({ texts: { ...st.texts, [k]: v } });
  const resetText = (k: IvrTextKey) => {
    const next = { ...st.texts };
    delete next[k];
    set({ texts: next });
  };
  const dirty = JSON.stringify(st) !== JSON.stringify(saved);
  const digits = (p: string | null) => (p ?? '').replace(/\D/g, '');
  const transferReady = !!digits(saved.transfer_phone) && digits(saved.transfer_phone) === digits(saved.transfer_synced_phone);

  const voiceSynced = (saved.tts_synced ?? voiceKey(null, 0)) === voiceKey(saved.tts_voice, saved.tts_rate);

  const syncVoice = async () => {
    try {
      const r = await callServerApi<{ synced: boolean; reason?: string }>('/api/ivr/settings', { action: 'sync_voice' });
      if (r.synced) toast.success('הקול והמהירות עודכנו בימות המשיח – כדאי להתקשר לקו ולשמוע');
      else toast.info('הקול נשמר כאן, אבל לא עודכן בימות המשיח – לא הוגדר מפתח API');
    } catch (e) {
      toast.error(`עדכון הקול בימות המשיח נכשל: ${(e as Error).message}`);
    }
  };

  const save = async () => {
    if (st.tts_voice && !/^[A-Za-z0-9_-]{1,40}$/.test(st.tts_voice)) return toast.error('שם הקול – אותיות באנגלית, ספרות וקו תחתון בלבד');
    for (const p of [st.office_phone, st.transfer_phone]) {
      if (p && !/^0\d{8,9}$/.test(digits(p))) return toast.error(`מספר הטלפון "${p}" לא תקין`);
    }
    // נשמרים רק נוסחים ששונו מברירת המחדל
    const texts: Record<string, string> = {};
    for (const [k, v] of Object.entries(st.texts)) {
      const val = (v ?? '').trim();
      if (val && val !== IVR_TEXT_DEFAULTS[k as IvrTextKey]) texts[k] = val;
    }
    setSaving(true);
    const { error } = await supabase
      .from('ivr_settings')
      .update({
        enabled: st.enabled,
        office_phone: digits(st.office_phone) || null,
        transfer_phone: digits(st.transfer_phone) || null,
        unknown_mode: st.unknown_mode,
        existing_mode: st.existing_mode,
        help_mode: st.help_mode,
        confirm_details: st.confirm_details,
        ask_delivery: st.ask_delivery,
        name_by_voice: st.name_by_voice,
        max_tries: st.max_tries,
        texts,
        tts_voice: st.tts_voice || null,
        tts_rate: st.tts_rate,
      })
      .eq('id', 1);
    if (error) {
      setSaving(false);
      return toast.error(dbErrorMessage(error.message));
    }
    // מספר ההעברה השתנה – מעדכנים את השלוחה בימות המשיח
    if (digits(st.transfer_phone) !== digits(saved.transfer_synced_phone)) {
      try {
        const r = await callServerApi<{ synced: boolean; reason?: string }>('/api/ivr/settings', { action: 'sync_transfer' });
        if (r.synced) toast.success('ההגדרות נשמרו, ומספר ההעברה עודכן בימות המשיח');
        else toast.info('ההגדרות נשמרו. מספר ההעברה עוד לא עודכן בימות המשיח – ראו ההסבר ליד המספר');
      } catch (e) {
        toast.error(`ההגדרות נשמרו, אבל עדכון ימות המשיח נכשל: ${(e as Error).message}`);
      }
    } else {
      toast.success('ההגדרות נשמרו – ייכנסו לתוקף מהשיחה הבאה');
    }
    if (voiceKey(st.tts_voice || null, st.tts_rate) !== (saved.tts_synced ?? voiceKey(null, 0))) await syncVoice();
    setSaving(false);
    await load();
  };

  const markManual = async () => {
    try {
      await callServerApi('/api/ivr/settings', { action: 'mark_manual' });
      toast.success('סומן שהמספר עודכן בימות המשיח – ההעברה פעילה');
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const viewYemot = async () => {
    try {
      const r = await callServerApi<{ files: { path: string; text: string }[]; names: string[] }>('/api/ivr/settings', { action: 'view' });
      setYemotFiles([...r.files.map((f) => `### ${f.path}\n${f.text.trim()}`), `### קבצים ושלוחות בתיקייה הראשית\n${r.names.join('\n')}`].join('\n\n'));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const transferOff = (mode: string) => mode === 'transfer' && !transferReady;

  const checkYemot = async () => {
    try {
      const r = await callServerApi<{ ok: boolean; reason?: string; message?: string; units?: unknown; username?: unknown }>('/api/ivr/settings', { action: 'check' });
      if (r.ok) toast.success(`החיבור לימות המשיח תקין${r.username ? ` – מערכת ${String(r.username)}` : ''}${r.units !== null && r.units !== undefined ? ` · יחידות: ${String(r.units)}` : ''}`);
      else if (r.reason === 'no_token') toast.error('לא הוגדר מפתח API של ימות המשיח (YEMOT_API_TOKEN ב-Vercel)');
      else if (r.reason === 'rejected') toast.error(`ימות המשיח דחו את המפתח: ${r.message ?? ''}`);
      else toast.error('אין חיבור לימות המשיח – נסו שוב');
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div className="space-y-5 pb-24">
      {/* כללי */}
      <section className="space-y-4 rounded-xl bg-white p-5 shadow-sm">
        <h2 className="flex items-center gap-2 text-lg font-bold">
          <Settings2 className="h-5 w-5" /> כללי
        </h2>
        <label className="flex items-center gap-3 text-base">
          <input type="checkbox" className="h-5 w-5" checked={st.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          הקו פעיל {!st.enabled && <span className="text-sm text-red-700">(כבוי – המתקשרים ישמעו את הודעת &quot;הקו סגור&quot;)</span>}
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="טלפון המשרד (מוקרא בהודעות)" hint="ריק = &quot;לבירורים אפשר לפנות למשרד&quot; בלי מספר">
            <input className={inputClass} dir="ltr" inputMode="tel" value={st.office_phone ?? ''} onChange={(e) => set({ office_phone: e.target.value })} />
          </Field>
          <Field label="טלפון להעברת שיחה לנציג" hint="לאן מעבירים מתקשר כשבוחרים למטה &quot;העברה למשרד&quot;">
            <input className={inputClass} dir="ltr" inputMode="tel" value={st.transfer_phone ?? ''} onChange={(e) => set({ transfer_phone: e.target.value })} />
          </Field>
        </div>
        {digits(saved.transfer_phone) && (
          <div className={`rounded-lg px-3 py-2 text-sm ${transferReady ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'}`}>
            {transferReady ? (
              <>✓ העברת שיחות פעילה – למספר {saved.transfer_phone}</>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span>
                  המספר {saved.transfer_phone} עוד לא עודכן בשלוחת ההעברה בימות המשיח, ולכן בינתיים לא מעבירים שיחות (במקום זה מוקראת הפנייה
                  למשרד).
                </span>
                <Button variant="secondary" onClick={markManual}>
                  עדכנתי בימות המשיח בעצמי
                </Button>
              </div>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-end gap-4">
        <Field label="כמה פעמים לנסות שוב אחרי הקשה שגויה" className="w-64">
          <select className={inputClass} value={st.max_tries} onChange={(e) => set({ max_tries: Number(e.target.value) })}>
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
        </Field>
        <Button variant="secondary" onClick={checkYemot}>
          <PhoneCall className="h-4 w-4" /> בדיקת חיבור לימות המשיח
        </Button>
        <Button variant="ghost" onClick={viewYemot}>הצגת ההגדרות בימות המשיח</Button>
        </div>
        {yemotFiles !== null && (
          <pre dir="ltr" className="max-h-96 overflow-auto rounded-lg bg-slate-50 p-3 text-left text-xs whitespace-pre-wrap">{yemotFiles}</pre>
        )}
      </section>

      {/* קול ומהירות */}
      <section className="space-y-4 rounded-xl bg-white p-5 shadow-sm">
        <h2 className="flex items-center gap-2 text-lg font-bold">
          <Volume2 className="h-5 w-5" /> קול ומהירות ההקראה
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="הקול שמקריא">
            <select
              className={inputClass}
              value={IVR_VOICES.some(([v]) => v === (st.tts_voice ?? '')) ? st.tts_voice ?? '' : 'other'}
              onChange={(e) => set({ tts_voice: e.target.value === 'other' ? 'Voice' : e.target.value || null })}
            >
              {IVR_VOICES.map(([v, label]) => (
                <option key={v} value={v}>{label}</option>
              ))}
              <option value="other">קול אחר – לפי שם</option>
            </select>
          </Field>
          <Field label="מהירות">
            <select className={inputClass} value={st.tts_rate} onChange={(e) => set({ tts_rate: Number(e.target.value) })}>
              {IVR_RATES.map(([v, label]) => (
                <option key={v} value={v}>{label}</option>
              ))}
            </select>
          </Field>
          {!IVR_VOICES.some(([v]) => v === (st.tts_voice ?? '')) && (
            <Field label="שם הקול" hint="כמו שהוא כתוב בימות המשיח, באנגלית">
              <input className={inputClass} dir="ltr" value={st.tts_voice ?? ''} onChange={(e) => set({ tts_voice: e.target.value.trim() || 'Voice' })} />
            </Field>
          )}
        </div>
        <p className="text-sm text-slate-500">אחרי השמירה מתקשרים לקו כדי לשמוע איך זה נשמע.</p>
        {!voiceSynced && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <span className="flex-1">הבחירה נשמרה כאן, אבל עוד לא עודכנה בימות המשיח.</span>
            <Button
              variant="secondary"
              onClick={async () => {
                await syncVoice();
                await load();
              }}
            >
              לנסות שוב
            </Button>
          </div>
        )}
      </section>

      {/* מה קורה בכל מצב */}
      <section className="space-y-5 rounded-xl bg-white p-5 shadow-sm">
        <h2 className="flex items-center gap-2 text-lg font-bold">
          <PhoneCall className="h-5 w-5" /> מה קורה בכל מצב
        </h2>
        <div className="grid gap-5 lg:grid-cols-2">
          <div>
            <div className="mb-2 font-semibold">תעודת זהות שלא נמצאת ברשימת התלמידים</div>
            <Choice
              value={st.unknown_mode}
              onChange={(unknown_mode) => set({ unknown_mode })}
              options={[
                ['selfreg', 'רישום עצמי – בוחר מוסד, כיתה וספרים; ההזמנה ממתינה לאישור המשרד'],
                ['office', 'הודעה שלא נמצא + הפנייה למשרד, וסיום'],
                ['transfer', 'העברת השיחה לנציג'],
              ]}
            />
            {transferOff(st.unknown_mode) && <p className="mt-1 text-xs text-amber-700">העברה תפעל רק אחרי שמספר ההעברה יעודכן בימות המשיח.</p>}
          </div>
          <div>
            <div className="mb-2 font-semibold">לתלמיד כבר יש הזמנה</div>
            <Choice
              value={st.existing_mode}
              onChange={(existing_mode) => set({ existing_mode })}
              options={[
                ['edit', 'לאפשר: שמיעת ההזמנה, עריכה (כל הרשימה ברצף) או ביטול – נשלח כבקשת שינוי לאישור המשרד'],
                ['say', 'להקריא את מספר ההזמנה והסכום + הפנייה למשרד, וסיום'],
                ['transfer', 'להקריא ולהעביר לנציג'],
              ]}
            />
            {transferOff(st.existing_mode) && <p className="mt-1 text-xs text-amber-700">העברה תפעל רק אחרי שמספר ההעברה יעודכן בימות המשיח.</p>}
          </div>
          <div>
            <div className="mb-2 font-semibold">הפרטים לא נכונים / יותר מדי טעויות הקשה</div>
            <Choice
              value={st.help_mode}
              onChange={(help_mode) => set({ help_mode })}
              options={[
                ['say', 'הפנייה למשרד, וסיום'],
                ['transfer', 'העברת השיחה לנציג'],
              ]}
            />
            {transferOff(st.help_mode) && <p className="mt-1 text-xs text-amber-700">העברה תפעל רק אחרי שמספר ההעברה יעודכן בימות המשיח.</p>}
          </div>
          <div className="space-y-3">
            <div className="font-semibold">תלמיד מזוהה</div>
            <label className="flex items-center gap-2">
              <input type="checkbox" className="h-4 w-4" checked={st.confirm_details} onChange={(e) => set({ confirm_details: e.target.checked })} />
              לשאול &quot;לאישור הפרטים הקישו 1&quot; לפני הספרים
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" className="h-4 w-4" checked={st.ask_delivery} onChange={(e) => set({ ask_delivery: e.target.checked })} />
              לשאול על אופן המסירה (כשלמוסד יש יום מכירה). אחרת – תמיד איסוף עצמי
            </label>
            <div className="pt-1 font-semibold">שם התלמיד ברישום עצמי</div>
            <Choice
              value={st.name_by_voice ? 'voice' : 'record'}
              onChange={(v) => set({ name_by_voice: v === 'voice' })}
              options={[
                ['record', 'הקלטה – המשרד מאזין ומשלים את הכרטיס'],
                ['voice', 'זיהוי דיבור – השם נרשם כטקסט (דורש יחידות בימות המשיח)'],
              ]}
            />
          </div>
        </div>
      </section>

      {/* נוסחים */}
      <section className="space-y-4 rounded-xl bg-white p-5 shadow-sm">
        <h2 className="text-lg font-bold">מה המתקשר שומע – לפי סדר השיחה</h2>
        <details className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
          <summary className="cursor-pointer font-medium">שדות שאפשר לשלב בנוסח, כמו {'{תלמיד}'}</summary>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            {Object.entries(IVR_VAR_HELP).map(([k, v]) => (
              <span key={k}>
                <code className="rounded bg-white px-1 text-blue-700">{`{${k}}`}</code> {v}
              </span>
            ))}
          </div>
          <div className="mt-2 text-xs text-slate-500">
            נקודות, מקפים וגרשיים מוסרים אוטומטית מההקראה. ניקוד נשאר ועוזר להגייה. שדה ריק = הנוסח המקורי.
          </div>
        </details>
        <div className="space-y-4">
          {IVR_MAIN_STAGES.map((stage, i) => (
            <div key={stage.id} className="flex gap-3">
              <div className="flex flex-col items-center">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-blue-600 font-bold text-white">{i + 1}</span>
                {i < IVR_MAIN_STAGES.length - 1 && <span className="mt-1 w-0.5 flex-1 bg-blue-100" />}
              </div>
              <div className="min-w-0 flex-1 pb-2">
                <h3 className="pt-1 font-bold">{stage.title}</h3>
                <StageTexts stage={stage} st={st} onText={setText} onReset={resetText} />
              </div>
            </div>
          ))}
        </div>
        <h2 className="border-t border-slate-200 pt-5 text-lg font-bold">מה שומעים במקרים אחרים</h2>
        <div className="space-y-2">
          {IVR_SIDE_STAGES.map((stage) => (
            <details key={stage.id} className="group rounded-xl border border-slate-200 px-4 py-3">
              <summary className="flex cursor-pointer list-none items-center gap-2 font-semibold">
                <span className="flex-1">{stage.title}</span>
                <span className="text-xs font-normal text-slate-500">{stage.texts.length} משפטים</span>
                <ChevronDown className="h-4 w-4 text-slate-500 transition-transform group-open:rotate-180" />
              </summary>
              <StageTexts stage={stage} st={st} onText={setText} onReset={resetText} />
            </details>
          ))}
        </div>
      </section>

      {/* שמירה קבועה בתחתית */}
      <div className="fixed bottom-0 left-0 right-0 z-20 border-t border-slate-200 bg-white/95 px-4 py-3 shadow-lg lg:right-60">
        <div className="flex items-center gap-3">
          <Button onClick={save} loading={saving} disabled={!dirty}>
            <Save className="h-4 w-4" /> שמירת ההגדרות
          </Button>
          {dirty ? <span className="text-sm text-amber-700">יש שינויים שלא נשמרו</span> : <span className="text-sm text-slate-500">כל השינויים שמורים</span>}
          {dirty && (
            <Button variant="ghost" onClick={() => setSt(saved)}>
              ביטול השינויים
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/** המשפטים של שלב אחד: מתי שומעים, הנוסח, ומה קורה אחרי כל הקשה */
function StageTexts({
  stage,
  st,
  onText,
  onReset,
}: {
  stage: IvrStage;
  st: SettingsRow;
  onText: (k: IvrTextKey, v: string) => void;
  onReset: (k: IvrTextKey) => void;
}) {
  return (
    <div className="mt-1 space-y-4">
      {stage.note && <p className="text-sm text-slate-500">{stage.note}</p>}
      {stage.texts.map(({ key, when, next, active }) => {
        const t = TEXT_DEF.get(key)!;
        const custom = st.texts[key] !== undefined && st.texts[key] !== t.def;
        const off = active ? !active(st) : false;
        return (
          <div key={key} className={off ? 'opacity-60' : ''}>
            <div className="mb-1 flex flex-wrap items-center gap-x-2">
              <span className="font-medium">{t.label}</span>
              {off && <span className="rounded bg-slate-100 px-1.5 text-xs text-slate-600">לא מושמע לפי ההגדרות למעלה</span>}
              {custom && (
                <button type="button" onClick={() => onReset(key)} className="flex items-center gap-1 text-xs text-blue-700 hover:underline">
                  <RotateCcw className="h-3 w-3" /> החזרה לנוסח המקורי
                </button>
              )}
            </div>
            <p className="mb-1 text-sm text-slate-500">מתי: {when}</p>
            <textarea
              aria-label={t.label}
              className={`${inputClass} ${custom ? 'border-blue-400 bg-blue-50/40' : ''}`}
              rows={t.def.length > 70 ? 2 : 1}
              value={st.texts[key] ?? t.def}
              onChange={(e) => onText(key, e.target.value)}
            />
            {next && (
              <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-600">
                {next.map(([k, result]) => (
                  <li key={k}>
                    <b className="rounded bg-slate-100 px-1.5">{k}</b> ← {result}
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}
