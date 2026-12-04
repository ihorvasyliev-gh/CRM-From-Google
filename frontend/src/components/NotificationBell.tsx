import { useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck, CheckCircle2, Users, CheckSquare, MessageSquare, Trash2 } from 'lucide-react';
import {
    clearNotificationEvents,
    markAllNotificationsRead,
    markNotificationRead,
    useNotificationEvents,
    type NotificationEvent,
    type NotificationEventKind,
} from '../lib/notificationCenter';
import type { NavigateFn } from '../lib/navigation';

interface NotificationBellProps {
    onNavigate: NavigateFn;
    onOpenStudentDetail?: (studentId: string) => void;
}

function timeAgo(iso: string): string {
    const ms = Date.now() - Date.parse(iso);
    if (Number.isNaN(ms) || ms < 60_000) return 'just now';
    const mins = Math.floor(ms / 60_000);
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
}

const KIND_ICON: Record<NotificationEventKind, { icon: typeof CheckCircle2; cls: string }> = {
    confirmation: { icon: CheckCircle2, cls: 'bg-success/15 text-status-confirmed' },
    cohort_full: { icon: Users, cls: 'bg-warning/15 text-status-requested' },
    todo_assigned: { icon: CheckSquare, cls: 'bg-brand-500/15 text-brand-600 dark:text-brand-400' },
    todo_comment: { icon: MessageSquare, cls: 'bg-info/15 text-status-invited' },
};

/** Compact header notification bell showing live confirmations, cohort-full alerts, and To-Do updates. */
export default function NotificationBell({ onNavigate, onOpenStudentDetail }: NotificationBellProps) {
    const events = useNotificationEvents();
    const [open, setOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);

    const unreadCount = events.filter(e => !e.read).length;

    useEffect(() => {
        if (!open) return;
        const onPointerDown = (e: PointerEvent) => {
            if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
        };
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setOpen(false);
        };
        document.addEventListener('pointerdown', onPointerDown);
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('pointerdown', onPointerDown);
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [open]);

    const handleSelect = (item: NotificationEvent) => {
        markNotificationRead(item.id);
        setOpen(false);
        if (item.studentId && onOpenStudentDetail) {
            onOpenStudentDetail(item.studentId);
            return;
        }
        if (item.navTab) {
            onNavigate(item.navTab, item.navState);
        }
    };

    return (
        <div ref={rootRef} className="relative">
            <button
                type="button"
                onClick={() => setOpen(o => !o)}
                aria-label={unreadCount > 0 ? `Notifications (${unreadCount} unread)` : 'Notifications'}
                aria-expanded={open}
                aria-haspopup="menu"
                title={unreadCount > 0 ? `${unreadCount} unread notification${unreadCount === 1 ? '' : 's'}` : 'Notifications'}
                className={`relative hit-area inline-flex items-center justify-center w-8 h-8 rounded-xl transition-colors cursor-pointer ${
                    open
                        ? 'bg-brand-500/15 text-brand-600 dark:text-brand-400'
                        : 'text-muted hover:text-primary hover:bg-surface-elevated'
                }`}
            >
                <Bell size={17} />
                {unreadCount > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-brand-500 text-white text-[10px] font-bold inline-flex items-center justify-center tabular-nums shadow-xs">
                        {unreadCount > 9 ? '9+' : unreadCount}
                    </span>
                )}
            </button>

            {open && (
                <div
                    role="dialog"
                    aria-label="Recent notifications"
                    className="absolute right-0 top-full mt-2 z-50 w-80 sm:w-96 rounded-2xl bg-surface border border-border-subtle shadow-float overflow-hidden animate-popoverScaleIn origin-top-right"
                >
                    <div className="px-3.5 py-2.5 border-b border-border-subtle flex items-center justify-between gap-2 bg-surface-elevated/40">
                        <div className="flex items-center gap-2 min-w-0">
                            <span className="text-xs font-bold text-primary">Notifications</span>
                            {unreadCount > 0 && (
                                <span className="px-1.5 py-px rounded-full text-[10px] font-bold bg-brand-500/15 text-brand-600 dark:text-brand-400 tabular-nums">
                                    {unreadCount} new
                                </span>
                            )}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                            {unreadCount > 0 && (
                                <button
                                    type="button"
                                    onClick={markAllNotificationsRead}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold text-muted hover:text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
                                    title="Mark all as read"
                                >
                                    <CheckCheck size={12} />
                                    Mark read
                                </button>
                            )}
                            {events.length > 0 && (
                                <button
                                    type="button"
                                    onClick={clearNotificationEvents}
                                    aria-label="Clear notifications"
                                    title="Clear all"
                                    className="p-1 rounded-lg text-muted hover:text-status-rejected hover:bg-danger/10 transition-colors cursor-pointer"
                                >
                                    <Trash2 size={12} />
                                </button>
                            )}
                        </div>
                    </div>

                    {events.length === 0 ? (
                        <div className="py-10 px-4 text-center text-muted">
                            <Bell size={22} className="mx-auto mb-2 opacity-40" />
                            <p className="text-xs font-medium text-primary">No recent notifications</p>
                            <p className="text-[11px] text-muted mt-0.5">
                                Online student confirmations, full cohorts, and To-Do updates will appear here.
                            </p>
                        </div>
                    ) : (
                        <ul className="max-h-96 overflow-y-auto divide-y divide-border-subtle/70">
                            {events.map(item => {
                                const meta = KIND_ICON[item.kind];
                                const Icon = meta.icon;
                                return (
                                    <li key={item.id}>
                                        <button
                                            type="button"
                                            onClick={() => handleSelect(item)}
                                            className={`w-full flex items-start gap-2.5 px-3.5 py-2.5 text-left hover:bg-surface-elevated/70 transition-colors cursor-pointer ${
                                                item.read ? 'opacity-75' : 'bg-brand-500/[0.03]'
                                            }`}
                                        >
                                            <span className={`mt-0.5 w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${meta.cls}`}>
                                                <Icon size={14} />
                                            </span>
                                            <div className="min-w-0 flex-1">
                                                <div className="flex items-center justify-between gap-2">
                                                    <span className="text-xs font-semibold text-primary truncate">{item.title}</span>
                                                    <span className="text-[10px] text-muted tabular-nums shrink-0">{timeAgo(item.createdAt)}</span>
                                                </div>
                                                <p className="text-xs text-muted mt-0.5 line-clamp-2">{item.body}</p>
                                            </div>
                                            {!item.read && (
                                                <span className="mt-1.5 w-2 h-2 rounded-full bg-brand-500 shrink-0" aria-label="Unread" />
                                            )}
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </div>
            )}
        </div>
    );
}
