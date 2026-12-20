import { NextResponse } from 'next/server';
import { supabaseAdmin, userClient } from '@/lib/supabase-admin';

// =====================================================================
// השמעת הקלטת שם התלמיד (רישום עצמי בקו הטלפוני). הקובץ נשמר בימות המשיח – השרת מוריד אותו עם YEMOT_API_TOKEN
// ומעביר לדפדפן. הנתיב נלקח רק מהמסד (ivr_calls.name_recording), לא מהבקשה.
// { order } – למי שרואה הזמנות (orders_view); { call } – ליומן השיחות (ivr_view).
// =====================================================================

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** הערך שימות המשיח מחזירים להקלטה → נתיבים אפשריים לקובץ */
function candidatePaths(value: string): string[] {
  const v = value.trim().replace(/^ivr2:/, '');
  const withExt = (p: string) => (/\.\w{2,4}$/.test(p) ? [p] : [`${p}.wav`, p]);
  const out: string[] = [];
  if (v.includes('/')) out.push(...withExt(v.startsWith('/') ? v : `/${v}`));
  out.push(...withExt(`/9/names/${v.split('/').pop()}`));
  return [...new Set(out)];
}

export async function POST(request: Request) {
  const token = request.headers.get('Authorization')?.replace('Bearer ', '') ?? '';
  if (!token) return fail('חסר טוקן התחברות', 401);
  const {
    data: { user },
  } = await supabaseAdmin.auth.getUser(token);
  if (!user) return fail('משתמש לא מזוהה', 401);

  let body: { order?: string; call?: number };
  try {
    body = await request.json();
  } catch {
    return fail('בקשה לא תקינה');
  }
  const db = userClient(token);
  const perm = body.call ? 'ivr_view' : 'orders_view';
  const { data: allowed } = await db.rpc('has_permission', { p: perm });
  if (!allowed) return fail('אין הרשאה', 403);

  let q = supabaseAdmin.from('ivr_calls').select('name_recording').not('name_recording', 'is', null);
  if (body.call) q = q.eq('id', Number(body.call));
  else if (body.order) q = q.eq('order_id', body.order);
  else return fail('חסר מזהה');
  const { data: call } = await q.order('started_at', { ascending: false }).limit(1).maybeSingle();
  if (!call?.name_recording) return fail('אין הקלטה', 404);

  const apiToken = process.env.YEMOT_API_TOKEN;
  if (!apiToken) return fail('חסר מפתח ה-API של ימות המשיח (YEMOT_API_TOKEN)', 503);

  for (const path of candidatePaths(call.name_recording)) {
    try {
      const url = `https://www.call2all.co.il/ym/api/DownloadFile?token=${encodeURIComponent(apiToken)}&path=${encodeURIComponent(`ivr2:${path}`)}`;
      const res = await fetch(url);
      const type = res.headers.get('content-type') ?? '';
      if (!res.ok || type.includes('json') || type.includes('text')) continue; // שגיאה מימות המשיח – מנסים נתיב אחר
      const buf = await res.arrayBuffer();
      if (buf.byteLength < 100) continue;
      return new Response(buf, {
        headers: { 'Content-Type': type.startsWith('audio') ? type : 'audio/wav', 'Cache-Control': 'private, max-age=3600' },
      });
    } catch {
      return fail('אין חיבור לימות המשיח – נסו שוב', 502);
    }
  }
  return fail(`ההקלטה לא נמצאה בימות המשיח (${call.name_recording})`, 404);
}
