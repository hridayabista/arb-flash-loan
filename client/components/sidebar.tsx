'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
    LayoutDashboard, PlayCircle, Activity, Rocket, Coins,
    ListChecks, Settings
} from 'lucide-react';
import { cx } from './glass';

const nav = [
    { href: '/', label: 'Dashboard', icon: LayoutDashboard },
    { href: '/bot', label: 'Smart Bot', icon: PlayCircle },
    { href: '/scanner', label: 'Scanner', icon: Activity },
    { href: '/discovery', label: 'Discovery', icon: Rocket }, // ⬅️ NEW
    { href: '/tokens', label: 'Tokens', icon: Coins },
    { href: '/executions', label: 'Executions', icon: ListChecks },
    { href: '/settings', label: 'Settings', icon: Settings },
];

export default function Sidebar() {
    const pathname = usePathname();

    return (
        /* Sticky column that fills the viewport height */
        <aside className="hidden md:block h-screen sticky top-0 left-0">
            {/* ONE full-height glass container so the panel stretches vertically */}
            <div className="glass h-full w-[260px] lg:w-[280px] flex flex-col border-white/10 px-3 py-4">

                {/* Brand */}
                <div className="px-3 py-2 rounded-xl bg-white/5 border border-white/10">
                    <div className="font-semibold">Flash MEV</div>
                    <div className="text-xs text-white/60">Arbitrum · v1</div>
                </div>

                {/* Nav list grows to fill, keeps full height look */}
                <nav className="flex-1 overflow-y-auto mt-3 rounded-2xl border border-white/10 bg-white/5">
                    <ul className="py-2">
                        {nav.map(item => {
                            const Icon = item.icon;
                            const active =
                                pathname === item.href ||
                                (item.href !== '/' && pathname?.startsWith(item.href));
                            return (
                                <li key={item.href}>
                                    <Link
                                        href={item.href}
                                        className={cx(
                                            'flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5',
                                            active ? 'text-white' : 'text-white/70'
                                        )}
                                    >
                                        <Icon size={18} className={active ? 'opacity-100' : 'opacity-70'} />
                                        <span>{item.label}</span>
                                    </Link>
                                </li>
                            );
                        })}
                    </ul>
                </nav>

                {/* Optional footer area pinned to bottom (keeps panel full) */}
                <div className="mt-3 text-[11px] text-white/50 px-2">
                    v1 • © Flash MEV
                </div>
            </div>
        </aside>
    );
}
