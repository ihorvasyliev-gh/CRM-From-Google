import { useState } from 'react';
import { BellRing, Check, ChevronDown, Mail } from 'lucide-react';
import { ReminderItem, untilLabel } from './dashboardUtils';
import { formatDateLongWithWeekday } from '../../lib/dateUtils';
import AnimatedList from '../ui/AnimatedList';

export interface SendRemindersBannerProps {
    /** Course dates within a week whose reminder isn't marked as sent (tomorrow's wait for the day-before one) */
    items: ReminderItem[];
    onSend: (item: ReminderItem) => void;
    onMarkSent: (item: ReminderItem) => void;
    /** Clicking the course/date opens the cohort directly on the board */
    onOpenCohort?: (item: ReminderItem) => void;
}

/** Reminders listed before "Show all": the soonest dates (a busy week has 15 and filled the screen). */
const COLLAPSED_COUNT = 3;

/** Stays on the dashboard until each reminder is marked as sent. */
export default function SendRemindersBanner({ items, onSend, onMarkSent, onOpenCohort }: SendRemindersBannerProps) {
    const [expanded, setExpanded] = useState(false);
    const [draftOpenedKeys, setDraftOpenedKeys] = useState<Set<string>>(() => new Set());
    if (items.length === 0) return null;
    // Hiding a single row would save nothing
    const collapsible = items.length > COLLAPSED_COUNT + 1;
    const shown = collapsible && !expanded ? items.slice(0, COLLAPSED_COUNT) : items;

    const handleSend = (item: ReminderItem, rowKey: string) => {
        setDraftOpenedKeys(prev => {
            if (prev.has(rowKey)) return prev;
            const next = new Set(prev);
            next.add(rowKey);
            return next;
        });
        onSend(item);
    };

    return (
        <div className="p-3 pl-4 rounded-2xl bg-sky-500/10 border border-sky-500/40 ring-1 ring-sky-500/20 space-y-2.5">
            <div className="flex items-center gap-3">
                <span className="flex items-center justify-center w-8 h-8 rounded-xl bg-sky-500/20 text-sky-600 dark:text-sky-400 shrink-0">
                    <BellRing size={16} className="animate-pulse" />
                </span>
                <div className="min-w-0">
                    <p className="text-[13px] font-semibold text-primary">
                        Send reminders — {items.length} course date{items.length > 1 ? 's' : ''} in the next 7 days
                    </p>
                    <p className="text-xs text-muted hidden sm:block">Remind confirmed people to come, then mark it as sent</p>
                </div>
            </div>
            <AnimatedList className="space-y-1.5">
                {shown.map(item => {
                    const rowKey = `${item.courseId}|${item.date}|${item.dayBefore ? '1d' : '7d'}`;
                    const draftOpened = draftOpenedKeys.has(rowKey);
                    return (
                        <li
                            key={`${item.courseId}|${item.date}`}
                            className="flex flex-wrap items-center justify-between gap-2 p-2 pl-3 rounded-xl bg-surface border border-border-subtle"
                        >
                            {onOpenCohort ? (
                                <button
                                    type="button"
                                    onClick={() => onOpenCohort(item)}
                                    className="min-w-0 text-left group cursor-pointer"
                                    title={`Open ${item.courseName} (${formatDateLongWithWeekday(item.date)}) on board`}
                                >
                                    <p className="text-[13px] font-semibold text-primary group-hover:text-brand-600 dark:group-hover:text-brand-400 group-hover:underline truncate">
                                        {item.courseName}
                                    </p>
                                    <p className="text-xs text-muted">
                                        {formatDateLongWithWeekday(item.date)} · <span className="font-semibold text-sky-700 dark:text-sky-400">{untilLabel(item.date)}</span> · {item.confirmedCount} confirmed
                                        {item.dayBefore && <> · day-before reminder</>}
                                    </p>
                                </button>
                            ) : (
                                <div className="min-w-0">
                                    <p className="text-[13px] font-semibold text-primary truncate">{item.courseName}</p>
                                    <p className="text-xs text-muted">
                                        {formatDateLongWithWeekday(item.date)} · <span className="font-semibold text-sky-700 dark:text-sky-400">{untilLabel(item.date)}</span> · {item.confirmedCount} confirmed
                                        {item.dayBefore && <> · day-before reminder</>}
                                    </p>
                                </div>
                            )}
                            <div className="flex items-center gap-1.5 shrink-0">
                                {draftOpened && (
                                    <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/25">
                                        Draft opened
                                    </span>
                                )}
                                <button
                                    type="button"
                                    onClick={() => handleSend(item, rowKey)}
                                    className="flex items-center gap-1 h-8 px-3 text-xs font-semibold bg-sky-700 text-white rounded-lg hover:bg-sky-800 transition-colors cursor-pointer"
                                >
                                    <Mail size={13} /> Send reminder
                                </button>
                                <button
                                    type="button"
                                    onClick={() => onMarkSent(item)}
                                    className={`flex items-center gap-1 h-8 px-3 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                                        draftOpened
                                            ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                            : 'bg-surface text-primary border border-border-subtle hover:border-border-strong'
                                    }`}
                                >
                                    <Check size={13} /> I've sent it
                                </button>
                            </div>
                        </li>
                    );
                })}
            </AnimatedList>
            {collapsible && (
                <button
                    type="button"
                    onClick={() => setExpanded(e => !e)}
                    aria-expanded={expanded}
                    className="w-full flex items-center justify-center gap-1 h-8 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-lg hover:bg-sky-500/10 transition-colors cursor-pointer"
                >
                    {expanded ? 'Show fewer' : `Show all ${items.length}`}
                    <ChevronDown size={14} className={`transition-transform ${expanded ? 'rotate-180' : ''}`} />
                </button>
            )}
        </div>
    );
}
