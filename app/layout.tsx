import type { Metadata, Viewport } from 'next';
import { Baloo_Bhaijaan_2, Cairo } from 'next/font/google';
import './globals.css';

const cairo = Cairo({ subsets: ['arabic', 'latin'], weight: ['400', '700', '900'], variable: '--font-cairo' });
const baloo = Baloo_Bhaijaan_2({ subsets: ['arabic', 'latin'], weight: ['500', '700', '800'], variable: '--font-baloo' });

export const metadata: Metadata = {
  title: 'Pronunciation Challenge | تحدي النطق',
  description: '8 صور، كلمات متشابهة، وإيقاع ما يرحم. قل كل كلمة على الإيقاع بدون ما يتلخبط لسانك!',
  openGraph: { title: 'تحدي النطق 🎤', description: 'cat, hat, bat, cat… تقدر تقولها على الإيقاع؟' },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#7c3aed' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl" className={`${cairo.variable} ${baloo.variable}`}>
      <head>
        {/* next/font cannot load this family, so it comes straight from Google Fonts */}
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Color+Emoji&display=swap" crossOrigin="anonymous" />
      </head>
      <body>{children}</body>
    </html>
  );
}
