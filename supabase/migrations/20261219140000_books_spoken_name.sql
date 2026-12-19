-- שם הספר להקראה בקו הטלפוני (עם ניקוד, לשיפור ההגייה). ריק = מקריאים את השם הרגיל
alter table public.books add column spoken_name text;
