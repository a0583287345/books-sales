import { money } from '@/lib/format';
import { DELIVERY_LABELS } from '@/lib/orders';
import type { LabelData } from '@/lib/warehouse';

export type Label = LabelData & { qr: string };

/** מדבקת שקית בכל גודל (מ"מ). הגופן וה-QR גדלים וקטנים עם המדבקה; במדבקה קטנה נשארים רק הפרטים החשובים */
export function BagLabel({ l, width, height }: { l: Label; width: number; height: number }) {
  const tall = height > width * 1.15; // מדבקה עומדת – ה-QR למטה
  const scale = Math.min(Math.max(tall ? Math.min(width / 46, height / 62) : Math.min(width / 70, height / 37), 0.75), 2.4);
  const small = scale < 0.95;
  const pt = (n: number) => `${(n * scale).toFixed(2)}pt`;
  const qr = `${Math.min(19 * scale, height * 0.62, width * 0.42).toFixed(1)}mm`;
  const books = l.items.reduce((s, i) => s + i.qty, 0);
  return (
    <div
      className={`flex overflow-hidden bg-white text-black ${tall ? 'flex-col' : ''}`}
      style={{
        width: `${width}mm`,
        height: `${height}mm`,
        padding: `${Math.min(2.5 * scale, 4)}mm ${Math.min(3 * scale, 5)}mm`,
        gap: '1.5mm',
        fontSize: pt(7.5),
        lineHeight: 1.2,
      }}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="shrink-0 truncate">
          {l.inst_name} · כיתה {l.class_name}
        </div>
        <div className="shrink-0 truncate font-bold" style={{ fontSize: pt(11), lineHeight: 1.15 }}>
          {l.student_name}
        </div>
        {l.id_number && <div className="shrink-0 truncate">ת״ז {l.id_number}</div>}
        <div className="shrink-0 truncate">
          הזמנה <b>{l.order_number}</b> · שקית {l.bag_no}/{l.bag_count}
          {l.is_partial && <b> · חסר</b>}
        </div>
        {!small && <div className="shrink-0 truncate">{DELIVERY_LABELS[l.delivery_method]}</div>}
        {!small && (
          <div className="min-h-0 overflow-hidden" style={{ fontSize: pt(6.5) }}>
            {books} ספרים: {l.items.map((i) => (i.qty > 1 ? `${i.name}×${i.qty}` : i.name)).join(', ')}
          </div>
        )}
        <div className="mt-auto shrink-0 truncate font-bold" style={{ fontSize: pt(9) }}>
          {l.balance <= 0 ? 'שולם ✓' : `לתשלום: ${money(l.balance)}`}
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-center justify-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={l.qr} alt={l.code} style={{ width: qr, height: qr, imageRendering: 'pixelated' }} />
        <div dir="ltr" style={{ fontSize: pt(6.5) }}>{l.code}</div>
      </div>
    </div>
  );
}
