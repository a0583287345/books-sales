import 'server-only';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { validIsraeliId } from '@/lib/online';
import { prefix, readDigits, readRecord, readVoice, sayAndHangup, type Part } from './yemot';
import { IVR_NUMBER_VARS, IVR_TEXT_DEFAULTS, IVR_TRANSFER_FOLDER, type IvrMode, type IvrTextKey } from './texts';

// =====================================================================
// מנוע השיחה של הקו הטלפוני (שלב ו׳).
// כל בקשה מימות המשיח = צעד אחד: טוענים את מצב השיחה מ-ivr_calls (לפי ApiCallId), מעבדים את ההקשה האחרונה,
// שומרים מצב ומחזירים את הפקודה הבאה. כל ההזמנה נוצרת במסד (ivr_save_order) – אותם כללים כמו בקישור.
// כל הנוסחים וההתנהגות בכל מצב – מ-ivr_settings (מסך "קו טלפוני ← הגדרות"), ברירות מחדל ב-texts.ts.
//
// תלמיד ברשימת המוסד (student_enrollments) → הזמנה "חדשה". ת"ז שלא ברשימה → לפי ההגדרה: רישום עצמי
// ("ממתינה לאישור") / הפנייה למשרד / העברה לטלפון המשרד.
// ניתוק באמצע (אחרי שנבחרה כיתה) → נשמר מה שנבחר כ"ממתינה לאישור"; בשיחה חוזרת אפשר לאשר או לבחור מחדש.
// =====================================================================

type Book = { id: string; name: string; price: number; qty: number };
/** שורה בעריכת הזמנה קיימת: ספר מוזמן (אפשר/אי אפשר לבטל) או ספר מהרשימה שלא הוזמן */
type EditItem = { id: string; name: string; price: number; ordered: boolean; canRemove: boolean };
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
  /** הזמנה קיימת (מצב "לאפשר עריכה") */
  existing?: { id: string; number: number; total: number; items: number; classId: string };
  edit?: { list: EditItem[]; idx: number; add: string[]; remove: string[] };
};

export type Settings = IvrMode & {
  enabled: boolean;
  office_phone: string | null;
  transfer_phone: string | null;
  transfer_synced_phone: string | null;
  texts: Partial<Record<IvrTextKey, string>>;
};

export type Ctx = { step: string; state: CallState; settings: Settings; result?: string; orderId?: string; afterSave?: SaveResult };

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

type Vars = Record<string, string | number | undefined | null>;

/** נוסח (מההגדרות או ברירת המחדל) → חלקי הקראה; שדות מספריים מוקראים כמספר/ספרות/סכום */
function say(ctx: Ctx, key: IvrTextKey, vars: Vars = {}): Part[] {
  const tpl = ctx.settings.texts?.[key]?.trim() || IVR_TEXT_DEFAULTS[key];
  const parts: Part[] = [];
  let buf = '';
  // נקודה / פסיק / סימן שאלה בנוסח = הפסקה קצרה בהקראה (הודעה נפרדת)
  const flush = () => {
    for (const piece of buf.split(/[.,!?:;]/)) if (piece.trim()) parts.push({ t: piece });
    buf = '';
  };
  for (const piece of tpl.split(/(\{[^}]+\})/)) {
    const m = piece.match(/^\{([^}]+)\}$/);
    if (!m) {
      buf += piece;
      continue;
    }
    const name = m[1].trim();
    const v = vars[name];
    const kind = IVR_NUMBER_VARS[name];
    if (v === undefined || v === null || v === '') continue;
    if (!kind) {
      buf += String(v);
      continue;
    }
    flush();
    if (kind === 'd') parts.push({ d: String(v) });
    else if (kind === 'n') parts.push({ n: Number(v) });
    else parts.push(...money(Number(v)));
  }
  flush();
  return parts;
}

function officeParts(ctx: Ctx): Part[] {
  return ctx.settings.office_phone ? say(ctx, 'office', { טלפון_משרד: ctx.settings.office_phone }) : say(ctx, 'office_no_phone');
}

/** אפשר להעביר שיחה רק אם הוגדר מספר והוא עודכן בשלוחת ההעברה בימות המשיח */
function canTransfer(ctx: Ctx): boolean {
  const p = ctx.settings.transfer_phone?.replace(/\D/g, '');
  return !!p && p === ctx.settings.transfer_synced_phone?.replace(/\D/g, '');
}

function transfer(ctx: Ctx, before: Part[], result: string): string {
  ctx.step = 'done';
  ctx.result = ctx.result ?? `${result}_transfer`;
  ctx.state.val = undefined;
  return prefix([...before, ...say(ctx, 'transfer')], `go_to_folder=${IVR_TRANSFER_FOLDER}`);
}

/** סיום עם הפנייה למשרד – או העברה, אם ההגדרה היא העברה ויש מספר */
function toOffice(ctx: Ctx, before: Part[], result: string, mode: 'say' | 'transfer' = 'say'): string {
  if (mode === 'transfer' && canTransfer(ctx)) return transfer(ctx, before, result);
  return bye(ctx, [...before, ...officeParts(ctx), ...say(ctx, 'bye')], result);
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

/** קלט לא תקין – שואלים שוב עד מספר הניסיונות שבהגדרות */
function retry(ctx: Ctx, again: () => string, msg: IvrTextKey = 'invalid_choice'): string {
  ctx.state.tries += 1;
  if (ctx.state.tries >= Math.max(ctx.settings.max_tries || 3, 1)) {
    return toOffice(ctx, say(ctx, 'too_many_tries'), 'invalid', ctx.settings.help_mode);
  }
  return prefix(say(ctx, msg), again());
}

// ---------- שלבים ----------
function askId(ctx: Ctx, before: Part[] = []): string {
  return ask(ctx, 'id', (val) => prefix(before, readDigits(say(ctx, 'ask_id'), val, { min: 5, max: 9, wait: 15 })));
}

const studentVars = (s: CallState): Vars => ({ תלמיד: s.studentName, מוסד: s.instName, כיתה: s.className });

async function onId(ctx: Ctx, input: string): Promise<string> {
  const s = ctx.state;
  if (!validIsraeliId(input)) return retry(ctx, () => askId(ctx), 'bad_id');
  s.tries = 0;
  s.idn = input.replace(/\D/g, '').padStart(9, '0');
  const { data, error } = await supabaseAdmin.rpc('ivr_identify', { p_id_number: s.idn });
  if (error || !data) throw new Error(error?.message ?? 'identify failed');
  const r = data as unknown as {
    year_id: string | null;
    customer: { id: string; first_name: string; last_name: string; email: string | null } | null;
    enrollment: { iy_id: string; inst_name: string; class_id: string | null; class_name: string | null; state: string; sale_day: string | null } | null;
    orders: { id: string; number: number; status: string; source: string; total: number; items: number; has_bags: boolean; class_id: string; iy_id: string }[];
  };
  if (!r.year_id) return toOffice(ctx, say(ctx, 'closed'), 'closed');
  s.customerId = r.customer?.id ?? null;
  s.studentName = r.customer ? `${r.customer.first_name} ${r.customer.last_name}` : undefined;
  s.email = r.customer?.email ?? null;

  // הזמנה קיימת בשנה הנוכחית
  const pendingPhone = r.orders.find((o) => o.status === 'pending' && o.source === 'phone' && !o.has_bags);
  const other = r.orders.find((o) => o !== pendingPhone);
  if (other) {
    if (ctx.settings.existing_mode === 'edit') return startExisting(ctx, other);
    return toOffice(
      ctx,
      say(ctx, 'existing', { תלמיד: s.studentName, מספר_הזמנה: other.number, סכום: Number(other.total) }),
      'existing',
      ctx.settings.existing_mode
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
      return toOffice(ctx, say(ctx, e.state === 'not_open' ? 'sale_not_open' : 'sale_closed', { מוסד: e.inst_name }), 'closed');
    }
  }

  if (pendingPhone) {
    s.pendingOrder = { id: pendingPhone.id, number: pendingPhone.number, total: Number(pendingPhone.total), items: pendingPhone.items };
    return askResume(ctx);
  }

  if (e) {
    if (ctx.settings.confirm_details) return askMenu(ctx, 'confirm_student', say(ctx, 'confirm_student', studentVars(s)), ['1', '2']);
    return startSelection(ctx, say(ctx, 'welcome_student', studentVars(s)));
  }

  // לא ברשימת התלמידים
  if (ctx.settings.unknown_mode === 'transfer' && canTransfer(ctx)) return transfer(ctx, say(ctx, 'not_found_office'), 'not_found');
  if (ctx.settings.unknown_mode !== 'selfreg') return toOffice(ctx, say(ctx, 'not_found_office'), 'not_found');
  return askMenu(ctx, 'selfreg', say(ctx, 'not_found'), ['1', '2']);
}

// ---------- הזמנה קיימת: שמיעה / עריכה ברשימה רציפה / ביטול → בקשת שינוי למשרד ----------
async function startExisting(
  ctx: Ctx,
  o: { id: string; number: number; status: string; total: number; items: number; class_id: string; iy_id: string }
): Promise<string> {
  const s = ctx.state;
  const { data: state } = await supabaseAdmin.rpc('ivr_iy_state', { p_iy: o.iy_id });
  const existingParts = say(ctx, 'existing', { תלמיד: s.studentName, מספר_הזמנה: o.number, סכום: Number(o.total) });
  if (o.status === 'delivered' || state !== 'ok') return toOffice(ctx, [...existingParts, ...say(ctx, 'existing_locked')], 'existing');
  s.existing = { id: o.id, number: o.number, total: Number(o.total), items: o.items, classId: o.class_id };
  return askExistingMenu(ctx);
}

function askExistingMenu(ctx: Ctx, before: Part[] = []): string {
  const e = ctx.state.existing!;
  return askMenu(
    ctx,
    'existing_menu',
    say(ctx, 'existing_menu', { תלמיד: ctx.state.studentName, מספר_הזמנה: e.number, מספר_ספרים: e.items, סכום: e.total }),
    ['1', '2', '3', '9'],
    before
  );
}

async function orderItems(orderId: string) {
  const { data, error } = await supabaseAdmin.rpc('ivr_order_items', { p_order: orderId });
  if (error) throw new Error(error.message);
  return (data ?? []) as { book_id: string; name: string; price: number; can_remove: boolean; reason: string | null }[];
}

async function startEdit(ctx: Ctx): Promise<string> {
  const s = ctx.state;
  const e = s.existing!;
  const [items, { data: cls }] = await Promise.all([orderItems(e.id), supabaseAdmin.rpc('ivr_class_books', { p_class: e.classId })]);
  const classRows = (cls ?? []) as { book_id: string; name: string; price: number; qty: number }[];
  const { data: spoken } = classRows.length
    ? await supabaseAdmin.from('books').select('id, spoken_name').in('id', classRows.map((b) => b.book_id))
    : { data: [] };
  const sayName = new Map((spoken ?? []).map((x) => [x.id, x.spoken_name]));
  const ordered = new Map(items.map((i) => [i.book_id, i]));
  // לפי סדר רשימת הכיתה; ספר מוזמן שכבר לא ברשימה – בסוף
  const list: EditItem[] = classRows.map((b) => {
    const oi = ordered.get(b.book_id);
    return oi
      ? { id: b.book_id, name: oi.name, price: Number(oi.price), ordered: true, canRemove: oi.can_remove }
      : { id: b.book_id, name: sayName.get(b.book_id)?.trim() || b.name, price: Number(b.price) * b.qty, ordered: false, canRemove: false };
  });
  for (const oi of items)
    if (!classRows.some((b) => b.book_id === oi.book_id))
      list.push({ id: oi.book_id, name: oi.name, price: Number(oi.price), ordered: true, canRemove: oi.can_remove });
  s.edit = { list, idx: 0, add: [], remove: [] };
  s.tries = 0;
  return nextEditItem(ctx, say(ctx, 'edit_intro'));
}

function nextEditItem(ctx: Ctx, before: Part[] = []): string {
  const ed = ctx.state.edit!;
  const parts = [...before];
  // ספר מוזמן שאי אפשר לבטל – רק מקריאים וממשיכים
  while (ed.idx < ed.list.length && ed.list[ed.idx].ordered && !ed.list[ed.idx].canRemove) {
    parts.push(...say(ctx, 'edit_item_locked', { ספר: ed.list[ed.idx].name }));
    ed.idx += 1;
  }
  if (ed.idx >= ed.list.length) return editSummary(ctx, parts);
  const it = ed.list[ed.idx];
  return it.ordered
    ? askMenu(ctx, 'edit_item', say(ctx, 'edit_item_ordered', { ספר: it.name, מחיר: it.price }), ['1', '2'], parts)
    : askMenu(ctx, 'edit_item', say(ctx, 'edit_item_new', { ספר: it.name, מחיר: it.price }), ['2', '3'], parts);
}

function editSummary(ctx: Ctx, before: Part[] = []): string {
  const s = ctx.state;
  const ed = s.edit!;
  if (!ed.add.length && !ed.remove.length) return askExistingMenu(ctx, [...before, ...say(ctx, 'edit_no_changes')]);
  const price = (id: string) => ed.list.find((x) => x.id === id)?.price ?? 0;
  const total = s.existing!.total + ed.add.reduce((x, id) => x + price(id), 0) - ed.remove.reduce((x, id) => x + price(id), 0);
  return askMenu(
    ctx,
    'edit_summary',
    say(ctx, 'edit_summary', { הוספות: ed.add.length, ביטולים: ed.remove.length, סכום: Math.max(total, 0) }),
    ['1', '2', '9'],
    before
  );
}

async function sendChange(ctx: Ctx, cancel: boolean): Promise<string> {
  const s = ctx.state;
  const e = s.existing!;
  const { data, error } = await supabaseAdmin.rpc('ivr_request_change', {
    p_order: e.id,
    p_customer: s.customerId!,
    p_add: cancel ? [] : s.edit?.add ?? [],
    p_remove: cancel ? [] : s.edit?.remove ?? [],
    p_cancel: cancel,
  });
  if (error) throw new Error(error.message);
  const r = data as unknown as { ok: boolean; reason?: string };
  ctx.orderId = e.id;
  if (r.ok) return bye(ctx, say(ctx, cancel ? 'cancel_sent' : 'edit_sent'), cancel ? 'cancel_requested' : 'change_requested');
  if (r.reason === 'cannot_cancel') return toOffice(ctx, say(ctx, 'cannot_cancel'), 'existing', ctx.settings.help_mode);
  if (r.reason === 'locked') return toOffice(ctx, say(ctx, 'existing_locked'), 'existing', ctx.settings.help_mode);
  return toOffice(ctx, say(ctx, 'error'), 'error', ctx.settings.help_mode);
}

function askResume(ctx: Ctx): string {
  const p = ctx.state.pendingOrder!;
  return askMenu(ctx, 'resume', say(ctx, 'resume', { מספר_הזמנה: p.number, מספר_ספרים: p.items, סכום: p.total }), ['1', '2']);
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
  if (!list.length) return toOffice(ctx, [...before, ...say(ctx, 'no_open_institutions')], 'closed');
  ctx.state.options = list.map((x) => ({ id: x.iy_id, label: x.name }));
  if (list.length <= 9) {
    return askMenu(ctx, 'inst', menuParts(ctx.state.options, 'ל'), list.map((_, i) => String(i + 1)), [...before, ...say(ctx, 'choose_institution')]);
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
  if (!list.length) return toOffice(ctx, [...before, ...say(ctx, 'no_books')], 'closed');
  if (list.length === 1) {
    s.classId = list[0].id;
    s.className = list[0].name;
    return startBooks(ctx, before);
  }
  s.options = list.map((c) => ({ id: c.id, label: c.name }));
  return askClassMenu(ctx, [...before, ...say(ctx, 'choose_class')]);
}

function askClassMenu(ctx: Ctx, before: Part[] = []): string {
  const opts = ctx.state.options!;
  return ask(ctx, 'class', (val) => prefix(before, readDigits(menuParts(opts, 'לכיתה '), val, { min: 1, max: String(opts.length).length, wait: 10 })));
}

async function startBooks(ctx: Ctx, before: Part[] = []): Promise<string> {
  const s = ctx.state;
  const { data } = await supabaseAdmin.rpc('ivr_class_books', { p_class: s.classId! });
  const rows = (data ?? []) as { book_id: string; name: string; price: number; qty: number }[];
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
  }));
  if (!books.length) return toOffice(ctx, [...before, ...say(ctx, 'no_books')], 'closed');
  s.books = books;
  s.chosen = [];
  s.optIdx = 0;
  // ישר ספר ספר: כל ספר מוקרא, 1 = להזמנה, 2 = הספר הבא
  return nextBook(ctx, [...before, ...say(ctx, 'books_intro')]);
}

function nextBook(ctx: Ctx, before: Part[] = []): string {
  const s = ctx.state;
  const books = s.books!;
  if (s.optIdx! >= books.length) return afterBooks(ctx, before);
  const bk = books[s.optIdx!];
  return askMenu(ctx, 'optional', say(ctx, 'book_item', { ספר: bk.name, מחיר: bk.price }), ['1', '2'], before);
}

function afterBooks(ctx: Ctx, before: Part[] = []): string {
  const s = ctx.state;
  if (s.saleDay && ctx.settings.ask_delivery) return askMenu(ctx, 'delivery', say(ctx, 'delivery'), ['1', '2'], before);
  s.delivery = 'pickup';
  return afterDelivery(ctx, before);
}

function afterDelivery(ctx: Ctx, before: Part[] = []): string {
  const s = ctx.state;
  if (isPlaceholder(s) && !s.nameText && !s.nameRec) {
    const q = say(ctx, 'ask_name');
    if (ctx.settings.name_by_voice) return ask(ctx, 'name', (val) => prefix(before, readVoice(q, val)));
    return ask(ctx, 'name', (val) => prefix(before, readRecord(q, val, NAME_FOLDER, 15)));
  }
  return askSummary(ctx, before);
}

function askSummary(ctx: Ctx, before: Part[] = []): string {
  const s = ctx.state;
  const chosen = s.books!.filter((b) => s.chosen!.includes(b.id));
  if (!chosen.length) return askMenu(ctx, 'empty', say(ctx, 'nothing_chosen'), ['1', '2'], before);
  const total = chosen.reduce((x, b) => x + b.price, 0);
  return askMenu(
    ctx,
    'summary',
    say(ctx, 'summary', {
      מספר_ספרים: chosen.length,
      סכום: total,
      מסירה: s.delivery === 'institution_day' ? 'קבלה ביום המכירה במוסד' : 'איסוף עצמי',
    }),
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
  const parts = say(ctx, status === 'new' ? 'saved_new' : 'saved_pending', { מספר_הזמנה: r.number, סכום: Number(r.total) });
  return bye(ctx, parts, status === 'new' ? 'ordered' : 'pending');
}

// ---------- נקודת הכניסה ----------
export async function handleStep(ctx: Ctx, input: string | undefined): Promise<string> {
  const s = ctx.state;
  if (ctx.step === 'start') {
    if (!ctx.settings.enabled) return toOffice(ctx, say(ctx, 'closed'), 'closed');
    return askId(ctx, say(ctx, 'greeting'));
  }
  if (input === undefined || input === '' || input === 'None') {
    // לא הוקש כלום – שואלים שוב את אותה שאלה
    return retry(ctx, () => repeat(ctx), 'no_input');
  }
  const pick = (opts: Opt[] | undefined) => {
    const i = Number(input) - 1;
    return opts && Number.isInteger(i) && i >= 0 && i < opts.length ? opts[i] : null;
  };

  // תפריטי 1/2 – רק 1 או 2
  if (['confirm_student', 'selfreg', 'resume', 'optional', 'delivery', 'empty', 'summary'].includes(ctx.step) && input !== '1' && input !== '2') {
    return retry(ctx, () => repeat(ctx));
  }

  switch (ctx.step) {
    case 'id':
      return onId(ctx, input);
    case 'existing_menu': {
      s.tries = 0;
      if (input === '1') {
        const items = await orderItems(s.existing!.id);
        const parts: Part[] = say(ctx, 'order_items_intro');
        for (const it of items) parts.push({ t: it.name }, ...money(Number(it.price)));
        parts.push(...say(ctx, 'order_total', { סכום: s.existing!.total }));
        return askExistingMenu(ctx, parts);
      }
      if (input === '2') return startEdit(ctx);
      if (input === '3') return askMenu(ctx, 'cancel_confirm', say(ctx, 'cancel_confirm'), ['1', '2']);
      if (input === '9') return bye(ctx, say(ctx, 'bye'), 'existing');
      return retry(ctx, () => repeat(ctx));
    }
    case 'cancel_confirm':
      if (input === '1') return sendChange(ctx, true);
      if (input === '2') return askExistingMenu(ctx);
      return retry(ctx, () => repeat(ctx));
    case 'edit_item': {
      const ed = s.edit!;
      const it = ed.list[ed.idx];
      const ok = it.ordered ? input === '1' || input === '2' : input === '2' || input === '3';
      if (!ok) return retry(ctx, () => repeat(ctx));
      let note: Part[] = [];
      if (it.ordered && input === '1') {
        ed.remove.push(it.id);
        note = say(ctx, 'edit_removed');
      } else if (!it.ordered && input === '3') {
        ed.add.push(it.id);
        note = say(ctx, 'book_added');
      }
      ed.idx += 1;
      s.tries = 0;
      return nextEditItem(ctx, note);
    }
    case 'edit_summary':
      if (input === '1') return sendChange(ctx, false);
      if (input === '2') return startEdit(ctx);
      if (input === '9') return bye(ctx, say(ctx, 'bye'), 'existing');
      return retry(ctx, () => repeat(ctx));
    case 'confirm_student':
      if (input === '2') return toOffice(ctx, say(ctx, 'wrong_details'), 'wrong_details', ctx.settings.help_mode);
      s.tries = 0;
      return startSelection(ctx);
    case 'selfreg':
      if (input === '2') return bye(ctx, say(ctx, 'bye'), 'not_found');
      s.tries = 0;
      return startSelection(ctx);
    case 'resume': {
      const p = s.pendingOrder!;
      if (input === '1') {
        ctx.orderId = p.id;
        if (s.enrolled) {
          const { error } = await supabaseAdmin.rpc('ivr_confirm_order', { p_order: p.id, p_customer: s.customerId! });
          if (error) throw new Error(error.message);
          return bye(ctx, say(ctx, 'resume_confirmed', { מספר_הזמנה: p.number }), 'ordered');
        }
        return bye(ctx, say(ctx, 'resume_pending'), 'pending');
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
      if (!o) return retry(ctx, () => repeat(ctx));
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
    case 'optional': {
      const b = s.books![s.optIdx!];
      if (input === '1' && !s.chosen!.includes(b.id)) s.chosen!.push(b.id);
      s.optIdx! += 1;
      s.tries = 0;
      return nextBook(ctx, input === '1' ? say(ctx, 'book_added') : []);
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
      return bye(ctx, say(ctx, 'not_saved'), 'abandoned');
    case 'summary':
      if (input === '2') {
        s.tries = 0;
        return startBooks(ctx);
      }
      return onConfirm(ctx);
    default:
      return bye(ctx, say(ctx, 'bye'), 'abandoned');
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
      return askClassMenu(ctx);
    case 'optional':
      return nextBook(ctx);
    case 'delivery':
      return afterBooks(ctx);
    case 'name':
      s.nameRec = undefined;
      s.nameText = undefined;
      return afterDelivery(ctx);
    case 'summary':
    case 'empty':
      return askSummary(ctx);
    case 'confirm_student':
      return askMenu(ctx, 'confirm_student', say(ctx, 'confirm_student', studentVars(s)), ['1', '2']);
    case 'selfreg':
      return askMenu(ctx, 'selfreg', say(ctx, 'not_found'), ['1', '2']);
    case 'resume':
      return askResume(ctx);
    case 'existing_menu':
      return askExistingMenu(ctx);
    case 'cancel_confirm':
      return askMenu(ctx, 'cancel_confirm', say(ctx, 'cancel_confirm'), ['1', '2']);
    case 'edit_item':
      return nextEditItem(ctx);
    case 'edit_summary':
      return editSummary(ctx);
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
