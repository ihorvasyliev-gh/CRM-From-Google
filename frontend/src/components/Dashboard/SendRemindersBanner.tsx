import { useState } from 'react';
import { BellRing, Check, ChevronDown, Mail } from 'lucide-react';
import { ReminderItem, untilLabel } from './dashboardUtils';
import { formatDateLongWithWeekday } from '../../lib/dateUtils';
import AnimatedList from '../ui/AnimatedList';
import Card from '../ui/Card';
import DayBlock from './DayBlock';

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

const NEXT_STEP_IDLE = 'bg-surface border-border-strong text-primary hover:border-brand-500';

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

    const single = shown.length === 1;

    return (
        <Card
            title="Send reminders"
            subtitle={`${items.length} course date${items.length > 1 ? 's' : ''} in the next 7 days`}
            icon={BellRing}
            tone="info"
        >
            <AnimatedList className={`grid gap-3 ${single ? '' : 'grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))]'}`}>
                {shown.map(item => {
                    const rowKey = `${item.courseId}|${item.date}|${item.dayBefore ? '1d' : '7d'}`;
                    const draftOpened = draftOpenedKeys.has(rowKey);
                    const details = (
                        <>
                            <p className="text-[13px] font-semibold text-primary group-hover:text-brand-600 dark:group-hover:text-brand-400 truncate">
                                {item.courseName}
                            </p>
                            <p className="mt-0.5 text-xs text-muted">
                                <span className="font-semibold text-status-invited">{untilLabel(item.date)}</span> · {item.confirmedCount} confirmed
                            </p>
                            {(item.dayBefore || draftOpened) && (
                                <p className="mt-0.5 text-xs text-muted">
                                    {draftOpened ? 'Draft opened. Sent it?' : 'Day-before reminder'}
                                </p>
                            )}
                        </>
                    );
                    return (
                        <li
                            key={`${item.courseId}|${item.date}`}
                            className={`flex flex-col gap-3 p-3 rounded-xl border border-border-subtle bg-surface-elevated/50 ${
                                single ? 'sm:flex-row sm:items-center sm:justify-between' : 'justify-between'
                            }`}
                        >
                            <div className="flex items-center gap-3 min-w-0">
                                <DayBlock date={item.date} soon />
                                {onOpenCohort ? (
                                    <button
                                        type="button"
                                        onClick={() => onOpenCohort(item)}
                                        className="flex-1 min-w-0 text-left group cursor-pointer"
                                        title={`Open ${item.courseName} (${formatDateLongWithWeekday(item.date)}) on board`}
                                    >
                                        {details}
                                    </button>
                                ) : (
                                    <div className="flex-1 min-w-0">{details}</div>
                                )}
                            </div>
                            {/* The next step is the filled button: first the email, then "sent" */}
                            <div className="flex items-center gap-2 shrink-0">
                                <button
                                    type="button"
                                    onClick={() => handleSend(item, rowKey)}
                                    className={`flex-1 flex items-center justify-center gap-1.5 h-9 sm:h-8 px-3 text-xs font-semibold rounded-lg border whitespace-nowrap transition-colors cursor-pointer ${draftOpened ? NEXT_STEP_IDLE : 'bg-brand-500 border-brand-500 text-white hover:bg-brand-600'}`}
                                >
                                    <Mail size={13} /> Send reminder
                                </button>
                                <button
                                    type="button"
                                    onClick={() => onMarkSent(item)}
                                    className={`flex-1 flex items-center justify-center gap-1.5 h-9 sm:h-8 px-3 text-xs font-semibold rounded-lg border whitespace-nowrap transition-colors cursor-pointer ${draftOpened ? 'bg-emerald-700 border-emerald-700 text-white hover:bg-emerald-800' : NEXT_STEP_IDLE}`}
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
                    className="mt-2 -mb-2 w-full flex items-center justify-center gap-1 h-8 text-xs font-semibold text-muted hover:text-primary rounded-lg hover:bg-surface-elevated transition-colors cursor-pointer"
                >
                    {expanded ? 'Show fewer' : `Show all ${items.length}`}
                    <ChevronDown size={14} className={`transition-transform ${expanded ? 'rotate-180' : ''}`} />
                </button>
            )}
        </Card>
    );
}
