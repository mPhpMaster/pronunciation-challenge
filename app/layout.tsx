import type { Metadata, Viewport } from 'next';
import { Baloo_Bhaijaan_2, Noto_Sans_KR, Readex_Pro } from 'next/font/google';
import './globals.css';

const ui = Readex_Pro({ subsets: ['arabic', 'latin'], weight: ['400', '500', '600'], variable: '--font-ui' });
const kr = Noto_Sans_KR({ subsets: ['latin'], weight: ['400', '500', '700'], variable: '--font-kr', preload: false });
// only for the logo and the big countdown number
const display = Baloo_Bhaijaan_2({ subsets: ['arabic', 'latin'], weight: ['700'], variable: '--font-display' });

export const metadata: Metadata = {
  title: 'Pronunciation Challenge',
  description: '8 صور، كلمات متشابهة، وإيقاع ما يرحم. قل كل كلمة على الإيقاع بدون ما يتلخبط لسانك!',
  openGraph: { title: 'Pronunciation Challenge', description: 'cat, hat, bat, cat… تقدر تقولها على الإيقاع؟' },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#161513' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" dir="ltr" className={`${ui.variable} ${kr.variable} ${display.variable}`}>
      <head>
        {/* next/font cannot load this family, so it comes straight from Google Fonts */}
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Color+Emoji&display=swap" crossOrigin="anonymous" />
      </head>
      <body>{children}</body>
    </html>
  );
}
