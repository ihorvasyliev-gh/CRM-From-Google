import { Users, Clock, Send, CheckCircle2, GraduationCap, ArrowUpRight, ChevronRight, type LucideIcon } from 'lucide-react';
import { STATUS_CONFIG } from '../../lib/statusConfig';
import type { NavigateFn } from '../../lib/navigation';

export type KpiKey = 'students' | 'requested' | 'invited' | 'confirmed' | 'completed';

export interface KpiHint {
    text: string;
    /** 'alert' highlights the hint (e.g. overdue items), 'neutral' keeps it muted. */
    tone?: 'alert' | 'neutral' | 'positive';
}

export interface DashboardKPIsProps {
    stats: { students: number; courses: number; enrollments: number };
    statusCounts: Record<string, number>;
    onNavigate?: NavigateFn;
    loading?: boolean;
    /** Optional contextual line under each number (overrides the default sub-label). */
    hints?: Partial<Record<KpiKey, KpiHint>>;
}

interface KpiDef {
    key: KpiKey;
    label: string;
    subLabel: string;
    value: number;
    icon: LucideIcon;
    iconClass: string;
    /** Start of the soft colour wash at the top of the cell */
    wash: string;
    onClick: () => void;
}

const HINT_TONE: Record<NonNullable<KpiHint['tone']>, string> = {
    alert: 'text-red-700 dark:text-danger font-semibold',
    positive: 'text-emerald-700 dark:text-success font-semibold',
    neutral: 'text-muted',
};

export default function DashboardKPIs({ stats, statusCounts, onNavigate, loading = false, hints = {} }: DashboardKPIsProps) {
    const kpis: KpiDef[] = [
        {
            key: 'students',
            label: 'Total Students',
            subLabel: 'Active in CRM',
            value: stats?.students ?? 0,
            icon: Users,
            iconClass: 'text-brand-500',
            wash: 'from-brand-500/15',
            onClick: () => onNavigate?.('students'),
        },
        {
            key: 'requested',
            label: 'Requested',
            subLabel: 'Waiting for an invitation',
            value: statusCounts?.['requested'] || 0,
            icon: Clock,
            iconClass: STATUS_CONFIG.requested.color,
            wash: STATUS_CONFIG.requested.wash,
            onClick: () => onNavigate?.('enrollments', { status: 'requested' }),
        },
        {
            key: 'invited',
            label: 'Invited',
            subLabel: 'Waiting for an answer',
            value: statusCounts?.['invited'] || 0,
            icon: Send,
            iconClass: STATUS_CONFIG.invited.color,
            wash: STATUS_CONFIG.invited.wash,
            onClick: () => onNavigate?.('enrollments', { status: 'invited' }),
        },
        {
            key: 'confirmed',
            label: 'Confirmed',
            subLabel: 'Ready for training',
            value: statusCounts?.['confirmed'] || 0,
            icon: CheckCircle2,
            iconClass: STATUS_CONFIG.confirmed.color,
            wash: STATUS_CONFIG.confirmed.wash,
            onClick: () => onNavigate?.('enrollments', { status: 'confirmed' }),
        },
        {
            key: 'completed',
            label: 'Completed',
            subLabel: 'Finished a course',
            value: statusCounts?.['completed'] || 0,
            icon: GraduationCap,
            iconClass: STATUS_CONFIG.completed.color,
            wash: STATUS_CONFIG.completed.wash,
            onClick: () => onNavigate?.('enrollments', { status: 'completed' }),
        },
    ];

    return (
        <section
            aria-label="Students and enrollment stages"
            className="rounded-2xl border border-border-subtle shadow-card overflow-hidden"
        >
            {/* 1px gaps over the border colour draw the dividers at every width */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-px bg-border-subtle">
                {kpis.map((card, i) => {
                    const Icon = card.icon;
                    const hint = loading ? undefined : hints[card.key];
                    // Requested → Invited → Confirmed → Completed: an arrow on the line between two stages
                    const followsStage = i > 1;
                    return (
                            <button
                                key={card.key}
                                type="button"
                                onClick={card.onClick}
                                disabled={loading}
                                className={`group relative flex flex-col text-left p-4 md:max-lg:px-3 xl:p-5 bg-surface hover:bg-surface-elevated transition-colors cursor-pointer disabled:cursor-default focus-visible:z-20 focus-visible:-outline-offset-2 ${
                                    card.key === 'students' ? 'col-span-2 md:col-span-1' : ''
                                }`}
                            >
                                <span aria-hidden className={`pointer-events-none absolute inset-x-0 top-0 h-24 bg-linear-to-b ${card.wash} to-transparent`} />
                                {followsStage && (
                                    <span
                                        aria-hidden
                                        className="hidden md:flex absolute z-10 left-0 top-1/2 -translate-x-1/2 -translate-y-1/2 w-6 h-6 items-center justify-center rounded-full bg-surface border border-border-subtle text-muted"
                                    >
                                        <ChevronRight size={13} />
                                    </span>
                                )}

                                <span className="relative flex items-center gap-2 md:max-lg:gap-1.5 min-w-0">
                                    <Icon size={16} className={`shrink-0 ${card.iconClass}`} />
                                    <span className="text-[13px] font-semibold text-primary truncate">{card.label}</span>
                                    <ArrowUpRight
                                        size={15}
                                        aria-hidden
                                        className="hidden lg:block ml-auto text-muted opacity-0 group-hover:opacity-100 transition-opacity shrink-0"
                                    />
                                </span>

                                <span className="relative mt-3 text-[28px] xl:text-4xl leading-none font-bold text-primary tracking-tight tabular-nums">
                                    {loading ? '—' : card.value.toLocaleString('en-IE')}
                                </span>

                                <span className={`relative mt-2 text-xs line-clamp-2 ${hint ? HINT_TONE[hint.tone ?? 'neutral'] : 'text-muted'}`}>
                                    {hint ? hint.text : card.subLabel}
                                </span>
                            </button>
                    );
                })}
            </div>
        </section>
    );
}
