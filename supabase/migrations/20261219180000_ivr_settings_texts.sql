-- קו טלפוני – הגדרות ונוסחים מהמסך (2026-12-19). רק הוספת עמודות.
alter table public.ivr_settings
  add column texts jsonb not null default '{}'::jsonb,               -- נוסחי ההקראה (מפתח ← טקסט); חסר = נוסח ברירת המחדל
  add column unknown_mode text not null default 'selfreg'            -- ת"ז לא ברשימה: רישום עצמי / הודעה ופנייה למשרד / העברה למשרד
    check (unknown_mode in ('selfreg', 'office', 'transfer')),
  add column existing_mode text not null default 'say'               -- יש הזמנה קיימת: הקראה וסיום / העברה למשרד
    check (existing_mode in ('say', 'transfer')),
  add column help_mode text not null default 'say'                   -- פרטים לא נכונים / יותר מדי טעויות: הודעה / העברה למשרד
    check (help_mode in ('say', 'transfer')),
  add column confirm_details boolean not null default true,          -- לשאול "לאישור הפרטים הקישו 1"
  add column ask_delivery boolean not null default true,             -- לשאול על אופן המסירה (כשיש יום מכירה)
  add column max_tries integer not null default 3 check (max_tries between 1 and 5),
  add column transfer_phone text,                                    -- המספר שאליו מעבירים שיחה
  add column transfer_synced_phone text,                             -- המספר שעודכן בפועל בשלוחת ההעברה בימות המשיח
  add column transfer_synced_at timestamptz;
