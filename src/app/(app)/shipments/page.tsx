'use client';

import Link from 'next/link';
import { ScanLine } from 'lucide-react';
import { PageGuard } from '@/components/Protect';
import { PickupTab } from '@/components/warehouse/PickupTab';
import { PageHeader } from '@/components/ui';

// =====================================================================
// מסירה ללקוח (משלוחים למוסדות בוטלו – 2026-12-20)
// =====================================================================

export default function PickupPage() {
  return (
    <PageGuard permId="pickups_do">
      <PageHeader title="מסירה ללקוח">
        <Link href="/scan" className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm hover:bg-slate-50">
          <ScanLine className="h-4 w-4" /> סריקה
        </Link>
      </PageHeader>
      <PickupTab />
    </PageGuard>
  );
}
