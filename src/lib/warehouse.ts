import { supabase } from '@/lib/supabase';

// =====================================================================
// מחסן: שקיות ומסירה ללקוח
// =====================================================================

export type BagStatus = 'picking' | 'picked' | 'checked' | 'ready' | 'delivered' | 'cancelled';

export const BAG_STATUS_LABELS: Record<BagStatus, string> = {
  picking: 'בליקוט',
  picked: 'ממתינה לאיסוף', // ישן – היום סיום אריזה = ready
  checked: 'ממתינה לאיסוף', // ישן
  ready: 'ממתינה לאיסוף',
  delivered: 'נמסרה',
  cancelled: 'פורקה',
};

export const BAG_STATUS_STYLES: Record<BagStatus, string> = {
  picking: 'bg-amber-100 text-amber-800',
  picked: 'bg-teal-100 text-teal-800',
  checked: 'bg-teal-100 text-teal-800',
  ready: 'bg-teal-100 text-teal-800',
  delivered: 'bg-emerald-100 text-emerald-800',
  cancelled: 'bg-slate-200 text-slate-500 line-through',
};

export type PackItem = {
  id: string;
  book_id: string;
  book_name: string;
  book_code: string;
  qty: number;
  unit_price: number;
  packed: number;
  delivered: number;
  /** פנוי לאריזה במלאי (מלאי − ארוז בשקיות שלא נמסרו, כל המוסדות) */
  available: number;
};

export type PackBag = {
  id: string;
  bag_no: number;
  code: string;
  status: BagStatus;
  is_partial: boolean;
  delivery_id: string | null;
  notes: string | null;
  picked_by_name: string | null;
  checked_by_name: string | null;
  delivered_at: string | null;
  received_by: string | null;
  delivered_by_name: string | null;
  label_printed_at: string | null;
  items: { order_item_id: string; qty: number }[];
};

export type PackDetails = {
  order: {
    id: string;
    number: number;
    status: string;
    delivery_method: 'pickup' | 'institution_day';
    student_name: string;
    customer_name: string;
    customer_phone: string | null;
    id_number: string | null;
    institution_year_id: string;
    inst_name: string;
    class_name: string;
    subtotal: number;
    discount: number;
    total: number;
    paid_amount: number;
    balance: number;
    notes: string | null;
    year_name: string;
    sale_day_date: string | null;
  };
  items: PackItem[];
  bags: PackBag[];
};

export async function fetchPackDetails(orderId: string): Promise<PackDetails | null> {
  const { data } = await supabase.rpc('order_pack_details', { p_order: orderId });
  return (data as unknown as PackDetails) ?? null;
}

/** קישור ה-QR של שקית – נפתח גם במצלמה רגילה */
export function bagUrl(code: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://books-sales.vercel.app';
  return `${origin}/b/${encodeURIComponent(code)}`;
}

const LABELS_BATCH_KEY = 'labels-batch';

/** מעבר למסך המדבקות. הרבה שקיות → הרשימה נשמרת בלשונית (קישור עם מאות מזהים ארוך מדי) */
export function openLabels(router: { push: (url: string) => void }, ids: string[]) {
  // auto – במדפסת מדבקות ההדפסה נפתחת מיד
  if (ids.length <= 30) return router.push(`/bags/labels?auto=1&ids=${ids.join(',')}`);
  try {
    sessionStorage.setItem(LABELS_BATCH_KEY, ids.join(','));
    router.push('/bags/labels?auto=1&batch=1');
  } catch {
    router.push(`/bags/labels?auto=1&ids=${ids.join(',')}`);
  }
}

/** המזהים שהועברו למסך המדבקות */
export function readLabelIds(params: URLSearchParams): string[] {
  if (params.get('batch')) {
    try {
      return (sessionStorage.getItem(LABELS_BATCH_KEY) ?? '').split(',').filter(Boolean);
    } catch {
      return [];
    }
  }
  return (params.get('ids') ?? '').split(',').filter(Boolean);
}

export type LabelData = {
  id: string;
  code: string;
  bag_no: number;
  bag_count: number;
  is_partial: boolean;
  order_number: number;
  student_name: string;
  customer_name: string;
  inst_name: string;
  class_name: string;
  id_number: string | null;
  delivery_method: 'pickup' | 'institution_day';
  balance: number;
  total: number;
  items: { name: string; code: string; qty: number }[];
};
