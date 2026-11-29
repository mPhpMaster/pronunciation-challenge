import type { Metadata, Viewport } from 'next';
import { Baloo_Bhaijaan_2, Cairo, Noto_Color_Emoji } from 'next/font/google';
import './globals.css';

const cairo = Cairo({ subsets: ['arabic', 'latin'], weight: ['400', '700', '900'], variable: '--font-cairo' });
const baloo = Baloo_Bhaijaan_2({ subsets: ['arabic', 'latin'], weight: ['500', '700', '800'], variable: '--font-baloo' });
const emoji = Noto_Color_Emoji({ subsets: ['emoji'], weight: '400', variable: '--font-emoji', preload: false });

export const metadata: Metadata = {
  title: 'قلها على الإيقاع | تحدي النطق',
  description: '8 صور، كلمات متشابهة، وإيقاع ما يرحم. قل كل كلمة على الإيقاع بدون ما يتلخبط لسانك!',
  openGraph: { title: 'تحدي النطق 🎤', description: 'cat, hat, bat, cat… تقدر تقولها على الإيقاع؟' },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#7c3aed' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl" className={`${cairo.variable} ${baloo.variable} ${emoji.variable}`}>
      <body>{children}</body>
    </html>
  );
}
