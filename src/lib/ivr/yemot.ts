// =====================================================================
// ימות המשיח – שלוחת API: בניית תשובות (טקסט) לשרת שלהם.
// התחביר לפי הספרייה yemot-router2 (שמממשת את מודול ה-API שלהם):
//   הודעות: t-טקסט (הקראה), n-מספר, d-ספרות, f-קובץ; כמה הודעות מחוברות בנקודה.
//   בטקסט אסור: . - " ' & |  (ובנוסף = , שמפרידים בפקודת read)
//   read=<הודעות>=<שם>,<לבקש שוב אם קיים>,<מקס ספרות>,<מינ ספרות>,<שניות>,<השמעה>,<חסימת כוכבית>,<חסימת 0>,<החלפת תו>,<ספרות מותרות>,<ניסיונות>,<ריק מותר>,<ערך ריק>,<מקלדת>
//   הקלטה:   read=<הודעות>=<שם>,no,record,<תיקייה>,<שם קובץ>,<בלי תפריט אישור>,<שמירה בניתוק>,<צירוף>,<מינ שניות>,<מקס שניות>
//   דיבור:   read=<הודעות>=<שם>,no,voice,<שפה>,<חסימת הקשה>,<מקס ספרות>,<שקט>,<אורך>,<מנוע הקלטות>
//   כמה פקודות בתשובה אחת – מחוברות ב-&; ניתוק = go_to_folder=hangup
// כל הפרמטרים מהשיחה (ApiCallId, ApiPhone, ApiDID, ...) והערכים שנאספו נשלחים בכל בקשה; בניתוק – hangup=yes.
// =====================================================================

export type Part = { t: string } | { n: number } | { d: string };

/** מנקה טקסט להקראה: מסיר תווים שימות המשיח לא מקבל */
export function cleanText(s: string): string {
  return s
    .replace(/["'״׳]/g, '')
    .replace(/[–—]/g, ' ')
    .replace(/[.\-&|=,:;!?()[\]{}<>/\\*#~_+%@^$`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function messages(parts: Part[]): string {
  return parts
    .map((p) => {
      if ('t' in p) {
        const t = cleanText(p.t);
        return t ? `t-${t}` : '';
      }
      if ('n' in p) return `n-${Math.round(p.n)}`;
      return `d-${p.d.replace(/\D/g, '')}`;
    })
    .filter(Boolean)
    .join('.');
}

/** בקשת הקשה */
export function readDigits(
  parts: Part[],
  name: string,
  opts: { min?: number; max?: number; allowed?: string[]; wait?: number } = {}
): string {
  const ops = [
    name,
    'no',
    opts.max ?? '',
    opts.min ?? 1,
    opts.wait ?? 10,
    'No',
    'yes', // חסימת כוכבית
    'no',
    '',
    opts.allowed ? opts.allowed.join('.') : '',
    '',
    '',
    '',
    '',
  ];
  return `read=${messages(parts)}=${ops.join(',')}`;
}

/** הקלטה (שם התלמיד ברישום עצמי) – הערך שחוזר: נתיב הקובץ */
export function readRecord(parts: Part[], name: string, folder: string, maxSec = 15): string {
  const ops = [name, 'no', 'record', folder, '', '', 'yes', '', 1, maxSec];
  return `read=${messages(parts)}=${ops.join(',')}`;
}

/** זיהוי דיבור (דורש יחידות בחשבון ימות המשיח) – הערך שחוזר: הטקסט שזוהה */
export function readVoice(parts: Part[], name: string): string {
  const ops = [name, 'no', 'voice', 'he-IL', 'no', '', '', '', ''];
  return `read=${messages(parts)}=${ops.join(',')}`;
}

/** השמעה וניתוק */
export function sayAndHangup(parts: Part[]): string {
  const m = messages(parts);
  return m ? `id_list_message=${m}&go_to_folder=hangup` : 'go_to_folder=hangup';
}

/** הודעה לפני פקודה אחרת (read וכו') */
export function prefix(parts: Part[], next: string): string {
  const m = messages(parts);
  return m ? `id_list_message=${m}&${next}` : next;
}
