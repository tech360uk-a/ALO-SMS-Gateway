import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'ALO Labs · Gateway',
  description: 'ALO Labs — Intelligence. Engineered. Standalone SMS/OTP Gateway portal and Super Admin.',
};

const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem('alo-theme');if(t!=='light'&&t!=='dark'){t='dark';}document.documentElement.setAttribute('data-theme',t);}catch(e){document.documentElement.setAttribute('data-theme','dark');}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
