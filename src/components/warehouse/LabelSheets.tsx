'use client';

import { createPortal } from 'react-dom';
import type { LabelPrinter } from '@/lib/labelPrinter';
import { BagLabel, type Label } from './BagLabel';

export const A4_COLS = 3;
export const A4_ROWS = 8;
export const A4_PER_SHEET = A4_COLS * A4_ROWS;
const A4_W = 70;
const A4_H = 37.125;

/** דפי ההדפסה: מוצגים במסך, ומודפסים מתוך שכבה נפרדת – כדי שבמדפסת מדבקות לא ייצאו מדבקות ריקות */
export function LabelSheets({ labels, printer, start }: { labels: Label[]; printer: LabelPrinter; start: number }) {
  const roll = printer.mode === 'roll';
  const pages = roll ? labels.map((l) => [l]) : a4Pages(labels, start);
  const page = roll ? `${printer.width}mm ${printer.height}mm` : 'A4 portrait';

  const content = pages.map((cells, pi) =>
    roll ? (
      <div key={pi} className="label-page overflow-hidden bg-white shadow" style={{ width: `${printer.width}mm`, height: `${printer.height}mm` }}>
        <BagLabel l={cells[0]!} width={printer.width} height={printer.height} />
      </div>
    ) : (
      <div
        key={pi}
        className="label-page grid overflow-hidden bg-white shadow"
        style={{ width: '210mm', height: '297mm', gridTemplateColumns: `repeat(${A4_COLS}, ${A4_W}mm)`, gridTemplateRows: `repeat(${A4_ROWS}, ${A4_H}mm)` }}
      >
        {Array.from({ length: A4_PER_SHEET }, (_, i) => cells[i] ?? null).map((l, i) => (
          <div key={i} className="overflow-hidden" style={{ outline: '1px dashed #e2e8f0' }}>
            {l && <BagLabel l={l} width={A4_W} height={A4_H} />}
          </div>
        ))}
      </div>
    )
  );

  return (
    <>
      <style>{`
        .label-print-root { display: none; }
        @media print {
          @page { size: ${page}; margin: 0; }
          html, body { display: block !important; height: auto !important; min-height: 0 !important; margin: 0 !important; background: #fff !important; }
          body > *:not(.label-print-root) { display: none !important; }
          .label-print-root { display: block !important; }
          .label-print-root .label-page { box-shadow: none !important; break-after: page; break-inside: avoid; }
          .label-print-root .label-page:last-child { break-after: auto; }
        }
      `}</style>
      <div className="flex flex-wrap justify-center gap-4 overflow-x-auto pb-4">{content}</div>
      {createPortal(<div className="label-print-root" dir="rtl">{content}</div>, document.body)}
    </>
  );
}

function a4Pages(labels: Label[], start: number): (Label | null)[][] {
  // תאים ריקים בתחילת הדף הראשון (מדבקות שכבר נוצלו)
  const cells: (Label | null)[] = [...Array(start - 1).fill(null), ...labels];
  const pages: (Label | null)[][] = [];
  for (let i = 0; i < cells.length; i += A4_PER_SHEET) pages.push(cells.slice(i, i + A4_PER_SHEET));
  return pages;
}
