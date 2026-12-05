import type { Metadata, Viewport } from 'next';
import { Baloo_Bhaijaan_2, Readex_Pro } from 'next/font/google';
import './globals.css';

const ui = Readex_Pro({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--font-ui' });
// only for the logo and the big countdown number
const display = Baloo_Bhaijaan_2({ subsets: ['latin'], weight: ['700'], variable: '--font-display' });

export const metadata: Metadata = {
  title: 'Pronunciation Challenge',
  description: '8 pictures, words that sound alike, and a beat that never waits. Say each word on the beat without twisting your tongue.',
  openGraph: { title: 'Pronunciation Challenge', description: 'cat, hat, bat, cat… can you say it on the beat?' },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#161513' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" dir="ltr" className={`${ui.variable} ${display.variable}`}>
      <head>
        {/* next/font cannot load this family, so it comes straight from Google Fonts */}
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Color+Emoji&display=swap" crossOrigin="anonymous" />
      </head>
      <body>{children}</body>
    </html>
  );
}
