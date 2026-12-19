import {
  BarChart3,
  BookOpen,
  Boxes,
  CalendarRange,
  ClipboardList,
  Home,
  PackageCheck,
  PackageOpen,
  PhoneCall,
  School,
  Settings,
  ShoppingBag,
  ShoppingCart,
  SlidersHorizontal,
  Truck,
  Undo2,
  Users,
  Wallet,
  Warehouse,
  type LucideIcon,
} from 'lucide-react';

// =====================================================================
// המסכים של המערכת (סעיף 19 באפיון). כל מסך קשור להרשאת צפייה:
// מותר → מוצג, חסום → מוצג עם מנעול, מוסתר → לא מופיע בתפריט.
// ready=false → המסך עוד לא נבנה ("בקרוב").
// =====================================================================

export type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  /** הרשאה (אחת מהן מספיקה) */
  perm: string | string[];
  ready: boolean;
};

/** קבוצה מתקפלת בתפריט – מסכים שמשתמשים בהם בהגדרת המערכת ולא ביום-יום */
export type NavGroup = {
  group: string;
  label: string;
  icon: LucideIcon;
  items: NavItem[];
};

export type NavEntry = NavItem | NavGroup;

export const isNavGroup = (e: NavEntry): e is NavGroup => 'group' in e;

export const NAV_ITEMS: NavEntry[] = [
  { href: '/', label: 'מסך ראשי', icon: Home, perm: 'dashboard_view', ready: true },
  { href: '/customers', label: 'לקוחות', icon: Users, perm: 'customers_view', ready: true },
  { href: '/orders', label: 'הזמנות', icon: ShoppingCart, perm: 'orders_view', ready: true },
  { href: '/purchase-orders', label: 'הזמנות רכש', icon: PackageOpen, perm: 'po_view', ready: true },
  { href: '/supplier-returns', label: 'החזרות לספקים', icon: Undo2, perm: ['po_view', 'supplier_payments_manage', 'finance_view'], ready: true },
  { href: '/receiving', label: 'קליטת סחורה', icon: PackageCheck, perm: 'receiving_do', ready: true },
  { href: '/inventory', label: 'מלאי וחוסרים', icon: Warehouse, perm: 'inventory_view', ready: true },
  { href: '/bags', label: 'הכנת שקיות', icon: ShoppingBag, perm: ['picking_do', 'bags_check', 'labels_print'], ready: true },
  { href: '/shipments', label: 'מסירה ומשלוחים', icon: Truck, perm: ['shipments_view', 'pickups_do'], ready: true },
  { href: '/finance', label: 'כספים והוצאות', icon: Wallet, perm: ['finance_view', 'expenses_manage', 'supplier_payments_manage'], ready: true },
  { href: '/reports', label: 'דוחות', icon: BarChart3, perm: 'reports_view', ready: true },
  { href: '/phone-line', label: 'קו טלפוני', icon: PhoneCall, perm: ['ivr_view', 'ivr_settings'], ready: true },
  {
    group: 'setup',
    label: 'הגדרת המערכת',
    icon: SlidersHorizontal,
    items: [
      { href: '/years', label: 'שנות לימודים', icon: CalendarRange, perm: 'years_view', ready: true },
      { href: '/institutions', label: 'מוסדות', icon: School, perm: 'institutions_view', ready: true },
      { href: '/classes', label: 'כיתות ורשימות', icon: ClipboardList, perm: 'classes_view', ready: true },
      { href: '/books', label: 'קטלוג ספרים', icon: BookOpen, perm: 'books_view', ready: true },
      { href: '/suppliers', label: 'ספקים', icon: Boxes, perm: 'suppliers_view', ready: true },
    ],
  },
  {
    href: '/settings',
    label: 'הגדרות והרשאות',
    icon: Settings,
    perm: ['users_manage', 'roles_manage', 'audit_view', 'settings_manage', 'email_settings', 'emails_view'],
    ready: true,
  },
];
