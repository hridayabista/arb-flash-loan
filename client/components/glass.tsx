'use client';

import React from 'react';
import clsx from 'classnames';

export function cx(...a: any[]) { return clsx(...a); }

export const GlassPanel: React.FC<React.PropsWithChildren<{ className?: string }>> = ({ className, children }) => (
    <div className={cx('glass rounded-2xl p-5 md:p-6 border-white/10', className)}>{children}</div>
);

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'soft' | 'ghost', size?: 'sm' | 'md' };
export const Button: React.FC<ButtonProps> = ({ className, variant = 'primary', size = 'md', ...props }) => {
    const base = 'inline-flex items-center justify-center rounded-lg transition active:scale-[0.98]';
    const sizes = { sm: 'h-9 px-3 text-sm', md: 'h-10 px-4 text-sm' }[size];
    const styles = {
        primary: 'bg-white/10 hover:bg-white/15 border border-white/15',
        soft: 'bg-white/5 hover:bg-white/10 border border-white/10',
        ghost: 'hover:bg-white/5 border border-transparent',
    }[variant];
    return <button {...props} className={cx(base, sizes, styles, className)} />;
};

export const SectionTitle: React.FC<{ title: string; subtitle?: string; right?: React.ReactNode; className?: string }> = ({ title, subtitle, right, className }) => (
    <div className={cx('flex items-end justify-between mb-3', className)}>
        <div>
            <h2 className="text-lg font-semibold">{title}</h2>
            {subtitle ? <p className="text-xs text-white/60 mt-0.5">{subtitle}</p> : null}
        </div>
        {right}
    </div>
);

export const KPI: React.FC<{ label: string; value: string; hint?: string; positive?: boolean; negative?: boolean }> = ({ label, value, hint, positive, negative }) => (
    <div className="glass rounded-xl px-4 py-3 border-white/10">
        <div className="text-xs text-white/60">{label}</div>
        <div className="mt-1 text-xl font-semibold">{value}</div>
        {hint ? <div className={cx('text-xs mt-1', positive && 'text-emerald-300/80', negative && 'text-rose-300/80', !positive && !negative && 'text-white/50')}>{hint}</div> : null}
    </div>
);

export const Table: React.FC<React.PropsWithChildren<{ className?: string }>> = ({ className, children }) => (
    <div className={cx('overflow-hidden rounded-xl border border-white/10', className)}>
        <table className="w-full text-sm">{children}</table>
    </div>
);
