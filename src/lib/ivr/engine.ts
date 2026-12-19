import 'server-only';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { validIsraeliId } from '@/lib/online';
import { prefix, readDigits, readRecord, readVoice, sayAndHangup, type Part } from './yemot';

// =====================================================================
// מנוע השיחה של הקו הטלפוני (שלב ו׳).
// כל בקשה מימות המשיח = צעד אחד: טוענים את מצב השיחה מ-ivr_calls (לפי ApiCallId), מעבדים את ההקשה האחרונה,
// שומרים מצב ומחזירים את הפקודה הבאה. כל ההזמנה נוצרת במסד (ivr_save_order) – אותם כללים כמו בקישור.
//
// תלמיד ברשימת המוסד (student_enrollments) → הזמנה "חדשה". ת"ז שלא ברשימה → רישום עצמי, "ממתינה לאישור".
// ניתוק באמצע (אחרי שנבחרה כיתה) → נשמר מה שנבחר כ"ממתינה לאישור"; בשיחה חוזרת אפשר לאשר או לבחור מחדש.
// =====================================================================

type Book = { id: string; name: string; price: number; qty: number; required: boolean };
type Opt = { id: string; label: string };

export type CallState = {
  seq: number;
  val?: string; // שם הערך שמחכים לו מימות המשיח
  tries: number;
  phone?: string;
  idn?: string;
  customerId?: string | null;
  studentName?: string;
  email?: string | null;
  enrolled?: boolean;
  iyId?: string;
  instName?: string;
  classId?: string;
  className?: string;
  saleDay?: boolean;
  options?: Opt[]; // תפריט פתוח (מוסדות / כיתות)
  books?: Book[];
  optIdx?: number;
  chosen?: string[];
  delivery?: 'pickup' | 'institution_day';
  nameText?: string;
  nameRec?: string;
  pendingOrder?: { id: string; number: number; total: number; items: number };
  replaceOrder?: string;
  saved?: boolean;
};

type Settings = {
  enabled: boolean;
  name_by_voice: boolean;
  greeting: string | null;
  office_phone: string | null;
  closed_message: string | null;
};

type Ctx = { step: string; state: CallState; settings: Settings; result?: string; orderId?: string; afterSave?: SaveResult };

export type SaveResult = { order_id: string; number: number; total: number; status: string; customer_id: string; view_code: string };

const NAME_FOLDER = '/9/names';

// ---------- עזרי הקראה ----------
function money(x: number): Part[] {
  const sh = Math.floor(x + 1e-9);
  const ag = Math.round((x - sh) * 100);
  const parts: Part[] = [{ n: sh }, { t: 'שקלים' }];
  if (ag > 0) parts.push({ t: 'ו' }, { n: ag }, { t: 'אגורות' });
  return parts;
}

function officeParts(s: Settings): Part[] {
  return s.office_phone ? [{ t: 'לבירורים אפשר להתקשר למשרד במספר' }, { d: s.office_phone }] : [{ t: 'לבירורים אפשר לפנות למשרד' }];
}

function menuParts(options: Opt[], what: string): Part[] {
  const parts: Part[] = [];
  options.forEach((o, i) => parts.push({ t: `${what}${o.label} הקישו` }, { n: i + 1 }));
  return parts;
}

/** שואל שאלה: מקצה שם ערך חדש ושומר במצב */
function ask(ctx: Ctx, step: string, build: (val: string) => string): string {
  ctx.state.seq += 1;
  const val = `v${ctx.state.seq}`;
  ctx.state.val = val;
  ctx.step = step;
  return build(val);
}

function askMenu(ctx: Ctx, step: string, parts: Part[], digits: string[], before: Part[] = []): string {
  return ask(ctx, step, (val) => prefix(before, readDigits(parts, val, { min: 1, max: 1, allowed: digits })));
}

function bye(ctx: Ctx, parts: Part[], result: string): string {
  ctx.step = 'done';
  ctx.result = ctx.result ?? result;
  ctx.state.val = undefined;
  return sayAndHangup(parts);
}

/** קלט לא תקין – שואלים שוב עד 3 פעמים */
function retry(ctx: Ctx, again: () => string, msg = 'הבחירה לא תקינה'): string {
  ctx.state.tries += 1;
  if (ctx.state.tries >= 3) return bye(ctx, [{ t: 'לא התקבלה בחירה תקינה' }, ...officeParts(ctx.settings), { t: 'להתראות' }], 'invalid');
  return prefix([{ t: msg }], again());
}

// ---------- שלבים ----------
function askId(ctx: Ctx, before: Part[] = []): string {
  return ask(ctx, 'id', (val) =>
    prefix(before, readDigits([{ t: 'נא הקישו את מספר תעודת הזהות של התלמיד ובסיום סולמית' }], val, { min: 5, max: 9, wait: 15 }))
  );
}

async function onId(ctx: Ctx, input: string): Promise<string> {
  const s = ctx.state;
  if (!validIsraeliId(input)) return retry(ctx, () => askId(ctx), 'מספר תעודת הזהות שהוקש אינו תקין');
  s.tries = 0;
  s.idn = input.replace(/\D/g, '').padStart(9, '0');
  const { data, error } = await supabaseAdmin.rpc('ivr_identify', { p_id_number: s.idn });
  if (error || !data) throw new Error(error?.message ?? 'identify failed');
  const r = data as unknown as {
    year_id: string | null;
    customer: { id: string; first_name: string; last_name: string; email: string | null } | null;
    enrollment: { iy_id: string; inst_name: string; class_id: string | null; class_name: string | null; state: string; sale_day: string | null } | null;
    orders: { id: string; number: number; status: string; source: string; total: number; items: number; has_bags: boolean }[];
  };
  if (!r.year_id) return bye(ctx, [{ t: 'המכירה עדיין לא נפתחה' }, ...officeParts(ctx.settings)], 'closed');
  s.customerId = r.customer?.id ?? null;
  s.studentName = r.customer ? `${r.customer.first_name} ${r.customer.last_name}` : undefined;
  s.email = r.customer?.email ?? null;

  // הזמנה קיימת בשנה הנוכחית
  const pendingPhone = r.orders.find((o) => o.status === 'pending' && o.source === 'phone' && !o.has_bags);
  const other = r.orders.find((o) => o !== pendingPhone);
  if (other) {
    return bye(
      ctx,
      [
        { t: `לתלמיד ${s.studentName ?? ''} כבר קיימת הזמנה מספר` },
        { d: String(other.number) },
        { t: 'בסך' },
        ...money(Number(other.total)),
        { t: 'לשינויים בהזמנה' },
        ...officeParts(ctx.settings),
        { t: 'להתראות' },
      ],
      'existing'
    );
  }

  const e = r.enrollment;
  if (e) {
    s.enrolled = true;
    s.iyId = e.iy_id;
    s.instName = e.inst_name;
    s.classId = e.class_id ?? undefined;
    s.className = e.class_name ?? undefined;
    s.saleDay = !!e.sale_day;
    if (e.state !== 'ok') {
      return bye(ctx, [{ t: e.state === 'not_open' ? `המכירה ב${e.inst_name} עדיין לא נפתחה` : `ההזמנה ב${e.inst_name} נסגרה` }, ...officeParts(ctx.settings)], 'closed');
    }
  }

  if (pendingPhone) {
    s.pendingOrder = { id: pendingPhone.id, number: pendingPhone.number, total: Number(pendingPhone.total), items: pendingPhone.items };
    return askMenu(
      ctx,
      'resume',
      [
        { t: 'יש לכם הזמנה שלא הושלמה מספר' },
        { d: String(pendingPhone.number) },
        { t: 'עם' },
        { n: pendingPhone.items },
        { t: 'ספרים בסך' },
        ...money(Number(pendingPhone.total)),
        { t: 'לאישור ההזמנה כמו שהיא הקישו 1 לבחירת הספרים מחדש הקישו 2' },
      ],
      ['1', '2']
    );
  }

  if (e) {
    return askMenu(
      ctx,
      'confirm_student',
      [{ t: `שלום ל${s.studentName} מ${e.inst_name}${e.class_name ? ` כיתה ${e.class_name}` : ''}` }, { t: 'לאישור הקישו 1 אם הפרטים אינם נכונים הקישו 2' }],
      ['1', '2']
    );
  }
  return askMenu(
    ctx,
    'selfreg',
    [
      { t: 'מספר תעודת הזהות לא נמצא ברשימות התלמידים' },
      { t: 'אפשר להירשם ולהזמין עכשיו וההזמנה תאושר על ידי המשרד' },
      { t: 'להמשך הקישו 1 לסיום הקישו 2' },
    ],
    ['1', '2']
  );
}

async function startSelection(ctx: Ctx, before: Part[] = []): Promise<string> {
  const s = ctx.state;
  s.chosen = undefined;
  s.optIdx = undefined;
  if (!s.iyId) return askInstitution(ctx, before);
  if (!s.classId) return askClass(ctx, before);
  return startBooks(ctx, before);
}

async function askInstitution(ctx: Ctx, before: Part[] = []): Promise<string> {
  const { data } = await supabaseAdmin.rpc('ivr_open_institutions');
  const list = (data ?? []) as { iy_id: string; number: number; name: string; sale_day: string | null }[];
  if (!list.length) return bye(ctx, [...before, { t: 'אין כרגע מוסדות שההזמנה בהם פתוחה' }, ...officeParts(ctx.settings)], 'closed');
  ctx.state.options = list.map((x) => ({ id: x.iy_id, label: x.name }));
  if (list.length <= 9) {
    return askMenu(ctx, 'inst', menuParts(ctx.state.options, 'ל'), list.map((_, i) => String(i + 1)), [...before, { t: 'בחירת המוסד' }]);
  }
  // הרבה מוסדות – מקישים את מספר המוסד
  ctx.state.options = list.map((x) => ({ id: x.iy_id, label: `${x.number}|${x.name}` }));
  return ask(ctx, 'inst_number', (val) =>
    prefix(before, readDigits([{ t: 'נא הקישו את מספר המוסד ובסיום סולמית' }], val, { min: 1, max: 6, wait: 15 }))
  );
}

async function setInstitution(ctx: Ctx, iyId: string): Promise<string> {
  const s = ctx.state;
  const { data } = await supabaseAdmin.from('institution_years').select('id, sale_day_date, institutions(name)').eq('id', iyId).maybeSingle();
  if (!data) return retry(ctx, () => repeat(ctx));
  s.iyId = iyId;
  s.instName = (data.institutions as unknown as { name: string } | null)?.name ?? '';
  s.saleDay = !!data.sale_day_date;
  s.tries = 0;
  return askClass(ctx, [{ t: `נבחר ${s.instName}` }]);
}

async function askClass(ctx: Ctx, before: Part[] = []): Promise<string> {
  const s = ctx.state;
  const { data } = await supabaseAdmin
    .from('classes')
    .select('id, name, sort_order')
    .eq('institution_year_id', s.iyId!)
    .order('sort_order')
    .order('name');
  const list = data ?? [];
  if (!list.length) return bye(ctx, [...before, { t: 'אין עדיין כיתות במוסד הזה' }, ...officeParts(ctx.settings)], 'closed');
  if (list.length === 1) {
    s.classId = list[0].id;
    s.className = list[0].name;
    return startBooks(ctx, before);
  }
  s.options = list.map((c) => ({ id: c.id, label: c.name }));
  const width = String(list.length).length;
  return ask(ctx, 'class', (val) =>
    prefix(
      [...before, { t: 'בחירת הכיתה' }],
      readDigits(menuParts(s.options!, 'לכיתה '), val, { min: 1, max: width, wait: 10 })
    )
  );
}

async function startBooks(ctx: Ctx, before: Part[] = []): Promise<string> {
  const s = ctx.state;
  const { data } = await supabaseAdmin.rpc('ivr_class_books', { p_class: s.classId! });
  const rows = (data ?? []) as { book_id: string; name: string; price: number; qty: number; required: boolean }[];
  // שם להקראה (עם ניקוד) מהקטלוג, אם הוגדר
  const { data: spoken } = rows.length
    ? await supabaseAdmin.from('books').select('id, spoken_name').in('id', rows.map((b) => b.book_id))
    : { data: [] };
  const sayName = new Map((spoken ?? []).map((x) => [x.id, x.spoken_name]));
  const books: Book[] = rows.map((b) => ({
    id: b.book_id,
    name: sayName.get(b.book_id)?.trim() || b.name,
    price: Number(b.price) * b.qty,
    qty: b.qty,
    required: b.required,
  }));
  if (!books.length) return bye(ctx, [...before, { t: 'אין כרגע ספרים שאפשר להזמין לכיתה הזו' }, ...officeParts(ctx.settings)], 'closed');
  s.books = books;
  s.chosen = [];
  s.optIdx = 0;
  // כל הרשימה ברצף, ואז: הכול או ספר ספר
  const list: Part[] = [...before, { t: 'רשימת הספרים' }];
  for (const bk of books) list.push({ t: bk.name }, ...money(bk.price));
  list.push({ t: 'סך הכל לכל הרשימה' }, ...money(books.reduce((x, bk) => x + bk.price, 0)));
  return askMenu(ctx, 'all_or_pick', [{ t: 'להזמנת כל הרשימה הקישו 1 לבחירת ספר ספר הקישו 2' }], ['1', '2'], list);
}

function nextBook(ctx: Ctx, before: Part[] = []): Promise<string> | string {
  const s = ctx.state;
  const books = s.books!;
  if (s.optIdx! >= books.length) return afterBooks(ctx, before);
  const bk = books[s.optIdx!];
  return askMenu(ctx, 'optional', [{ t: bk.name }, ...money(bk.price), { t: 'להזמנה הקישו 1 לדילוג הקישו 2' }], ['1', '2'], before);
}

function afterBooks(ctx: Ctx, before: Part[] = []): Promise<string> | string {
  const s = ctx.state;
  if (s.saleDay) {
    return askMenu(ctx, 'delivery', [{ t: 'לקבלת הספרים ביום המכירה במוסד הקישו 1 לאיסוף עצמי הקישו 2' }], ['1', '2'], before);
  }
  s.delivery = 'pickup';
  return afterDelivery(ctx, before);
}

function afterDelivery(ctx: Ctx, before: Part[] = []): string {
  const s = ctx.state;
  if (isPlaceholder(s) && !s.nameText && !s.nameRec) {
    const q: Part[] = [{ t: 'נא אמרו את השם הפרטי ושם המשפחה של התלמיד' }];
    if (ctx.settings.name_by_voice) return ask(ctx, 'name', (val) => prefix(before, readVoice(q, val)));
    return ask(ctx, 'name', (val) => prefix(before, readRecord([...q, { t: 'ובסיום הקישו סולמית' }], val, NAME_FOLDER, 15)));
  }
  return askSummary(ctx, before);
}

function askSummary(ctx: Ctx, before: Part[] = []): string {
  const s = ctx.state;
  const chosen = s.books!.filter((b) => s.chosen!.includes(b.id));
  if (!chosen.length) {
    return askMenu(ctx, 'empty', [{ t: 'לא נבחרו ספרים' }, { t: 'לבחירה מחדש הקישו 1 לסיום הקישו 2' }], ['1', '2'], before);
  }
  const total = chosen.reduce((x, b) => x + b.price, 0);
  return askMenu(
    ctx,
    'summary',
    [
      { t: 'סיכום ההזמנה' },
      { n: chosen.length },
      { t: 'ספרים בסך' },
      ...money(total),
      { t: s.delivery === 'institution_day' ? 'קבלה ביום המכירה במוסד' : 'איסוף עצמי' },
      { t: 'לאישור ההזמנה הקישו 1 לבחירת הספרים מחדש הקישו 2' },
    ],
    ['1', '2'],
    before
  );
}

/** אין עדיין שם אמיתי לתלמיד (ת"ז חדשה, או כרטיס שנוצר בניתוק קודם) */
function isPlaceholder(s: CallState): boolean {
  return !s.customerId || !s.studentName || s.studentName.startsWith('לא ידוע');
}

async function save(ctx: Ctx, status: 'new' | 'pending', note?: string): Promise<SaveResult> {
  const s = ctx.state;
  const notes = [note, s.nameRec ? `הקלטת שם התלמיד בימות המשיח: ${s.nameRec}` : null].filter(Boolean).join(' · ');
  // כל הזמנה שלא מרשימת התלמידים – "לבדיקה"
  const review = s.enrolled
    ? undefined
    : { name: `${s.nameText || (isPlaceholder(s) ? 'שם לא ידוע' : s.studentName)} – רישום עצמי בטלפון` };
  const { data, error } = await supabaseAdmin.rpc('ivr_save_order', {
    p_customer: (s.customerId ?? null) as unknown as string,
    p_id_number: s.idn ?? '',
    p_phone: s.phone ?? '',
    p_class: s.classId!,
    p_books: s.chosen!,
    p_delivery: s.delivery ?? 'pickup',
    p_status: status,
    p_name_text: s.nameText,
    p_name_recording: s.nameRec,
    p_replace_order: s.replaceOrder,
    p_note: notes || undefined,
    p_review: review,
  });
  if (error || !data) throw new Error(error?.message ?? 'save failed');
  const r = data as unknown as SaveResult;
  s.saved = true;
  s.customerId = r.customer_id;
  ctx.orderId = r.order_id;
  ctx.afterSave = r;
  return r;
}

function selfRegNote(s: CallState): string | undefined {
  return s.enrolled ? undefined : 'רישום עצמי בקו הטלפוני – התלמיד לא נמצא ברשימת התלמידים של המוסד';
}

async function onConfirm(ctx: Ctx): Promise<string> {
  const s = ctx.state;
  const status = s.enrolled ? 'new' : 'pending';
  const r = await save(ctx, status, selfRegNote(s));
  const parts: Part[] = [
    { t: 'ההזמנה נקלטה בהצלחה' },
    { t: 'מספר ההזמנה' },
    { d: String(r.number) },
    { t: 'סך הכל לתשלום' },
    ...money(Number(r.total)),
  ];
  if (status === 'pending') parts.push({ t: 'ההזמנה תאושר על ידי המשרד' });
  parts.push({ t: 'תודה ולהתראות' });
  return bye(ctx, parts, status === 'new' ? 'ordered' : 'pending');
}

// ---------- נקודת הכניסה ----------
export async function handleStep(ctx: Ctx, input: string | undefined): Promise<string> {
  const s = ctx.state;
  if (ctx.step === 'start') {
    if (!ctx.settings.enabled) {
      return bye(ctx, [{ t: ctx.settings.closed_message || 'הקו סגור כרגע' }, ...officeParts(ctx.settings)], 'closed');
    }
    return askId(ctx, [{ t: ctx.settings.greeting || 'שלום וברוכים הבאים למכירת ספרי הלימוד' }]);
  }
  if (input === undefined || input === '' || input === 'None') {
    // לא הוקש כלום – שואלים שוב את אותה שאלה
    return retry(ctx, () => repeat(ctx), 'לא התקבלה הקשה');
  }
  const pick = (opts: Opt[] | undefined) => {
    const i = Number(input) - 1;
    return opts && Number.isInteger(i) && i >= 0 && i < opts.length ? opts[i] : null;
  };

  // תפריטי 1/2 – רק 1 או 2
  if (['confirm_student', 'selfreg', 'resume', 'all_or_pick', 'optional', 'delivery', 'empty', 'summary'].includes(ctx.step) && input !== '1' && input !== '2') {
    return retry(ctx, () => repeat(ctx));
  }

  switch (ctx.step) {
    case 'id':
      return onId(ctx, input);
    case 'confirm_student':
      if (input === '2') return bye(ctx, [{ t: 'לתיקון הפרטים' }, ...officeParts(ctx.settings), { t: 'להתראות' }], 'wrong_details');
      s.tries = 0;
      return startSelection(ctx);
    case 'selfreg':
      if (input === '2') return bye(ctx, [{ t: 'תודה ולהתראות' }], 'not_found');
      s.tries = 0;
      return startSelection(ctx);
    case 'resume': {
      const p = s.pendingOrder!;
      if (input === '1') {
        if (s.enrolled) {
          const { error } = await supabaseAdmin.rpc('ivr_confirm_order', { p_order: p.id, p_customer: s.customerId! });
          if (error) throw new Error(error.message);
          ctx.orderId = p.id;
          return bye(ctx, [{ t: 'ההזמנה אושרה' }, { t: 'מספר ההזמנה' }, { d: String(p.number) }, { t: 'תודה ולהתראות' }], 'ordered');
        }
        ctx.orderId = p.id;
        return bye(ctx, [{ t: 'ההזמנה נשמרה ותאושר על ידי המשרד' }, { t: 'תודה ולהתראות' }], 'pending');
      }
      s.replaceOrder = p.id;
      s.tries = 0;
      return startSelection(ctx);
    }
    case 'inst': {
      const o = pick(s.options);
      if (!o) return retry(ctx, () => repeat(ctx));
      return setInstitution(ctx, o.id);
    }
    case 'inst_number': {
      const o = s.options?.find((x) => x.label.split('|')[0] === String(Number(input)));
      if (!o) return retry(ctx, () => repeat(ctx), 'מספר המוסד לא נמצא או שההזמנה בו סגורה');
      return setInstitution(ctx, o.id);
    }
    case 'class': {
      const o = pick(s.options);
      if (!o) return retry(ctx, () => repeat(ctx));
      s.classId = o.id;
      s.className = o.label;
      s.tries = 0;
      return startBooks(ctx, [{ t: `נבחרה כיתה ${o.label}` }]);
    }
    case 'all_or_pick':
      s.tries = 0;
      if (input === '1') {
        s.chosen = s.books!.map((b) => b.id);
        return afterBooks(ctx);
      }
      s.chosen = [];
      s.optIdx = 0;
      return nextBook(ctx);
    case 'optional': {
      const b = s.books![s.optIdx!];
      if (input === '1' && !s.chosen!.includes(b.id)) s.chosen!.push(b.id);
      s.optIdx! += 1;
      s.tries = 0;
      return nextBook(ctx, input === '1' ? [{ t: 'נוסף' }] : []);
    }
    case 'delivery':
      s.delivery = input === '1' ? 'institution_day' : 'pickup';
      s.tries = 0;
      return afterDelivery(ctx);
    case 'name':
      if (ctx.settings.name_by_voice) s.nameText = input.slice(0, 100);
      else s.nameRec = input.slice(0, 200);
      return askSummary(ctx);
    case 'empty':
      if (input === '1') return startSelection(ctx);
      return bye(ctx, [{ t: 'לא נשמרה הזמנה' }, { t: 'להתראות' }], 'abandoned');
    case 'summary':
      if (input === '2') {
        s.tries = 0;
        return startBooks(ctx);
      }
      return onConfirm(ctx);
    default:
      return bye(ctx, [{ t: 'להתראות' }], 'abandoned');
  }
}

/** חוזר על השאלה האחרונה (אחרי קלט לא תקין) */
function repeat(ctx: Ctx): string {
  const s = ctx.state;
  switch (ctx.step) {
    case 'id':
      return askId(ctx);
    case 'inst':
      return askMenu(ctx, 'inst', menuParts(s.options!, 'ל'), s.options!.map((_, i) => String(i + 1)));
    case 'inst_number':
      return ask(ctx, 'inst_number', (val) => readDigits([{ t: 'נא הקישו את מספר המוסד ובסיום סולמית' }], val, { min: 1, max: 6, wait: 15 }));
    case 'class':
      return ask(ctx, 'class', (val) =>
        readDigits(menuParts(s.options!, 'לכיתה '), val, { min: 1, max: String(s.options!.length).length, wait: 10 })
      );
    case 'all_or_pick':
      return askMenu(ctx, 'all_or_pick', [{ t: 'להזמנת כל הרשימה הקישו 1 לבחירת ספר ספר הקישו 2' }], ['1', '2']);
    case 'optional':
      return nextBook(ctx) as string;
    case 'delivery':
      return afterBooks(ctx) as string;
    case 'name':
      s.nameRec = undefined;
      s.nameText = undefined;
      return afterDelivery(ctx);
    case 'summary':
    case 'empty':
      return askSummary(ctx);
    case 'confirm_student':
      return askMenu(ctx, 'confirm_student', [{ t: 'לאישור הקישו 1 אם הפרטים אינם נכונים הקישו 2' }], ['1', '2']);
    case 'selfreg':
      return askMenu(ctx, 'selfreg', [{ t: 'להרשמה והזמנה הקישו 1 לסיום הקישו 2' }], ['1', '2']);
    case 'resume':
      return askMenu(ctx, 'resume', [{ t: 'לאישור ההזמנה הקישו 1 לבחירת הספרים מחדש הקישו 2' }], ['1', '2']);
    default:
      return askId(ctx);
  }
}

/** ניתוק באמצע – אם כבר נבחרה כיתה ויש ספרים, נשמרת הזמנה "ממתינה לאישור" */
export async function handleHangup(ctx: Ctx): Promise<void> {
  const s = ctx.state;
  if (s.saved || ctx.step === 'done') return;
  const inSelection = ['optional', 'delivery', 'name', 'summary'].includes(ctx.step);
  if (inSelection && s.classId && s.chosen?.length) {
    await save(ctx, 'pending', ['השיחה נותקה לפני אישור ההזמנה', selfRegNote(s)].filter(Boolean).join(' · '));
    ctx.result = 'hangup_saved';
    return;
  }
  ctx.result = ctx.result ?? 'abandoned';
}

export type { Ctx, Settings };
