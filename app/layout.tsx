import type { Metadata, Viewport } from 'next';
import { Cairo, Inter } from 'next/font/google';
import './globals.css';

const cairo = Cairo({ subsets: ['arabic', 'latin'], weight: ['400', '700', '900'], variable: '--font-cairo' });
const inter = Inter({ subsets: ['latin'], weight: ['700', '900'], variable: '--font-inter' });

export const metadata: Metadata = {
  title: 'تحدي النطق | Pronunciation Challenge',
  description: 'انطق الكلمة قبل ما يخلص الإيقاع! لعبة نطق سريعة بالذكاء الاصطناعي.',
  openGraph: { title: 'تحدي النطق 🎤', description: 'تقدر تنطق Worcestershire قبل ما يخلص الإيقاع؟' },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#07070d' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl" className={`${cairo.variable} ${inter.variable}`}>
      <body>{children}</body>
    </html>
  );
}
