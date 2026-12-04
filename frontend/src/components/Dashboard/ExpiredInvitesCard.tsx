import type { JSX } from 'react';
import AnimatedList from '../ui/AnimatedList';
import { AlarmClock, CheckCircle2, ArrowUpRight, Phone, MessageCircle, Copy } from 'lucide-react';
import { ExpiredInviteItem } from './dashboardUtils';
import DashboardCard from '../ui/Card';
import StudentAvatar from './StudentAvatar';
import type { NavigateFn } from '../../lib/navigation';
import { formatPhoneForCall, formatPhoneForWhatsApp } from '../../lib/contactUtils';
import { toast } from '../../lib/toast';

export interface ExpiredInvitesCardProps {
    items: ExpiredInviteItem[];
    onNavigate?: NavigateFn;
    onOpenStudentDetail?: (studentId: string) => void;
    className?: string;
}

const MAX_VISIBLE = 5;

export default function ExpiredInvitesCard({
    items,
    onNavigate,
    onOpenStudentDetail,
    className = '',
}: ExpiredInvitesCardProps): JSX.Element {
    if (items.length === 0) {
        return (
            <div className={`flex items-center gap-3 p-4 rounded-2xl bg-surface border border-border-subtle shadow-card ${className}`}>
                <span className="flex items-center justify-center w-8 h-8 rounded-xl bg-success/15 text-success shrink-0">
                    <CheckCircle2 size={16} />
                </span>
                <div className="min-w-0">
                    <p className="text-sm font-semibold text-primary">All invites on track</p>
                    <p className="text-xs text-muted">No students currently past their response deadline</p>
                </div>
            </div>
        );
    }

    const overdue = items.filter(i => i.isExpired).length;
    const dueSoon = items.length - overdue;
    const boardFilter = overdue > 0 ? (dueSoon > 0 ? 'attention' : 'expired') : 'soon';

    const copyEmail = async (email: string) => {
        try {
            await navigator.clipboard.writeText(email);
            toast.success(`Copied ${email}`);
        } catch {
            toast.error('Could not copy email');
        }
    };

    return (
        <DashboardCard
            title="Expired Invites"
            subtitle="Awaiting response past deadline"
            icon={AlarmClock}
            iconClassName="text-amber-600 dark:text-amber-400 bg-amber-500/15"
            className={`ring-1 ring-amber-500/20 ${className}`}
            action={
                <div className="flex items-center gap-1.5">
                    {overdue > 0 && (
                        <button
                            type="button"
                            onClick={() => onNavigate?.('enrollments', { inviteFilter: 'expired' })}
                            className="px-2 py-0.5 text-xs font-bold rounded-full bg-danger/10 text-status-rejected border border-danger/20 hover:bg-danger/20 transition-colors tabular-nums cursor-pointer"
                            title="Show expired invitations on the board"
                        >
                            {overdue} overdue
                        </button>
                    )}
                    {dueSoon > 0 && (
                        <button
                            type="button"
                            onClick={() => onNavigate?.('enrollments', { inviteFilter: 'soon' })}
                            className="px-2 py-0.5 text-xs font-bold rounded-full bg-amber-500/10 text-status-requested border border-amber-500/25 hover:bg-amber-500/20 transition-colors tabular-nums cursor-pointer"
                            title="Show invitations due within 48h on the board"
                        >
                            {dueSoon} due soon
                        </button>
                    )}
                </div>
            }
        >
            <AnimatedList className="divide-y divide-border-subtle -mx-2">
                {items.slice(0, MAX_VISIBLE).map(item => {
                    const telHref = formatPhoneForCall(item.phone);
                    const waHref = formatPhoneForWhatsApp(item.phone);
                    const inviteFilter = item.isExpired ? 'expired' : 'soon';
                    return (
                        <li key={item.id} className="flex items-center gap-2.5 px-2 py-2 rounded-xl hover:bg-surface-elevated transition-colors">
                            <StudentAvatar name={item.studentName} seed={item.studentId} size="sm" />
                            <div className="min-w-0 flex-1">
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (onOpenStudentDetail) {
                                            onOpenStudentDetail(item.studentId);
                                        } else {
                                            onNavigate?.('enrollments', { courseId: item.courseId, inviteFilter });
                                        }
                                    }}
                                    className="block max-w-full text-[13px] font-semibold text-primary hover:text-brand-500 hover:underline truncate cursor-pointer text-left"
                                >
                                    {item.studentName}
                                </button>
                                <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="text-xs text-muted truncate">{item.courseName}</span>
                                    <span
                                        className={`px-1.5 py-px rounded-md text-[10px] font-bold border whitespace-nowrap shrink-0 ${
                                            item.isExpired
                                                ? 'bg-red-500/10 text-status-rejected border-red-500/20'
                                                : 'bg-amber-500/10 text-status-requested border-amber-500/20'
                                        }`}
                                    >
                                        {item.timeLabel}
                                    </span>
                                </div>
                            </div>
                            <div className="flex items-center gap-0.5 shrink-0">
                                {telHref && (
                                    <a
                                        href={telHref}
                                        aria-label={`Call ${item.studentName}`}
                                        title={`Call ${item.phone}`}
                                        className="hit-area p-1.5 rounded-lg text-muted hover:text-emerald-600 hover:bg-emerald-500/10 transition-colors"
                                    >
                                        <Phone size={13} />
                                    </a>
                                )}
                                {waHref && (
                                    <a
                                        href={waHref}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        aria-label={`WhatsApp ${item.studentName}`}
                                        title={`WhatsApp ${item.studentName}`}
                                        className="hit-area p-1.5 rounded-lg text-muted hover:text-emerald-600 hover:bg-emerald-500/10 transition-colors"
                                    >
                                        <MessageCircle size={13} />
                                    </a>
                                )}
                                {item.email && (
                                    <button
                                        type="button"
                                        onClick={() => void copyEmail(item.email!)}
                                        aria-label={`Copy email for ${item.studentName}`}
                                        title={`Copy ${item.email}`}
                                        className="hit-area p-1.5 rounded-lg text-muted hover:text-brand-500 hover:bg-brand-500/10 transition-colors cursor-pointer"
                                    >
                                        <Copy size={13} />
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => onNavigate?.('enrollments', {
                                        courseId: item.courseId,
                                        inviteFilter,
                                        ...(item.courseDate ? { courseDate: item.courseDate } : {}),
                                    })}
                                    aria-label={`Open ${item.courseName} board`}
                                    title={`Open ${item.courseName} (${item.isExpired ? 'expired' : 'due soon'}) on board`}
                                    className="hit-area p-1.5 rounded-lg text-muted hover:text-brand-500 hover:bg-brand-500/10 transition-colors cursor-pointer"
                                >
                                    <ArrowUpRight size={14} />
                                </button>
                            </div>
                        </li>
                    );
                })}
            </AnimatedList>

            <button
                type="button"
                onClick={() => onNavigate?.('enrollments', { inviteFilter: boardFilter })}
                className="mt-2 w-full text-center text-xs font-semibold text-brand-500 hover:bg-brand-500/5 rounded-lg py-2 cursor-pointer transition-colors"
            >
                {items.length > MAX_VISIBLE ? `View all ${items.length} in Board →` : 'Open in Board →'}
            </button>
        </DashboardCard>
    );
}
