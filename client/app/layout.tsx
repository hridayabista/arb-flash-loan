// client/app/layout.tsx
import type { Metadata } from 'next';
import './globals.css';
import Sidebar from '@/components/sidebar';
import Navbar from '@/components/navbar';

export const metadata: Metadata = {
  title: 'Flash MEV Dashboard',
  description: 'Arbitrum flash-loan arbitrage control panel',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark h-full">
      {/* Keep page scroll locked; scrolling happens inside <main> */}
      <body className="h-full overflow-hidden">
        {/* Full-height grid shell */}
        <div className="grid h-screen min-h-0 grid-cols-1 md:grid-cols-[260px_1fr] lg:grid-cols-[280px_1fr]">
          {/* Sticky, full-height sidebar (hidden on small screens if you want) */}
          <aside className="relative hidden md:block">
            <Sidebar />
          </aside>

          {/* Right column: sticky navbar + scrollable main */}
          <div className="flex min-w-0 min-h-0 flex-col">
            <Navbar />
            <main className="flex-1 min-h-0 overflow-y-auto px-4 md:px-6 py-6">
              {children}
            </main>
          </div>
        </div>
      </body>
    </html>
  );
}
