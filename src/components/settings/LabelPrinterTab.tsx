'use client';

import { useLabelPrinter } from '@/lib/labelPrinter';
import { LabelPrinterSettings } from '@/components/warehouse/LabelPrinterSettings';

/** לשונית "מדבקות" בהגדרות */
export function LabelPrinterTab() {
  const [printer, setPrinter] = useLabelPrinter();
  return (
    <div className="max-w-3xl">
      <LabelPrinterSettings printer={printer} onChange={setPrinter} />
    </div>
  );
}
