import { NextResponse } from 'next/server';
import { supabaseAdmin, userClient } from '@/lib/supabase-admin';
import { IVR_TRANSFER_FOLDER } from '@/lib/ivr/texts';

// =====================================================================
// עדכון שלוחת ההעברה למשרד בימות המשיח (/8, type=routing) לפי המספר שבמסך "קו טלפוני ← הגדרות".
// דורש YEMOT_API_TOKEN ב-Vercel (מפתח API של ימות המשיח). בלעדיו – מחזיר no_token, ואפשר לעדכן בימות המשיח ידנית
// ולסמן במסך "עודכן ידנית".
// =====================================================================

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function POST(request: Request) {
  const token = request.headers.get('Authorization')?.replace('Bearer ', '') ?? '';
  if (!token) return fail('חסר טוקן התחברות', 401);
  const {
    data: { user },
  } = await supabaseAdmin.auth.getUser(token);
  if (!user) return fail('משתמש לא מזוהה', 401);
  const db = userClient(token);
  const { data: allowed } = await db.rpc('has_permission', { p: 'ivr_settings' });
  if (!allowed) return fail('אין הרשאה לשנות את הגדרות הקו', 403);

  let body: { action?: string };
  try {
    body = await request.json();
  } catch {
    return fail('בקשה לא תקינה');
  }

  const { data: st } = await db.from('ivr_settings').select('transfer_phone').eq('id', 1).single();
  const phone = (st?.transfer_phone ?? '').replace(/\D/g, '');

  if (body.action === 'mark_manual') {
    // המשתמש עדכן את השלוחה בימות המשיח בעצמו
    if (!phone) return fail('לא הוגדר מספר להעברה');
    const { error } = await db.from('ivr_settings').update({ transfer_synced_phone: phone, transfer_synced_at: new Date().toISOString() }).eq('id', 1);
    if (error) return fail(error.message);
    return NextResponse.json({ synced: true, manual: true });
  }

  if (body.action === 'check') {
    // בדיקת המפתח בלי לשנות כלום: פרטי החשבון בימות המשיח
    const apiToken = process.env.YEMOT_API_TOKEN;
    if (!apiToken) return NextResponse.json({ ok: false, reason: 'no_token' });
    try {
      const res = await fetch(`https://www.call2all.co.il/ym/api/GetSession?token=${encodeURIComponent(apiToken)}`);
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (data.responseStatus !== 'OK') return NextResponse.json({ ok: false, reason: 'rejected', message: String(data.message ?? res.status) });
      return NextResponse.json({ ok: true, units: data.units ?? null, username: data.username ?? null });
    } catch {
      return NextResponse.json({ ok: false, reason: 'network' });
    }
  }

  if (body.action !== 'sync_transfer') return fail('פעולה לא מוכרת');
  if (phone && !/^0\d{8,9}$/.test(phone)) return fail('מספר הטלפון להעברה לא תקין');

  const apiToken = process.env.YEMOT_API_TOKEN;
  if (!apiToken) return NextResponse.json({ synced: false, reason: 'no_token' });

  const contents = phone ? `type=routing\nrouting_to_phone=${phone}\n` : 'type=go_to_folder\ngo_to_folder=hangup\n';
  const params = new URLSearchParams({ token: apiToken, what: `ivr2:${IVR_TRANSFER_FOLDER}/ext.ini`, contents });
  try {
    const res = await fetch('https://www.call2all.co.il/ym/api/UploadTextFile', { method: 'POST', body: params });
    const data = (await res.json().catch(() => ({}))) as { responseStatus?: string; message?: string };
    if (data.responseStatus !== 'OK') return fail(`ימות המשיח לא קיבלו את העדכון: ${data.message ?? res.status}`, 502);
  } catch {
    return fail('אין חיבור לימות המשיח – נסו שוב', 502);
  }
  await db
    .from('ivr_settings')
    .update({ transfer_synced_phone: phone || null, transfer_synced_at: new Date().toISOString() })
    .eq('id', 1);
  return NextResponse.json({ synced: true });
}
