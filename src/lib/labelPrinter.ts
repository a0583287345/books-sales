import { useStoredState } from '@/components/filters';

// =====================================================================
// הגדרת מדפסת המדבקות – נשמרת בכל מחשב/טאבלט בנפרד (לכל תחנה מדפסת אחרת)
// =====================================================================

export type LabelPrinter = {
  /** a4 = דף מדבקות 3×8; roll = מדפסת מדבקות, מדבקה אחת לעמוד */
  mode: 'a4' | 'roll';
  /** מ"מ */
  width: number;
  height: number;
  /** בסיום אריזת שקית – ישר להדפסת המדבקה */
  afterPack: boolean;
  /** המחשב מדפיס בלי חלון (כרום עם kiosk-printing) – מסמנים "הודפס" וחוזרים לבד */
  silent: boolean;
};

export const DEFAULT_LABEL_PRINTER: LabelPrinter = { mode: 'a4', width: 100, height: 50, afterPack: false, silent: false };

export const LABEL_SIZES: [number, number][] = [
  [100, 50],
  [100, 70],
  [100, 100],
  [100, 150],
  [80, 50],
  [70, 40],
  [60, 40],
  [50, 30],
];

export const LABEL_MIN = 25;
export const LABEL_MAX = 210;

export const validLabelSize = (n: number) => Number.isFinite(n) && n >= LABEL_MIN && n <= LABEL_MAX;

export function useLabelPrinter() {
  return useStoredState<LabelPrinter>('label-printer', DEFAULT_LABEL_PRINTER);
}
