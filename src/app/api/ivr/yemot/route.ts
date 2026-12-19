import { after } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { handleHangup, handleStep, type CallState, type Ctx, type Settings } from '@/lib/ivr/engine';
import { sayAndHangup } from '@/lib/ivr/yemot';
import { IVR_TEXT_DEFAULTS } from '@/lib/ivr/texts';
import { queueAndSend, siteOrigin } from '@/lib/email/publicMail';
import { isValidEmail } from '@/lib/email/templates';
import { orderValues, type OrderValueSource } from '@/lib/email/orderValues';
import type { Json } from '@/types/database';

// =====================================================================
// שלוחת API של ימות המשיח – קו ההזמנות הטלפוני (שלב ו׳).
// הכתובת בהגדרות השלוחה: https://<האתר>/api/ivr/yemot?key=<YEMOT_SECRET>
// ימות המשיח שולח בכל צעד את פרטי השיחה וכל מה שהוקש; התשובה – פקודות טקסט (lib/ivr/yemot.ts).
// **חריגה מכלל ה-service_role:** אין משתמש מחובר בשיחה – השרת קורא/כותב עם service_role,
// וההזמנה עצמה נוצרת רק בפונקציה במסד (ivr_save_order) עם כל הבדיקות.
// =====================================================================

export const dynamic = 'force-dynamic';

const text = (body: string, status = 200) =>
  new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });

function keyOk(given: string | null): boolean {
  const secret = process.env.YEMOT_SECRET;
  if (!secret || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readValues(request: Request): Promise<Record<string, string>> {
  const url = new URL(request.url);
  const values: Record<string, string> = {};
  // ערך שמופיע כמה פעמים – האחרון קובע
  for (const [k, v] of url.searchParams) values[k] = v;
  if (request.method === 'POST') {
    try {
      const form = await request.formData();
      for (const [k, v] of form) if (typeof v === 'string') values[k] = v;
    } catch {
      /* גוף ריק / לא טופס */
    }
  }
  return values;
}

const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  name_by_voice: false,
  office_phone: null,
  transfer_phone: null,
  transfer_synced_phone: null,
  texts: {},
  unknown_mode: 'selfreg',
  existing_mode: 'edit',
  help_mode: 'say',
  confirm_details: true,
  ask_delivery: true,
  max_tries: 3,
};

async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (!keyOk(url.searchParams.get('key'))) return text('forbidden', 403);
  const v = await readValues(request);
  const callId = v.ApiCallId;
  if (!callId) return text(sayAndHangup([{ t: 'שגיאה' }]));

  // מצב השיחה
  await supabaseAdmin
    .from('ivr_calls')
    .upsert({ call_id: callId, phone: v.ApiPhone ?? null, did: v.ApiDID ?? null }, { onConflict: 'call_id', ignoreDuplicates: true });
  const { data: row } = await supabaseAdmin.from('ivr_calls').select('*').eq('call_id', callId).single();
  if (!row) return text(sayAndHangup([{ t: 'אירעה תקלה נא נסו שוב מאוחר יותר' }]));
  const { data: st } = await supabaseAdmin.from('ivr_settings').select('*').eq('id', 1).maybeSingle();
  const settings: Settings = st ? ({ ...DEFAULT_SETTINGS, ...st, texts: (st.texts ?? {}) as Settings['texts'] } as Settings) : DEFAULT_SETTINGS;

  const stored = (row.state ?? {}) as unknown as Partial<CallState>;
  const ctx: Ctx = {
    step: row.step,
    state: { ...stored, seq: stored.seq ?? 0, tries: stored.tries ?? 0, phone: v.ApiPhone ?? stored.phone },
    settings,
    result: row.result ?? undefined,
  };

  let response = '';
  let error: string | null = null;
  try {
    if (v.hangup === 'yes') {
      await handleHangup(ctx);
    } else {
      const input = ctx.state.val ? v[ctx.state.val] : undefined;
      response = await handleStep(ctx, input);
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    console.error('[ivr]', callId, ctx.step, error);
    ctx.result = 'error';
    ctx.step = 'done';
    response = sayAndHangup([
      { t: settings.texts?.error?.trim() || IVR_TEXT_DEFAULTS.error },
      ...(settings.office_phone ? [{ t: 'אפשר להתקשר למשרד במספר' }, { d: settings.office_phone }] : [{ t: 'נא נסו שוב מאוחר יותר' }]),
    ]);
  }

  const s = ctx.state;
  const done = ctx.step === 'done' || v.hangup === 'yes';
  await supabaseAdmin
    .from('ivr_calls')
    .update({
      step: ctx.step,
      state: JSON.parse(JSON.stringify({ ...s, error: error ?? undefined })) as { [key: string]: Json },
      result: ctx.result ?? null,
      id_number: s.idn ?? null,
      customer_id: s.customerId ?? null,
      order_id: ctx.orderId ?? row.order_id ?? null,
      name_recording: s.nameRec ?? null,
      name_text: s.nameText ?? null,
      updated_at: new Date().toISOString(),
      ended_at: done ? new Date().toISOString() : null,
    })
    .eq('id', row.id);

  // מייל אישור (אם יש ללקוח מייל) – אחרי שהתשובה חזרה לימות המשיח
  const saved = ctx.afterSave;
  if (saved && s.email && isValidEmail(s.email)) {
    const origin = siteOrigin(request);
    after(async () => {
      const { data } = await supabaseAdmin.rpc('online_confirm_data', { p_view_code: saved.view_code });
      const o = data as unknown as (OrderValueSource & { already_sent: boolean; email: string | null; customer_id: string; order_id: string }) | null;
      if (!o || o.already_sent || !isValidEmail(o.email)) return;
      await queueAndSend({
        template: 'order_confirm',
        kind: 'order_confirm',
        values: { ...orderValues(o), קישור_הזמנה: `${origin}/o/${saved.view_code}` },
        to: o.email!,
        toName: o.student_name,
        customerId: o.customer_id,
        orderId: o.order_id,
      });
    });
  }

  return text(response || 'ok');
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}
