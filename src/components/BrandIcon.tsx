/** האייקון של המערכת (אותו ציור כמו src/app/icon.svg) */
export function BrandIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="#1d4ed8" />
      <path d="M24 17v-3a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v3" fill="none" stroke="#fff" strokeWidth="4" />
      <path d="M13 31a15 15 0 0 1 15-15h8a15 15 0 0 1 15 15v19a5 5 0 0 1-5 5H18a5 5 0 0 1-5-5z" fill="#fff" />
      <path d="M32 33c-3-2.6-7-3.4-12-3v16c5-.4 9 .4 12 3 3-2.6 7-3.4 12-3V30c-5-.4-9 .4-12 3z" fill="#f59e0b" />
      <path d="M32 33v16" stroke="#fff" strokeWidth="2.5" />
    </svg>
  );
}
