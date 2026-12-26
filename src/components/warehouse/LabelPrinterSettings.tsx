'use client';

import { useState } from 'react';
import { Field, inputClass } from '@/components/ui';
import { LABEL_MAX, LABEL_MIN, LABEL_SIZES, validLabelSize, type LabelPrinter } from '@/lib/labelPrinter';
import { BagLabel, type Label } from './BagLabel';

const SAMPLE: Label = {
  id: 'sample',
  code: 'S1024-1',
  bag_no: 1,
  bag_count: 2,
  is_partial: false,
  order_number: 1024,
  student_name: 'ישראל ישראלי',
  customer_name: 'ישראלי ישראל',
  inst_name: 'תלמוד תורה לדוגמה',
  class_name: 'ג׳',
  id_number: '000000000',
  delivery_method: 'pickup',
  balance: 85,
  total: 185,
  items: [
    { name: 'חומש שמות', code: 'B1', qty: 1 },
    { name: 'חשבון ג׳ חלק א׳', code: 'B2', qty: 1 },
    { name: 'מחברת', code: 'B3', qty: 5 },
  ],
  // ריבוע במקום QR אמיתי – רק לתצוגה
  qr: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><path fill="#fff" d="M0 0h9v9H0z"/><path d="M0 0h3v3H0zM6 0h3v3H6zM0 6h3v3H0zM4 0h1v2H4zM4 4h2v1H4zM7 4h1v2H7zM4 7h1v2H4zM6 7h2v1H6zM1 4h2v1H1z"/></svg>')}`,
};

/** הגדרת מדפסת המדבקות של המחשב הזה */
export function LabelPrinterSettings({
  printer: p,
  onChange: set,
  preview = true,
}: {
  printer: LabelPrinter;
  onChange: (patch: Partial<LabelPrinter>) => void;
  preview?: boolean;
}) {
  const preset = LABEL_SIZES.some(([w, h]) => w === p.width && h === p.height) ? `${p.width}x${p.height}` : 'custom';

  return (
    <div className="space-y-4 rounded-xl bg-white p-5 shadow-sm">
      <div>
        <h2 className="text-lg font-bold">מדפסת המדבקות</h2>
        <p className="text-sm text-slate-500">ההגדרה נשמרת רק במחשב או בטאבלט הזה. השינוי נשמר מיד.</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {(
          [
            ['a4', 'מדפסת רגילה', 'דף A4 עם 24 מדבקות (3×8)'],
            ['roll', 'מדפסת מדבקות', 'גליל – מדבקה אחת בכל פעם'],
          ] as const
        ).map(([mode, title, hint]) => (
          <label key={mode} className={`flex cursor-pointer items-center gap-3 rounded-xl px-4 py-3 ring-1 ${p.mode === mode ? 'bg-blue-50 ring-blue-400' : 'ring-slate-200'}`}>
            <input type="radio" className="h-5 w-5" checked={p.mode === mode} onChange={() => set({ mode })} />
            <span>
              <span className="block font-semibold">{title}</span>
              <span className="text-sm text-slate-500">{hint}</span>
            </span>
          </label>
        ))}
      </div>

      {p.mode === 'roll' && (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="גודל המדבקה">
              <select
                className={inputClass}
                value={preset}
                onChange={(e) => {
                  const [w, h] = e.target.value.split('x').map(Number);
                  if (w && h) set({ width: w, height: h });
                }}
              >
                {LABEL_SIZES.map(([w, h]) => (
                  <option key={`${w}x${h}`} value={`${w}x${h}`}>
                    רוחב {w} × גובה {h} מ״מ
                  </option>
                ))}
                {preset === 'custom' && <option value="custom">גודל אחר</option>}
              </select>
            </Field>
            <SizeInput key={`w${p.width}`} label="רוחב (מ״מ)" value={p.width} onSave={(width) => set({ width })} />
            <SizeInput key={`h${p.height}`} label="גובה (מ״מ)" value={p.height} onSave={(height) => set({ height })} />
          </div>
          <label className="flex items-center gap-3">
            <input type="checkbox" className="h-5 w-5" checked={p.afterPack} onChange={(e) => set({ afterPack: e.target.checked })} />
            להדפיס מדבקה אוטומטית בסיום אריזה של שקית
          </label>
          <label className="flex items-center gap-3">
            <input type="checkbox" className="h-5 w-5" checked={p.silent} onChange={(e) => set({ silent: e.target.checked })} />
            המחשב הזה מדפיס בלי חלון הדפסה
          </label>
          <details className="rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-700">
            <summary className="cursor-pointer font-medium">איך מדפיסים בלי חלון הדפסה (פעם אחת בכל מחשב)</summary>
            <ol className="mt-2 list-decimal space-y-1 pr-5">
              <li>ב-Windows, הגדרות ← מדפסות: מגדירים את מדפסת המדבקות כברירת מחדל, ובהעדפות ההדפסה שלה את גודל המדבקה.</li>
              <li>מעתיקים את קיצור הדרך של כרום בשולחן העבודה, לוחצים עליו לחיצה ימנית ← מאפיינים.</li>
              <li>
                בסוף השדה ״יעד״ מוסיפים רווח ואז: <code dir="ltr" className="rounded bg-white px-1">--kiosk-printing</code>
              </li>
              <li>סוגרים את כל חלונות כרום, ופותחים רק מקיצור הדרך הזה.</li>
              <li>מסמנים כאן ״המחשב הזה מדפיס בלי חלון הדפסה״.</li>
            </ol>
            <p className="mt-2">במצב הזה כל הדפסה מכרום יוצאת ישר למדפסת המדבקות. דפי A4 מדפיסים מדפדפן אחר, למשל Edge.</p>
          </details>
          {preview && (
            <div>
              <div className="mb-2 text-sm font-medium">כך תיראה המדבקה</div>
              <div className="overflow-x-auto rounded-lg bg-slate-100 p-4">
                <div className="mx-auto w-fit shadow">
                  <BagLabel l={SAMPLE} width={p.width} height={p.height} />
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function SizeInput({ label, value, onSave }: { label: string; value: number; onSave: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  const n = Number(text);
  const ok = validLabelSize(n);
  return (
    <Field label={label} hint={ok ? undefined : `בין ${LABEL_MIN} ל-${LABEL_MAX}`}>
      <input
        className={`${inputClass} ${ok ? '' : 'border-red-400'}`}
        inputMode="decimal"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => (ok ? n !== value && onSave(n) : setText(String(value)))}
      />
    </Field>
  );
}
