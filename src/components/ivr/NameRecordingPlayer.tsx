'use client';

import { useEffect, useState } from 'react';
import { Loader2, Play } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { toast } from '@/components/Toaster';

/**
 * כפתור השמעה להקלטת שם התלמיד מהקו הטלפוני (רישום עצמי). ההקלטה נמשכת דרך השרת מימות המשיח
 * רק בלחיצה. מזהה: order (במסך ההזמנה) או call (ביומן השיחות).
 */
export function NameRecordingPlayer({ order, call, compact }: { order?: string; call?: number; compact?: boolean }) {
  const [src, setSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => () => void (src && URL.revokeObjectURL(src)), [src]);

  const load = async () => {
    setLoading(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const res = await fetch('/api/ivr/recording', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token ?? ''}` },
        body: JSON.stringify(order ? { order } : { call }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(data.error ?? 'לא ניתן להשמיע את ההקלטה');
        return;
      }
      setSrc(URL.createObjectURL(await res.blob()));
    } catch {
      toast.error('לא ניתן להשמיע את ההקלטה');
    } finally {
      setLoading(false);
    }
  };

  if (src) {
    return <audio src={src} controls autoPlay className={compact ? 'h-8 w-56' : 'h-10 w-full max-w-sm'} />;
  }
  return (
    <button
      type="button"
      onClick={() => void load()}
      disabled={loading}
      className={`inline-flex items-center gap-2 rounded-lg bg-blue-600 font-medium text-white hover:bg-blue-700 disabled:opacity-60 ${compact ? 'px-2.5 py-1 text-xs' : 'px-4 py-2 text-sm'}`}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
      השמעת השם שהוקלט
    </button>
  );
}
