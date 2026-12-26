'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import QRCode from 'qrcode';
import { ArrowRight, CheckCircle2, Printer, Settings2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { PageGuard } from '@/components/Protect';
import { Button, EmptyState, Spinner } from '@/components/ui';
import { toast } from '@/components/Toaster';
import { dbErrorMessage } from '@/lib/dbErrors';
import { useLabelPrinter } from '@/lib/labelPrinter';
import type { Label } from '@/components/warehouse/BagLabel';
import { LabelPrinterSettings } from '@/components/warehouse/LabelPrinterSettings';
import { A4_PER_SHEET, LabelSheets } from '@/components/warehouse/LabelSheets';
import { bagUrl, readLabelIds, type LabelData } from '@/lib/warehouse';

// =====================================================================
// מדבקות לשקיות. לפי הגדרת המחשב (useLabelPrinter): דף A4 של 3×8 מדבקות, או מדפסת מדבקות – מדבקה אחת לעמוד.
// ?auto=1 – ההדפסה נפתחת מיד (כפתור "הדפסת מדבקה" / סיום אריזה כשיש מדפסת מדבקות).
// =====================================================================

export default function LabelsPage() {
  return (
    <PageGuard permId={['labels_print', 'picking_do']}>
      <Suspense fallback={<Spinner />}>
        <LabelsScreen />
      </Suspense>
    </PageGuard>
  );
}

function LabelsScreen() {
  const params = useSearchParams();
  const router = useRouter();
  const [ids, setIds] = useState<string[] | null>(null);
  const [labels, setLabels] = useState<Label[] | null>(null);
  const [start, setStart] = useState(1);
  const [printer, setPrinter] = useLabelPrinter();
  const [showSettings, setShowSettings] = useState(false);
  const [printed, setPrinted] = useState(false);
  const roll = printer.mode === 'roll';
  const auto = roll && params.get('auto') === '1';

  // המזהים – מהקישור או (להרבה שקיות) מהלשונית; נקרא אחרי הטעינה בדפדפן
  const paramsKey = params.toString();
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sessionStorage זמין רק בדפדפן
    setIds(readLabelIds(new URLSearchParams(paramsKey)));
  }, [paramsKey]);
  const idsKey = (ids ?? []).join(',');

  useEffect(() => {
    const list = idsKey.split(',').filter(Boolean);
    if (!list.length) return;
    let cancelled = false;
    void (async () => {
      const { data, error } = await supabase.rpc('bag_labels', { p_bags: list });
      if (error) {
        toast.error(dbErrorMessage(error.message));
        if (!cancelled) setLabels([]);
        return;
      }
      const rows = (data as unknown as LabelData[]) ?? [];
      const withQr = await Promise.all(
        rows.map(async (r) => ({ ...r, qr: await QRCode.toDataURL(bagUrl(r.code), { margin: 0, width: 320, errorCorrectionLevel: 'M' }) }))
      );
      if (!cancelled) setLabels(withQr);
    })();
    return () => {
      cancelled = true;
    };
  }, [idsKey]);

  const markPrinted = useCallback(
    async (goBack: boolean) => {
      const { error } = await supabase.rpc('mark_labels_printed', { p_bags: idsKey.split(',').filter(Boolean) });
      if (error) return toast.error(dbErrorMessage(error.message));
      toast.success('סומן שהמדבקות הודפסו');
      if (goBack) router.back();
    },
    [idsKey, router]
  );

  // הדפסה מיידית – פעם אחת, אחרי שהמדבקות מוכנות
  const autoDone = useRef(false);
  const ready = !!labels?.length;
  useEffect(() => {
    if (!auto || !ready || autoDone.current) return;
    const timer = setTimeout(() => {
      autoDone.current = true;
      window.print();
      setPrinted(true);
      // בלי חלון הדפסה אין מה לאשר – מסמנים וחוזרים
      if (printer.silent) void markPrinted(true);
    }, 300);
    return () => clearTimeout(timer);
  }, [auto, ready, printer.silent, markPrinted]);

  if (ids === null) return <Spinner />;
  if (!ids.length) return <EmptyState>לא נבחרו שקיות</EmptyState>;
  if (!labels) return <Spinner />;
  if (!labels.length) return <EmptyState>לא נמצאו שקיות להדפסה</EmptyState>;

  const pages = roll ? labels.length : Math.ceil((labels.length + start - 1) / A4_PER_SHEET);
  const print = () => {
    window.print();
    setPrinted(true);
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Button variant="ghost" onClick={() => router.back()}>
          <ArrowRight className="h-4 w-4" /> חזרה
        </Button>
        <span className="text-sm text-slate-600">
          {labels.length} מדבקות · {roll ? `מדפסת מדבקות ${printer.width}×${printer.height} מ״מ` : `${pages} דפי A4`}
        </span>
        {!roll && (
          <label className="flex items-center gap-2 text-sm">
            להתחיל ממדבקה מס׳
            <select className="rounded-lg border border-slate-300 px-2 py-1.5" value={start} onChange={(e) => setStart(Number(e.target.value))}>
              {Array.from({ length: A4_PER_SHEET }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
            <span className="text-xs text-slate-500">(לדף שחלק ממנו כבר נוצל; הספירה מימין לשמאל, שורה אחרי שורה)</span>
          </label>
        )}
        <div className="flex-1" />
        <Button variant="secondary" onClick={() => setShowSettings((v) => !v)}>
          <Settings2 className="h-4 w-4" /> מדפסת וגודל מדבקה
        </Button>
        <Button onClick={print}>
          <Printer className="h-4 w-4" /> הדפסה
        </Button>
        <Button variant="secondary" onClick={() => markPrinted(false)}>
          <CheckCircle2 className="h-4 w-4" /> סימון שהודפסו
        </Button>
      </div>

      {showSettings && (
        <div className="mb-4 max-w-3xl">
          <LabelPrinterSettings printer={printer} onChange={setPrinter} preview={false} />
        </div>
      )}

      {printed && !(auto && printer.silent) && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl bg-blue-50 p-4">
          <span className="flex-1 font-medium">המדבקות יצאו מהמדפסת?</span>
          <Button variant="success" onClick={() => markPrinted(true)} className="px-5 py-3 text-base">
            <CheckCircle2 className="h-5 w-5" /> כן, לסמן ולחזור
          </Button>
          <Button variant="secondary" onClick={print} className="px-5 py-3 text-base">
            <Printer className="h-5 w-5" /> להדפיס שוב
          </Button>
        </div>
      )}

      <p className="mb-3 text-xs text-slate-500">
        בחלון ההדפסה: {roll ? `לבחור את מדפסת המדבקות, גודל נייר ${printer.width}×${printer.height} מ״מ` : 'גודל נייר A4'}, שוליים &quot;ללא&quot;, קנה מידה 100%.
      </p>

      <LabelSheets labels={labels} printer={printer} start={start} />
    </div>
  );
}
