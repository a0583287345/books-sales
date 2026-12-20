'use client';

import { useState } from 'react';
import { Check } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/components/AuthContext';
import { Button, inputClass } from '@/components/ui';
import { toast } from '@/components/Toaster';
import { dbErrorMessage } from '@/lib/dbErrors';
import { NameRecordingPlayer } from './NameRecordingPlayer';

/**
 * הזמנה מרישום עצמי בקו הטלפוני (תלמיד שלא ברשימה): שומעים את השם שהוקלט, כותבים אותו,
 * ובלחיצה אחת – השם נשמר בכרטיס הלקוח, הסימון "לבדיקה" יורד וההזמנה מאושרת.
 */
export function PhoneSignupReview({
  orderId,
  orderStatus,
  customer,
  onDone,
}: {
  orderId: string;
  orderStatus: string;
  customer: { id: string; first_name: string; last_name: string };
  onDone: () => void;
}) {
  const { hasPermission } = useAuth();
  const unknown = customer.first_name === 'לא ידוע';
  const [first, setFirst] = useState(unknown ? '' : customer.first_name);
  const [last, setLast] = useState(unknown ? '' : customer.last_name.replace('(קו טלפוני)', '').trim());
  const [saving, setSaving] = useState(false);
  const canEditCustomer = hasPermission('customers_edit');
  const canEditOrder = hasPermission('orders_edit');
  const approve = orderStatus === 'pending' && canEditOrder;

  const save = async () => {
    if (!first.trim() || !last.trim()) return toast.error('יש לכתוב שם פרטי ושם משפחה');
    setSaving(true);
    const c = await supabase.from('customers').update({ first_name: first.trim(), last_name: last.trim() }).eq('id', customer.id);
    if (c.error) {
      setSaving(false);
      return toast.error(dbErrorMessage(c.error.message));
    }
    if (canEditOrder) {
      const o = await supabase
        .from('orders')
        .update(approve ? { needs_review: false, status: 'new' } : { needs_review: false })
        .eq('id', orderId);
      if (o.error) {
        setSaving(false);
        return toast.error(dbErrorMessage(o.error.message));
      }
    }
    setSaving(false);
    toast.success(approve ? 'השם נשמר וההזמנה אושרה' : 'השם נשמר');
    onDone();
  };

  return (
    <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 print:hidden">
      <div className="font-medium">לבדיקה: נרשם בקו הטלפוני – תלמיד שלא היה ברשימה</div>
      <p className="mt-0.5 text-xs">לשמוע את השם, לכתוב אותו, ולאשר. אפשר גם לבדוק מול המוסד שהתלמיד באמת לומד שם.</p>
      {unknown && (
        <div className="mt-2">
          <NameRecordingPlayer order={orderId} />
        </div>
      )}
      {canEditCustomer ? (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-xs">שם פרטי</span>
            <input className={`${inputClass} w-40 bg-white`} value={first} onChange={(e) => setFirst(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs">שם משפחה</span>
            <input className={`${inputClass} w-40 bg-white`} value={last} onChange={(e) => setLast(e.target.value)} />
          </label>
          <Button variant="success" onClick={save} loading={saving}>
            <Check className="h-4 w-4" /> {approve ? 'שמירת השם ואישור ההזמנה' : 'שמירת השם'}
          </Button>
        </div>
      ) : (
        <p className="mt-2 text-xs">לעדכון השם צריך הרשאת &quot;עריכת לקוח&quot;.</p>
      )}
    </div>
  );
}
