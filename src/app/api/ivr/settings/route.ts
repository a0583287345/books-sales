import { NextResponse } from 'next/server';
import { supabaseAdmin, userClient } from '@/lib/supabase-admin';
import { IVR_TRANSFER_FOLDER, voiceKey } from '@/lib/ivr/texts';

// =====================================================================
// עדכון שלוחת ההעברה למשרד בימות המשיח (/8, type=routing) לפי המספר שבמסך "קו טלפוני ← הגדרות".
// דורש YEMOT_API_TOKEN ב-Vercel (מפתח API של ימות המשיח). בלעדיו – מחזיר no_token, ואפשר לעדכן בימות המשיח ידנית
// ולסמן במסך "עודכן ידנית".
// =====================================================================

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

const YEMOT_API = 'https://www.call2all.co.il/ym/api';

async function readIni(token: string, what: string): Promise<string | null> {
  const res = await fetch(`${YEMOT_API}/GetTextFile?${new URLSearchParams({ token, what })}`);
  const data = (await res.json().catch(() => ({}))) as { responseStatus?: string; contents?: unknown };
  return data.responseStatus === 'OK' && typeof data.contents === 'string' ? data.contents : null;
}

const hideSecrets = (ini: string) =>
  ini
    .replace(/([?&](?:key|token)=)[^&\s]*/gi, '$1***')
    .replace(/^(\s*[^=\n]*(?:pass|token|secret|pin|code|key)[^=\n]*=).*$/gim, '$1***');

/** צפייה בלבד: ההגדרות הקיימות בימות המשיח (המערכת, השלוחה הראשית ו-1–9) ושמות הקבצים בתיקייה הראשית */
async function readSettings(token: string) {
  const paths = ['ivr2:/ivr.ini', 'ivr2:/ext.ini', ...Array.from({ length: 9 }, (_, i) => `ivr2:/${i + 1}/ext.ini`)];
  const files = await Promise.all(paths.map(async (path) => ({ path: path.replace('ivr2:', ''), text: await readIni(token, path) })));
  const res = await fetch(`${YEMOT_API}/GetIVR2Dir?${new URLSearchParams({ token, path: 'ivr2:/' })}`);
  const dir = (await res.json().catch(() => ({}))) as { files?: { name?: string }[]; ini?: { name?: string }[]; dirs?: { name?: string }[] };
  const names = [dir.dirs, dir.ini, dir.files].flatMap((l) => (Array.isArray(l) ? l.map((x) => x.name ?? '') : [])).filter(Boolean);
  return {
    files: files.filter((f) => f.text !== null).map((f) => ({ path: f.path, text: hideSecrets(f.text!) })),
    names,
  };
}

/** קול ומהירות בקובץ ההגדרות של שלוחת ה-API: קוראים את הקיים ומשנים רק את שתי השורות – שאר ההגדרות נשמרות */
async function writeVoice(token: string, voice: string | null, rate: number) {
  // שלוחת ה-API – הראשית או אחת מ-1–9 (מזוהה לפי הכתובת שלנו)
  let what = '';
  let ini = '';
  for (const ext of ['', '1', '2', '3', '4', '5', '6', '7', '8', '9']) {
    const path = `ivr2:${ext ? `/${ext}` : ''}/ext.ini`;
    const text = await readIni(token, path);
    if (text && /^\s*type\s*=\s*api\s*$/im.test(text) && text.includes('/api/ivr/yemot')) {
      what = path;
      ini = text;
      break;
    }
  }
  if (!what) throw new Error('לא נמצאה שלוחת ה-API בימות המשיח – ההגדרות שם לא שונו');

  const lines = ini.split(/\r?\n/).filter((l) => !/^\s*tts_(voice|rate)\s*=/i.test(l));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (voice) lines.push(`tts_voice=${voice}`);
  if (rate) lines.push(`tts_rate=${rate}`);
  const contents = `${lines.join('\n')}\n`;
  const res = await fetch(`${YEMOT_API}/UploadTextFile`, { method: 'POST', body: new URLSearchParams({ token, what, contents }) });
  const data = (await res.json().catch(() => ({}))) as { responseStatus?: string; message?: string };
  if (data.responseStatus !== 'OK') throw new Error(`ימות המשיח לא קיבלו את העדכון: ${data.message ?? res.status}`);
}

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

  const { data: st } = await db.from('ivr_settings').select('transfer_phone, tts_voice, tts_rate').eq('id', 1).single();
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

  if (body.action === 'view') {
    const apiToken = process.env.YEMOT_API_TOKEN;
    if (!apiToken) return fail('לא הוגדר מפתח API של ימות המשיח');
    try {
      return NextResponse.json(await readSettings(apiToken));
    } catch {
      return fail('אין חיבור לימות המשיח – נסו שוב', 502);
    }
  }

  if (body.action === 'sync_voice') {
    const apiToken = process.env.YEMOT_API_TOKEN;
    if (!apiToken) return NextResponse.json({ synced: false, reason: 'no_token' });
    const voice = st?.tts_voice ?? null;
    const rate = st?.tts_rate ?? 0;
    try {
      await writeVoice(apiToken, voice, rate);
    } catch (e) {
      return fail(e instanceof Error ? e.message : 'אין חיבור לימות המשיח – נסו שוב', 502);
    }
    const { error } = await db.from('ivr_settings').update({ tts_synced: voiceKey(voice, rate) }).eq('id', 1);
    if (error) return fail(error.message);
    return NextResponse.json({ synced: true });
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
