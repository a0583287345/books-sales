import type { MetadataRoute } from 'next';
import { APP_FULL_NAME, APP_NAME } from '@/lib/brand';

// "הוספה למסך הבית" בטאבלט – שם ואייקון
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: APP_FULL_NAME,
    short_name: APP_NAME,
    start_url: '/',
    display: 'standalone',
    lang: 'he',
    dir: 'rtl',
    background_color: '#f8fafc',
    theme_color: '#1d4ed8',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  };
}
