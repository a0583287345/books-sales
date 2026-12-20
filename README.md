# מכירת ספרי לימוד (books-sales)

מערכת לניהול מכירת ספרי לימוד למוסדות: מוסדות, כיתות ורשימות ספרים, לקוחות (תלמידים), הזמנות (משרד, קישור להורים,
קו טלפוני בימות המשיח), רכש וקליטה, מלאי, שקיות ומסירה, כספים, מיילים ודוחות. ממשק בעברית, הרשאות לפי תפקיד.

- פרודקשן: https://books-sales.vercel.app (כל push ל-`main` עולה אוטומטית)
- Stack: Next.js 16 + React 19 + TypeScript, Tailwind 4, Supabase (Postgres + RLS), Vercel

## הרצה מקומית
```bash
npm install
cp .env.local.example .env.local   # למלא את הערכים
npm run dev                        # http://localhost:3000
npm run lint && npm run build      # חובה לפני push
```

## תיעוד
- `CLAUDE.md` – מבנה הקוד, מוסכמות וכללי עבודה
- `docs/ROADMAP.md` – החלטות, סטטוס ומה פתוח · `docs/HISTORY.md` – פירוט השלבים שהושלמו
- `docs/SPEC.md`, `docs/SPEC_EMAIL.md` – האפיון · `docs/REQUESTS.md` – בקשות ושינויים
- `supabase/migrations/` – כל השינויים במסד, לפי סדר
