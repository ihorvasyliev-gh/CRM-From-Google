import { useMemo, memo, useState, useEffect, useRef, type ReactNode, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, Star, Pencil, Send, CheckCircle, GraduationCap, AlertTriangle, AlertCircle, Mail, MailX, Phone, Award, Info, Clock, MapPin, MessageSquare, ArrowRightLeft, X, MoreHorizontal, Calendar, Globe } from 'lucide-react';
import { useDraggable, type DraggableSyntheticListeners } from '@dnd-kit/core';
import type { EnrollmentRow } from '../../hooks/useEnrollments';
import { getCoursePill, type EnrollmentStatus, type StudentArea, type StudentFlag } from '../../lib/types';
import { formatDateChoiceList, formatLocalDate, formatShortDate, formatShortDateList, formatDisplayDate } from '../../lib/dateUtils';
import { formatPhoneForWhatsApp, formatPhoneForCall, formatPhoneDisplay, formatWhatsAppUrlWithText, formatWhatsAppInviteMessage, formatWhatsAppReminderMessage } from '../../lib/contactUtils';
import { STATUS_CONFIG } from '../../lib/statusConfig';
import { useIsMobile, useIsSmallScreen, useHasMouse } from '../../hooks/useScreenSize';
import { useNowMinute } from '../../hooks/useNow';
import { getInviteDeadline, formatTimeLeft, DEFAULT_RESPONSE_DAYS } from '../../lib/inviteDeadline';
import { CustomTooltip } from '../ui/Tooltip';
import Menu, { type MenuItem } from '../ui/Menu';
import { sessionShortNote, sessionTooltip, type CourseSession } from '../../lib/courseSessions';
import { useModalBehavior } from '../../hooks/useModalBehavior';
import { useDialogMount } from '../../hooks/usePresence';
import DialogLayer from '../ui/DialogLayer';
import AreaBadge from '../AreaBadge';
import EligibilityBadge from '../EligibilityBadge';
import type { EligibilityMark } from '../../lib/eligibility';

/** Statuses offered by the card's "move to" menu, in menu order. */
const MOVE_TARGETS: readonly EnrollmentStatus[] = ['requested', 'invited', 'confirmed', 'completed', 'rejected', 'withdrawn'];

interface EnrollmentCardProps {
    enrollment: EnrollmentRow;
    status: string;
    isSelected: boolean;
    /** `range`: Shift was held, so the column selects every card from the last one clicked to this one */
    toggleSelect: (id: string, range?: boolean) => void;
    togglePriority: (id: string, current: boolean) => void;
    queuePosition?: number;
    /** "English #100 · Ukrainian #10" for a student queued in several languages of the course */
    queueDetail?: string;
    openEditNote: (enrollment: EnrollmentRow) => void;
    /** Resolves to false when the note could not be saved: the editor then stays open with the text */
    onUpdateNote?: (id: string, noteText: string) => Promise<boolean | void> | void;
    studentFlags?: StudentFlag[];
    completedCourses?: Array<{id: string, name: string}>;
    onFlagClick?: (enrollment: EnrollmentRow) => void;
    isOverlay?: boolean;
    onShowDetail?: (enrollment: EnrollmentRow) => void;
    onMoveStatus?: (id: string, currentStatus: string, targetStatus: EnrollmentStatus) => void;
    /** Edit completion date on a completed enrollment */
    onEditCompletedDate?: (enrollment: EnrollmentRow) => void;
    /** Change language / course_variant in place without losing queue position */
    onChangeVariant?: (enrollment: EnrollmentRow) => void;
    /** Copy a ready-to-send WhatsApp/SMS invite or reminder message for this enrollment */
    onCopyWhatsAppMessage?: (enrollment: EnrollmentRow) => void;
    /** True when the student's email is in the email_opt_outs table */
    emailOptedOut?: boolean;
    /** Where the student lives, relative to Cork City (marked when outside, approved or unknown) */
    area?: StudentArea | null;
    /** Not eligible (set by hand) or a hint to check: works or studies full-time (migration 116) */
    eligibility?: EligibilityMark | null;
    /** Opens the Pending Approvals dialog when clicking a card's completion-requested pill */
    onOpenApprovals?: () => void;
    /** Time, place and days of the course date the student is invited to / confirmed for */
    session?: CourseSession | null;
    /** Drop in when it appears (default); read once, when the card mounts */
    dropIn?: boolean;
    /** True when rendered inside a virtualizer — skips content-visibility:auto to avoid height-measurement jumps */
    virtualized?: boolean;
    /** The card has the width for course and contacts on one line (two lines instead of three) */
    wide?: boolean;
}

/** Props the thin draggable wrapper hands down to the (memoised) card body. */
interface EnrollmentCardBodyProps extends EnrollmentCardProps {
    isMobile: boolean;
    isEditingNote: boolean;
    setIsEditingNote: (editing: boolean) => void;
    dragRef: (element: HTMLElement | null) => void;
    dragListeners: DraggableSyntheticListeners;
    isDragging: boolean;
}

// --- п.7: Relative time helper ---
function getRelativeTime(isoDate: string): string {
    const diff = Date.now() - new Date(isoDate).getTime();
    const mins = Math.floor(diff / 60000);
    const hours = Math.floor(diff / 3600000);
    const days = Math.floor(diff / 86400000);
    if (mins < 2) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    if (hours < 24) return `${hours}h ago`;
    if (days === 1) return 'yesterday';
    if (days < 30) return `${days}d ago`;
    const months = Math.floor(days / 30);
    if (months < 12) return `${months}mo ago`;
    return `${Math.floor(months / 12)}y ago`;
}

// Shared class strings for the card layout. Buttons stay finger-sized on touch screens and follow --card-btn-size on desktop (24px comfortable / 20px compact).
const iconBtnCore = 'h-8 lg:h-[var(--card-btn-size)] inline-flex items-center justify-center rounded-md shrink-0 transition-[width,opacity,color,background-color] duration-150 cursor-pointer';
const iconBtnBase = `w-8 lg:w-[var(--card-btn-size)] ${iconBtnCore}`;
const iconBtn = `${iconBtnBase} text-muted hover:text-brand-500 hover:bg-primary/8`;
const desktopHoverBtnCore = 'h-[var(--card-btn-size)] items-center justify-center rounded-md shrink-0 transition-[width,opacity,color,background-color] duration-150 cursor-pointer';
const desktopHoverIconTone = 'text-muted hover:text-brand-500 hover:bg-primary/8';
// Contact action buttons (WhatsApp, email) in the contact row
const contactBtn = 'card-contact-btn hit-area w-5 h-5 inline-flex items-center justify-center rounded-md transition-colors shrink-0';
// Left out of the contact row only when the card body is very narrow (<225px) so phone + date stay on one line
const narrowHidden = '@max-[225px]:hidden';

/** The invitation timer under the avatar: as narrow as the avatar allows */
const timerChip = 'card-timer inline-flex items-center justify-center h-4 px-1 rounded-md text-[10px] leading-none font-bold whitespace-nowrap tabular-nums';
// The flag as a count ("⚠ 2"): a red chip in a button as tall as the icon buttons
const flagCountBtn = 'group/flag h-8 lg:h-[var(--card-btn-size)] min-w-8 lg:min-w-[var(--card-btn-size)] inline-flex items-center justify-center rounded-md shrink-0 cursor-pointer';
const flagCountChip = 'inline-flex items-center gap-0.5 h-5 px-1.5 rounded-md bg-red-600 group-hover/flag:bg-red-700 text-white text-xs leading-none font-extrabold tabular-nums shadow-xs transition-colors';

/** From this many flags (failed or missed courses) the card is marked red, not just the orange "!". */
const MANY_FLAGS = 2;

/** Isolated ticking badge so minute updates never re-render the full EnrollmentCardBody. */
const InviteExpiryBadge = memo(function InviteExpiryBadge({
    enrollmentId,
    status,
    fullName,
    invitedAt,
    responseDays,
    onMoveStatus,
}: {
    enrollmentId: string;
    status: string;
    fullName: string;
    invitedAt: string;
    responseDays: number | null | undefined;
    onMoveStatus?: (id: string, currentStatus: string, targetStatus: EnrollmentStatus) => void;
}) {
    const now = useNowMinute(true);
    const inviteDeadline = getInviteDeadline(invitedAt, responseDays, now);
    if (!inviteDeadline) return null;
    const days = responseDays ?? DEFAULT_RESPONSE_DAYS;
    if (inviteDeadline.isExpired) {
        const invitedDate = formatLocalDate(new Date(invitedAt), { day: 'numeric', month: 'short', year: 'numeric' });
        const about = `Expired (${days}-day deadline) • Invited on ${invitedDate}`;
        const cls = `${timerChip} bg-red-500/10 text-status-rejected animate-pulse-timer`;
        return onMoveStatus ? (
            <button
                type="button"
                title={`${about} • Click to invite again`}
                aria-label={`Invitation expired. Invite ${fullName} again`}
                onClick={e => { e.stopPropagation(); onMoveStatus(enrollmentId, status, 'invited'); }}
                onPointerDown={e => e.stopPropagation()}
                onTouchStart={e => e.stopPropagation()}
                className={`${cls} hit-area cursor-pointer hover:bg-red-500/20 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-red-500`}
            >
                Expired
            </button>
        ) : <span className={cls} title={about}>Expired</span>;
    }
    const timerText = formatTimeLeft(inviteDeadline.remainingMs);
    return (
        <span
            className={`${timerChip} ${inviteDeadline.isDueSoon
                ? 'bg-orange-500/10 text-orange-700 dark:text-orange-400 animate-pulse-timer'
                : 'bg-info/10 text-status-invited'
            }`}
            title={`${timerText} left to answer (${days}-day deadline)`}
        >
            {timerText}
        </span>
    );
});

/** Ultra-lightweight drag ghost rendered inside DragOverlay (zero hooks, tooltips, menus, or content-visibility). */
function OverlayCardPreview({
    enrollment,
    status,
    isSelected,
    studentFlags = [],
    session,
}: Pick<EnrollmentCardProps, 'enrollment' | 'status' | 'isSelected' | 'studentFlags' | 'session'>) {
    const cfg = STATUS_CONFIG[status];
    const fullName = `${enrollment.students?.first_name || ''} ${enrollment.students?.last_name || ''}`.trim();
    const initials = `${enrollment.students?.first_name?.[0] || ''}${enrollment.students?.last_name?.[0] || ''}`.toUpperCase() || '?';
    const manyFlags = studentFlags.length >= MANY_FLAGS;
    const scheduleNote = sessionShortNote(session);
    const courseLabel = getCoursePill(enrollment);
    const offeredDates = status === 'invited' && enrollment.invited_dates && enrollment.invited_dates.length > 1
        ? enrollment.invited_dates
        : null;
    const stageDateLabel = status === 'completed' && enrollment.completed_date
        ? formatShortDate(enrollment.completed_date)
        : status === 'confirmed' && enrollment.confirmed_date
            ? formatShortDate(enrollment.confirmed_date)
            : offeredDates
                ? formatShortDateList(offeredDates)
                : status === 'invited' && enrollment.invited_date
                    ? formatShortDate(enrollment.invited_date)
                    : formatShortDate(enrollment.created_at);

    return (
        <div
            role="group"
            aria-label={fullName}
            className={`enrollment-card flex flex-col gap-1.5 p-2 rounded-lg md:rounded-xl border cursor-grabbing shadow-2xl ring-2 ring-brand-500 bg-surface z-100 scale-[1.02] transform-gpu ${
                isSelected
                    ? 'border-brand-500 bg-brand-50/80 dark:bg-brand-500/10'
                    : manyFlags
                        ? 'border-red-500/70 bg-red-50 dark:bg-red-500/10 inset-shadow-[4px_0_0_var(--color-red-500)]'
                        : 'border-border-subtle'
            }`}
        >
            <div className="flex items-start gap-2.5 min-w-0">
                <div className="card-rail w-9 shrink-0 flex flex-col items-center gap-1">
                    <div className={`card-avatar relative w-9 h-9 rounded-lg flex items-center justify-center shrink-0 text-[13px] font-extrabold select-none ${
                        isSelected ? 'bg-brand-500 text-white border border-brand-500' : cfg.pillBg
                    }`}>
                        {isSelected ? <Check size={16} strokeWidth={3} /> : initials}
                    </div>
                </div>
                <div className="flex-1 min-w-0">
                    <div className="flex items-center min-h-[24px] min-w-0">
                        <p className="card-title min-w-0 max-w-full font-bold text-primary text-[13px] md:text-sm leading-tight truncate">
                            {fullName}
                        </p>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 min-w-0">
                        <span className={`min-w-0 line-clamp-2 break-words text-xs font-medium leading-snug text-primary/75`}>
                            {courseLabel}
                        </span>
                        {scheduleNote && (
                            <span className="inline-flex items-center gap-1 shrink-0 text-[11px] font-medium text-muted whitespace-nowrap tabular-nums">
                                <Clock size={10} />{scheduleNote}
                            </span>
                        )}
                    </div>
                    <div className="card-contact mt-1 flex items-center gap-x-1 text-xs min-w-0">
                        {enrollment.students?.phone && (
                            <span className="truncate font-medium tabular-nums text-primary">
                                {formatPhoneDisplay(enrollment.students.phone)}
                            </span>
                        )}
                        <span className="card-info ml-auto pl-1 text-[11px] text-muted whitespace-nowrap tabular-nums shrink-0">
                            {stageDateLabel}
                        </span>
                    </div>
                </div>
            </div>
        </div>
    );
}

const EnrollmentCardBody = function EnrollmentCardBody({
    enrollment,
    status,
    isSelected,
    toggleSelect,
    togglePriority,
    queuePosition,
    queueDetail,
    openEditNote,
    onUpdateNote,
    studentFlags = [],
    completedCourses = [],
    onFlagClick,
    isOverlay,
    onShowDetail,
    onMoveStatus,
    onEditCompletedDate,
    onChangeVariant,
    onCopyWhatsAppMessage,
    emailOptedOut = false,
    area,
    eligibility,
    onOpenApprovals,
    session,
    dropIn = true,
    virtualized = false,
    wide = false,
    isMobile,
    isEditingNote,
    setIsEditingNote,
    dragRef,
    dragListeners,
    isDragging,
}: EnrollmentCardBodyProps) {
    const isSmallScreen = useIsSmallScreen();
    const hasMouse = useHasMouse();
    const [playDropIn] = useState(dropIn);
    const [showCompleted, setShowCompleted] = useState(false);
    const [showQuickMove, setShowQuickMove] = useState(false);
    // The phone / email shows "Copied" for a moment after a click on a computer
    const [phoneCopied, setPhoneCopied] = useState(false);
    const [emailCopied, setEmailCopied] = useState(false);
    useEffect(() => {
        if (!phoneCopied) return;
        const timer = setTimeout(() => setPhoneCopied(false), 1500);
        return () => clearTimeout(timer);
    }, [phoneCopied]);
    useEffect(() => {
        if (!emailCopied) return;
        const timer = setTimeout(() => setEmailCopied(false), 1500);
        return () => clearTimeout(timer);
    }, [emailCopied]);
    const copiesContact = !isMobile && hasMouse;
    const copyPhone = (number: string) => {
        navigator.clipboard?.writeText(number).then(() => setPhoneCopied(true)).catch(() => { /* the number stays on the card to copy by hand */ });
    };
    const copyEmail = (email: string) => {
        navigator.clipboard?.writeText(email).then(() => setEmailCopied(true)).catch(() => { /* email stays in tooltip */ });
    };
    const [popoverPos, setPopoverPos] = useState<{ top: number; left: number; isAbove?: boolean } | null>(null);
    const [noteDraft, setNoteDraft] = useState('');
    const [isSavingNote, setIsSavingNote] = useState(false);
    const noteInputRef = useRef<HTMLTextAreaElement | null>(null);
    const quickMoveBtnRef = useRef<HTMLButtonElement | null>(null);
    const moreMenuRef = useRef<HTMLSpanElement | null>(null);
    const touchStartPos = useRef<{ x: number; y: number } | null>(null);

    // Dialogs mount on first use (hundreds of cards, few ever open one) and stay while they animate out
    const completedMount = useDialogMount(showCompleted);
    const moveSheetMount = useDialogMount(showQuickMove && isSmallScreen);
    // The desktop quick-move popover is a menu, not a dialog: Escape only
    useModalBehavior(showQuickMove && !isSmallScreen, () => setShowQuickMove(false));

    useEffect(() => {
        if (isEditingNote && noteInputRef.current) {
            noteInputRef.current.focus();
            noteInputRef.current.select();
        }
    }, [isEditingNote]);

    const startEditNote = () => {
        if (onUpdateNote) {
            setIsEditingNote(true);
            setNoteDraft(enrollment.notes || '');
        } else {
            openEditNote(enrollment);
        }
    };
    const handleStartEditNote = (e: React.MouseEvent) => {
        e.stopPropagation();
        startEditNote();
    };

    const handleSaveNote = async (e?: React.MouseEvent | React.KeyboardEvent) => {
        if (e) e.stopPropagation();
        if (!onUpdateNote) return;
        setIsSavingNote(true);
        try {
            const saved = await onUpdateNote(enrollment.id, noteDraft.trim());
            // A failed save keeps the editor and what was typed
            if (saved !== false) setIsEditingNote(false);
        } finally {
            setIsSavingNote(false);
        }
    };

    const handleCancelNote = (e?: React.MouseEvent) => {
        if (e) e.stopPropagation();
        setIsEditingNote(false);
        setNoteDraft(enrollment.notes || '');
    };

    const handleNoteKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSaveNote();
        } else if (e.key === 'Escape') {
            e.preventDefault();
            handleCancelNote();
        }
    };

    useEffect(() => {
        if (!showQuickMove) return;
        const handleDismiss = () => {
            if (isSmallScreen) return; // Don't dismiss bottom action sheet on scroll
            setShowQuickMove(false);
        };
        const handleKeyDown = (e: KeyboardEvent) => {
            if (!isSmallScreen && e.key === 'Escape') setShowQuickMove(false);
        };
        window.addEventListener('scroll', handleDismiss, { capture: true, passive: true });
        window.addEventListener('resize', handleDismiss);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            window.removeEventListener('scroll', handleDismiss, { capture: true });
            window.removeEventListener('resize', handleDismiss);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [showQuickMove, isSmallScreen]);

    const cfg = STATUS_CONFIG[status];

    const style = useMemo(() => ({
        opacity: isDragging && !isOverlay ? 0.3 : 1,
    }), [isDragging, isOverlay]);

    const handleTouchStart = (e: React.TouchEvent) => {
        if (e.touches.length === 1) {
            touchStartPos.current = {
                x: e.touches[0].clientX,
                y: e.touches[0].clientY,
            };
        }
    };

    const handleTouchEnd = (e: React.TouchEvent) => {
        if (touchStartPos.current && e.changedTouches.length === 1) {
            const touch = e.changedTouches[0];
            const dx = Math.abs(touch.clientX - touchStartPos.current.x);
            const dy = Math.abs(touch.clientY - touchStartPos.current.y);
            if (dx > 8 || dy > 8) {
                touchStartPos.current = { x: -9999, y: -9999 };
                return;
            }
        }
        touchStartPos.current = null;
    };

    const select = (e: React.MouseEvent) => {
        // Shift+click would also mark the text between the two cards
        if (e.shiftKey) window.getSelection?.()?.removeAllRanges();
        toggleSelect(enrollment.id, e.shiftKey);
    };

    const handleClick = (e: React.MouseEvent) => {
        if (touchStartPos.current && (touchStartPos.current.x === -9999 || touchStartPos.current.y === -9999)) {
            touchStartPos.current = null;
            return;
        }
        touchStartPos.current = null;
        select(e);
    };

    /** Opens the "move to" choices next to `trigger` (a sheet on phones) */
    const openQuickMove = (trigger: HTMLElement | null) => {
        if (trigger) {
            const rect = trigger.getBoundingClientRect();
            const width = 176;
            const height = 210;
            let left = rect.right - width;
            if (left < 10) left = 10;
            if (left + width > window.innerWidth - 10) left = window.innerWidth - width - 10;
            let top = rect.bottom + 6;
            let isAbove = false;
            // if dropdown exceeds bottom of viewport, position above button
            if (top + height > window.innerHeight - 10 && rect.top > height + 10) {
                top = rect.top - height - 6;
                isAbove = true;
            }
            setPopoverPos({ top, left, isAbove });
        }
        setShowQuickMove(prev => !prev);
    };
    const handleOpenQuickMove = (e: React.MouseEvent) => {
        e.stopPropagation();
        openQuickMove(e.currentTarget as HTMLElement);
    };

    const fullName = `${enrollment.students?.first_name || ''} ${enrollment.students?.last_name || ''}`.trim();
    const initials = `${enrollment.students?.first_name?.[0] || ''}${enrollment.students?.last_name?.[0] || ''}`.toUpperCase() || '?';

    // Multi-date invitation: the student has not picked one of the offered dates yet
    const offeredDates = status === 'invited' && enrollment.invited_dates && enrollment.invited_dates.length > 1
        ? enrollment.invited_dates
        : null;

    // Date shown on the card: the one that matters for the current stage; the full history goes in the tooltip
    const stageDate = status === 'completed' && enrollment.completed_date
        ? <><GraduationCap size={10} className={narrowHidden} />{formatShortDate(enrollment.completed_date)}</>
        : status === 'confirmed' && enrollment.confirmed_date
            ? <><CheckCircle size={10} className={narrowHidden} />{formatShortDate(enrollment.confirmed_date)}</>
            : offeredDates
                ? <><Send size={10} className={narrowHidden} />{formatShortDateList(offeredDates)}</>
            : status === 'invited' && enrollment.invited_date
                ? <><Send size={10} className={narrowHidden} />{formatShortDate(enrollment.invited_date)}</>
                : <>{formatShortDate(enrollment.created_at)}</>;
    const dateTooltip = [
        `Added ${formatDisplayDate(enrollment.created_at)} (${getRelativeTime(enrollment.created_at)})`,
        offeredDates
            ? `Invited — student picks one: ${formatDateChoiceList(offeredDates)}`
            : enrollment.invited_date && `Invited ${formatDisplayDate(enrollment.invited_date)}`,
        enrollment.confirmed_date && `Confirmed ${formatDisplayDate(enrollment.confirmed_date)}`,
        enrollment.completed_date && `Completed ${formatDisplayDate(enrollment.completed_date)}`,
    ].filter(Boolean).join('\n');

    // "4 days · 10:00" next to the course; the whole schedule in the tooltip
    const scheduleNote = sessionShortNote(session);
    const scheduleTooltip = sessionTooltip(session);

    // Each flag is a course the student failed or didn't come to. One is a warning (the orange
    // triangle); from MANY_FLAGS on, the flag shows the count and the whole card turns red.
    const flagCount = studentFlags.length;
    const manyFlags = flagCount >= MANY_FLAGS;
    const flagTooltip = flagCount > 0
        ? `⚠ Flagged ${flagCount === 1 ? 'once' : `${flagCount} times`} (failed or didn't attend):\n${studentFlags.map(f => `${f.courses?.name || 'Unknown'}${f.comment ? ` — ${f.comment}` : ''}`).join('\n')}`
        : 'Flag student (e.g. failed a course)';
    const desktopHoverReveal = showQuickMove
        ? 'w-[var(--card-btn-size)] opacity-100 pointer-events-auto'
        : 'w-0 overflow-hidden opacity-0 pointer-events-none group-hover:w-[var(--card-btn-size)] group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:w-[var(--card-btn-size)] group-focus-within:opacity-100 group-focus-within:pointer-events-auto';

    const flagButton = (
        <CustomTooltip content={flagTooltip}>
            <button
                type="button"
                aria-label={flagCount > 0 ? `Student flags: ${flagCount}` : 'Flag student'}
                onClick={e => { e.stopPropagation(); onFlagClick?.(enrollment); }}
                onPointerDown={e => e.stopPropagation()}
                className={manyFlags
                    ? flagCountBtn
                    : flagCount > 0
                        ? `${iconBtnBase} text-orange-500 hover:text-orange-600 hover:bg-orange-500/10`
                        : `hidden lg:inline-flex ${desktopHoverBtnCore} text-muted hover:text-orange-500 hover:bg-primary/8 ${desktopHoverReveal}`
                }
            >
                {manyFlags ? (
                    <span className={flagCountChip}>
                        <AlertTriangle size={12} strokeWidth={2.5} />
                        {flagCount}
                    </span>
                ) : (
                    <AlertTriangle size={13} strokeWidth={flagCount > 0 ? 2.5 : 2} className="shrink-0" />
                )}
            </button>
        </CustomTooltip>
    );
    const starButton = (
        <CustomTooltip content={enrollment.is_priority ? 'Remove priority' : 'Mark as priority'}>
            <button
                type="button"
                aria-label={enrollment.is_priority ? 'Remove priority' : 'Mark as priority'}
                onClick={e => {
                    e.stopPropagation();
                    togglePriority(enrollment.id, !!enrollment.is_priority);
                }}
                onPointerDown={e => e.stopPropagation()}
                className={enrollment.is_priority
                    ? `${iconBtnBase} text-warning hover:bg-warning/10`
                    : `${iconBtnCore} text-muted hover:text-warning hover:bg-primary/8 w-8 ${
                        showQuickMove
                            ? 'lg:w-[var(--card-btn-size)] lg:opacity-100 lg:pointer-events-auto'
                            : 'lg:w-0 lg:overflow-hidden lg:opacity-0 lg:pointer-events-none lg:group-hover:w-[var(--card-btn-size)] lg:group-hover:opacity-100 lg:group-hover:pointer-events-auto lg:group-focus-within:w-[var(--card-btn-size)] lg:group-focus-within:opacity-100 lg:group-focus-within:pointer-events-auto'
                    }`
                }
            >
                <Star size={13} fill={enrollment.is_priority ? 'currentColor' : 'none'} className="shrink-0" />
            </button>
        </CustomTooltip>
    );

    // The usual next step, one click/tap away (Invite and Confirm open their dialog first)
    const nextStep = status === 'requested'
        ? { label: 'Invite…', shortLabel: 'Invite', icon: <Send size={14} />, smallIcon: <Send size={13} className="shrink-0" />, target: 'invited' as const, tone: 'hover:text-status-invited hover:bg-info/10' }
        : status === 'invited'
            ? { label: 'Confirm…', shortLabel: 'Confirm', icon: <CheckCircle size={14} />, smallIcon: <CheckCircle size={13} className="shrink-0" />, target: 'confirmed' as const, tone: 'hover:text-status-confirmed hover:bg-success/10' }
            : status === 'confirmed'
                ? { label: 'Complete', shortLabel: 'Complete', icon: <GraduationCap size={14} />, smallIcon: <GraduationCap size={13} className="shrink-0" />, target: 'completed' as const, tone: 'hover:text-teal-600 dark:hover:text-teal-400 hover:bg-teal-500/10' }
                : null;
    const showTouchMenu = isMobile || !hasMouse;
    const getTouchMenuItems = (): MenuItem[] => {
        const deadline = status === 'invited'
            ? getInviteDeadline(enrollment.invited_at, enrollment.response_days, Date.now())
            : null;
        return [
            ...(onMoveStatus && nextStep ? [{ label: nextStep.label, icon: nextStep.icon, onSelect: () => onMoveStatus(enrollment.id, status, nextStep.target) }] : []),
            ...(onMoveStatus && status === 'confirmed' ? [{ label: 'Change date…', icon: <Calendar size={14} />, onSelect: () => onMoveStatus(enrollment.id, 'confirmed', 'confirmed') }] : []),
            ...(onEditCompletedDate && status === 'completed' ? [{ label: 'Edit completion date…', icon: <Calendar size={14} />, onSelect: () => onEditCompletedDate(enrollment) }] : []),
            ...(onMoveStatus && deadline?.isExpired ? [{ label: 'Invite again', icon: <Send size={14} />, onSelect: () => onMoveStatus(enrollment.id, status, 'invited') }] : []),
            ...(onMoveStatus && status === 'invited' && !deadline?.isExpired ? [{ label: 'Change invite date…', icon: <Calendar size={14} />, onSelect: () => onMoveStatus(enrollment.id, 'invited', 'invited') }] : []),
            ...(onChangeVariant ? [{ label: 'Change language…', icon: <Globe size={14} />, onSelect: () => onChangeVariant(enrollment) }] : []),
            ...(onCopyWhatsAppMessage && (status === 'invited' || status === 'confirmed') ? [{ label: 'Copy WhatsApp/SMS', icon: <MessageSquare size={14} />, onSelect: () => onCopyWhatsAppMessage(enrollment) }] : []),
            ...(onMoveStatus ? [{ label: 'Move to…', icon: <ArrowRightLeft size={14} />, onSelect: () => openQuickMove(moreMenuRef.current) }] : []),
            { label: enrollment.notes ? 'Edit note' : 'Add note', icon: <Pencil size={14} />, onSelect: startEditNote },
            { label: 'Student details', icon: <Info size={14} />, onSelect: () => onShowDetail?.(enrollment) },
            { label: flagCount > 0 ? `Student flags (${flagCount})` : 'Flag student', icon: <AlertTriangle size={14} />, onSelect: () => onFlagClick?.(enrollment) },
        ];
    };

    // On a completed card the course itself is one of them: it only counts with another one
    const showCompletedCount = completedCourses.some(c => status !== 'completed' || c.id !== enrollment.course_id);
    const hasEmail = Boolean(enrollment.students?.email?.trim());
    const courseLabel = getCoursePill(enrollment);
    const completedCount = showCompletedCount && (
        <button
            type="button"
            onClick={(e) => { e.stopPropagation(); setShowCompleted(true); }}
            onPointerDown={e => e.stopPropagation()}
            title={`Completed ${completedCourses.length} course${completedCourses.length > 1 ? 's' : ''}. Click to view.`}
            className="card-pill hit-area inline-flex items-center justify-center gap-0.5 h-[18px] px-1.5 text-[10px] leading-none font-semibold tabular-nums rounded-md text-status-requested bg-amber-500/12 hover:bg-amber-500/20 border border-amber-500/25 cursor-pointer shrink-0 transition-colors"
        >
            <Award size={10} strokeWidth={2.5} className="shrink-0" />
            {completedCourses.length}
        </button>
    );
    // Stage date — the most relevant date for the current status; all dates in the tooltip
    const dateLabel = (
        <CustomTooltip content={dateTooltip}>
            <span className="card-info ml-auto pl-1 text-[11px] text-muted whitespace-nowrap tabular-nums shrink-0 flex items-center gap-1">
                {stageDate}
            </span>
        </CustomTooltip>
    );

    return (
        // eslint-disable-next-line jsx-a11y-x/click-events-have-key-events, jsx-a11y-x/no-noninteractive-element-interactions -- pointer shortcut to select card; keyboard selection uses the avatar checkbox inside
        <div
            ref={isOverlay || isMobile ? undefined : dragRef}
            style={style}
            {...(isOverlay || isMobile ? {} : dragListeners)}
            // A group, not a button: the card holds buttons of its own, and the avatar selects it
            role="group"
            aria-label={fullName}
            className={`group relative enrollment-card ${virtualized || isOverlay ? 'contain-card' : 'cv-auto-card'} flex flex-col gap-1.5 px-2.5 ${wide ? 'py-1.5' : 'py-2'} rounded-xl border ${
                isOverlay
                    ? 'cursor-grabbing shadow-2xl ring-2 ring-brand-500 bg-surface z-100 scale-[1.02] transform-gpu'
                    : isMobile
                        ? ''
                        : 'cursor-grab'
            } ${isSelected
                ? 'border-brand-500 bg-brand-50/80 dark:bg-brand-500/10 shadow-md ring-1 ring-brand-500'
                : isDragging
                    ? 'border-border-subtle bg-surface/50'
                    : manyFlags
                        ? 'border-red-500/70 bg-red-50 dark:bg-red-500/10 hover:shadow-card hover:border-red-500'
                        : 'border-border-subtle bg-surface dark:bg-surface-elevated/70 shadow-2xs hover:shadow-card-hover hover:border-brand-500/40'
            } ${manyFlags ? 'inset-shadow-[4px_0_0_var(--color-red-500)]' : ''} ${isOverlay ? '' : 'card-transition'} ${isOverlay || isDragging || !playDropIn ? '' : 'animate-card-drop-in'}`}
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
            onClick={handleClick}
        >
            {/* Top block: Left rail (Avatar + queue/timer) & Right column (Name/Actions, Course+Badges, Contacts+Date) */}
            <div className="card-top flex items-start gap-2.5 min-w-0">
                <div className={`card-rail w-9 shrink-0 flex flex-col items-center ${wide ? 'gap-0.5' : 'gap-1'}`}>
                    {/* Avatar — initials, doubles as the selection checkbox */}
                    <button
                        type="button"
                        role="checkbox"
                        aria-checked={isSelected}
                        aria-label={`Select ${fullName}`}
                        onClick={e => {
                            e.stopPropagation();
                            select(e);
                        }}
                        onPointerDown={e => e.stopPropagation()}
                        className={`card-avatar relative ${wide ? 'w-8 h-7.5 text-xs' : 'w-9 h-9 text-[13px]'} rounded-lg flex items-center justify-center shrink-0 font-extrabold select-none transition-colors cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500 ${
                            isSelected ? 'bg-brand-500 text-white border border-brand-500' : cfg.pillBg
                        }`}
                    >
                        {isSelected ? (
                            <Check size={16} strokeWidth={3} />
                        ) : (
                            <>
                                <span className="group-hover:opacity-0 transition-opacity">{initials}</span>
                                <span className="absolute inset-0 m-auto w-4 h-4 rounded-sm border-2 border-current opacity-0 group-hover:opacity-60 transition-opacity" />
                            </>
                        )}
                    </button>

                    {/* Queue position sits cleanly below the avatar so it never covers initials or crowds row text */}
                    {status === 'requested' && queuePosition !== undefined && (
                        <span
                            title={queueDetail ? `Position in queue: ${queueDetail}` : 'Position in queue for this course'}
                            className="card-queue inline-flex items-center justify-center h-4 min-w-[24px] max-w-full px-1 rounded-md text-[10px] leading-none font-bold font-mono tabular-nums border border-violet-500/20 bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300"
                        >
                            #{queuePosition}
                        </span>
                    )}

                    {/* Invitation timer; an expired one invites the person again in one click */}
                    {status === 'invited' && enrollment.invited_at && (
                        <InviteExpiryBadge
                            enrollmentId={enrollment.id}
                            status={status}
                            fullName={fullName}
                            invitedAt={enrollment.invited_at}
                            responseDays={enrollment.response_days}
                            onMoveStatus={isOverlay ? undefined : onMoveStatus}
                        />
                    )}
                </div>

                {/* A size container: in narrow 4-column boards the contact row drops decorative icons so phone + date stay on one line */}
                <div className="flex-1 min-w-0 @container">
                    {/* Row 1: Name & in-flow actions (locked height so hover never overlaps Row 2 or shifts vertically) */}
                    <div className="card-row-top flex items-center gap-1 min-h-6 lg:min-h-[var(--card-btn-size)] min-w-0">
                        <div className="min-w-0 flex-1 flex items-center">
                            {onShowDetail && !isOverlay ? (
                                <button
                                    type="button"
                                    onClick={e => { e.stopPropagation(); onShowDetail(enrollment); }}
                                    onPointerDown={e => e.stopPropagation()}
                                    onTouchStart={e => e.stopPropagation()}
                                    title={`${fullName} — open student details`}
                                    className="card-title min-w-0 max-w-full text-left font-bold text-primary text-[13.5px] md:text-sm leading-tight truncate hover:text-brand-600 dark:hover:text-brand-400 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500 rounded-xs cursor-pointer"
                                >
                                    {fullName}
                                </button>
                            ) : (
                                <p className="card-title min-w-0 max-w-full font-bold text-primary text-[13.5px] md:text-sm leading-tight truncate" title={fullName}>
                                    {fullName}
                                </p>
                            )}
                            {wide && completedCount && <span className="ml-1.5 inline-flex shrink-0">{completedCount}</span>}
                        </div>

                        {wide && dateLabel}

                        <div
                            className={`card-actions-col flex items-center shrink-0 h-8 lg:h-[var(--card-btn-size)] rounded-lg ring-1 ring-inset transition-colors -my-1 lg:my-0 ${
                                showQuickMove
                                    ? 'ring-transparent lg:bg-surface-elevated/95 lg:ring-border-subtle/80 lg:px-0.5 lg:shadow-2xs'
                                    : 'ring-transparent lg:group-hover:bg-surface-elevated/95 lg:group-hover:ring-border-subtle/80 lg:group-hover:px-0.5 lg:group-hover:shadow-2xs lg:group-focus-within:bg-surface-elevated/95 lg:group-focus-within:ring-border-subtle/80 lg:group-focus-within:px-0.5 lg:group-focus-within:shadow-2xs'
                            }`}
                        >
                            {onMoveStatus && nextStep && (
                                <CustomTooltip content={nextStep.label}>
                                    <button
                                        type="button"
                                        aria-label={nextStep.label}
                                        onClick={e => { e.stopPropagation(); onMoveStatus(enrollment.id, status, nextStep.target); }}
                                        onPointerDown={e => e.stopPropagation()}
                                        className={`hidden lg:inline-flex ${desktopHoverBtnCore} text-muted ${nextStep.tone} ${desktopHoverReveal}`}
                                    >
                                        {nextStep.smallIcon}
                                    </button>
                                </CustomTooltip>
                            )}

                            {!enrollment.notes && (
                                <CustomTooltip content="Add note">
                                    <button
                                        type="button"
                                        aria-label="Add Note"
                                        onClick={handleStartEditNote}
                                        onPointerDown={e => e.stopPropagation()}
                                        className={`hidden lg:inline-flex ${desktopHoverBtnCore} ${desktopHoverIconTone} ${desktopHoverReveal}`}
                                    >
                                        <Pencil size={13} className="shrink-0" />
                                    </button>
                                </CustomTooltip>
                            )}

                            {onMoveStatus && (
                                <CustomTooltip content={status === 'confirmed' ? 'Move status or change date' : 'Move status'}>
                                    <button
                                        type="button"
                                        ref={quickMoveBtnRef}
                                        aria-label="Move status"
                                        onClick={handleOpenQuickMove}
                                        onPointerDown={e => e.stopPropagation()}
                                        className={`hidden lg:inline-flex ${desktopHoverBtnCore} ${
                                            showQuickMove
                                                ? 'text-brand-600 dark:text-brand-400 bg-brand-50 dark:bg-brand-500/10'
                                                : desktopHoverIconTone
                                        } ${desktopHoverReveal}`}
                                    >
                                        <ArrowRightLeft size={13} className="shrink-0" />
                                    </button>
                                </CustomTooltip>
                            )}

                            {flagButton}
                            {starButton}

                            {/* Touch screens: the less used actions in a menu (skipped on desktop mouse cards) */}
                            {showTouchMenu && (
                                <span ref={moreMenuRef} className="lg:hidden inline-flex">
                                    <StopCardEvents>
                                        <Menu
                                            label={`More actions for ${fullName}`}
                                            items={getTouchMenuItems}
                                            triggerClassName={iconBtn}
                                        >
                                            <MoreHorizontal size={15} />
                                        </Menu>
                                    </StopCardEvents>
                                </span>
                            )}
                        </div>
                    </div>

                    {/* Row 2: Course (coloured text), schedule & uniform inline status pills (wraps cleanly, never covered by Row 1 actions) */}
                    <div className={wide ? 'mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0' : 'contents'}>
                        <div className={`card-meta ${wide ? 'grow' : 'mt-0.5'} flex flex-wrap items-center gap-x-1.5 gap-y-1 min-w-0`}>
                            {/* Up to two lines: a long course name still shows its language */}
                            <span
                                title={courseLabel}
                                className={`card-course min-w-0 line-clamp-2 break-words text-xs font-medium leading-snug text-primary/75`}
                            >
                                {courseLabel}
                            </span>
                            {scheduleTooltip && (
                                <CustomTooltip content={scheduleTooltip}>
                                    <span className="card-schedule inline-flex items-center gap-1 shrink-0 text-[11px] font-medium text-muted whitespace-nowrap tabular-nums" data-testid="card-schedule">
                                        {scheduleNote ? <><Clock size={10} />{scheduleNote}</> : <MapPin size={10} aria-label="Place set" />}
                                    </span>
                                </CustomTooltip>
                            )}
                            {!wide && completedCount}
                            {!hasEmail && (
                                <span
                                    className="card-pill inline-flex items-center gap-0.5 h-[18px] px-1.5 rounded-md bg-warning/15 text-status-requested border border-warning/25 text-[10px] leading-none font-semibold whitespace-nowrap shrink-0"
                                    title="No email address on file — skipped by email actions"
                                >
                                    <AlertCircle size={10} className="shrink-0" /> No email
                                </span>
                            )}
                            {hasEmail && emailOptedOut && (
                                <span
                                    className="card-pill inline-flex items-center gap-0.5 h-[18px] px-1.5 rounded-md bg-danger/12 text-status-rejected border border-danger/20 text-[10px] leading-none font-semibold whitespace-nowrap shrink-0"
                                    title="Unsubscribed from emails — skipped automatically"
                                >
                                    <MailX size={10} className="shrink-0" /> Unsub
                                </span>
                            )}
                            <AreaBadge area={area} variant="card" />
                            <EligibilityBadge eligibility={eligibility?.eligibility} reason={eligibility?.reason} variant="card" />
                        </div>

                        {/* Row 3: Contacts & stage date; in a wide card they close row 2 and the date is next to the name */}
                        <div className={`card-contact ${wide ? '' : 'mt-1 lg:mt-0.5'} flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xs min-w-0`}>
                            {enrollment.students?.phone && (() => {
                                const rawPhone = enrollment.students.phone;
                                const baseWaUrl = formatPhoneForWhatsApp(rawPhone);
                                const hasWaTemplate = status === 'confirmed' || status === 'invited';
                                const telUrl = formatPhoneForCall(rawPhone);
                                const handleWhatsAppClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
                                    e.stopPropagation();
                                    if (!hasWaTemplate) return;
                                    const waTemplateText = status === 'confirmed'
                                        ? formatWhatsAppReminderMessage({
                                            courseName: courseLabel,
                                            date: enrollment.confirmed_date || enrollment.invited_date,
                                            session,
                                        })
                                        : formatWhatsAppInviteMessage({
                                            courseName: courseLabel,
                                            dates: enrollment.invited_dates?.length
                                                ? enrollment.invited_dates
                                                : enrollment.invited_date ? [enrollment.invited_date] : [],
                                            sessions: session ? [session] : null,
                                            responseDays: enrollment.response_days,
                                            isFollowUp: true,
                                        });
                                    if (!waTemplateText) return;
                                    const templatedUrl = formatWhatsAppUrlWithText(rawPhone, waTemplateText);
                                    if (templatedUrl) {
                                        e.preventDefault();
                                        window.open(templatedUrl, '_blank', 'noopener,noreferrer');
                                    }
                                };
                                return (
                                    <>
                                        {telUrl ? (
                                            <a
                                                href={telUrl}
                                                onClick={e => {
                                                    e.stopPropagation();
                                                    // A computer has nothing to call with: the number is copied instead
                                                    if (copiesContact) {
                                                        e.preventDefault();
                                                        copyPhone(formatPhoneDisplay(rawPhone));
                                                    }
                                                }}
                                                onPointerDown={e => e.stopPropagation()}
                                                onTouchStart={e => e.stopPropagation()}
                                                className={`card-phone hit-area flex items-center gap-1 min-w-0 h-5 font-medium tabular-nums hover:underline transition-colors mr-0.5 @max-2xs:mr-0 ${phoneCopied ? 'text-status-confirmed' : 'text-primary hover:text-blue-600 dark:hover:text-blue-400'}`}
                                                title={copiesContact ? 'Click to copy the number' : 'Click to call'}
                                            >
                                                <Phone size={11} className={`shrink-0 text-primary/50 ${narrowHidden}`} />
                                                <span className="truncate" aria-live="polite">{phoneCopied ? 'Copied' : formatPhoneDisplay(rawPhone)}</span>
                                            </a>
                                        ) : (
                                            <span className="card-phone flex items-center gap-1 min-w-0 h-5 tabular-nums text-primary mr-0.5 @max-2xs:mr-0" title={rawPhone}>
                                                <Phone size={11} className={`shrink-0 text-primary/50 ${narrowHidden}`} />
                                                <span className="truncate">{formatPhoneDisplay(rawPhone)}</span>
                                            </span>
                                        )}
                                        {baseWaUrl && (
                                            <CustomTooltip content={hasWaTemplate ? `WhatsApp with ${status === 'confirmed' ? 'reminder' : 'follow-up'} message` : 'Chat on WhatsApp'}>
                                                <a
                                                    href={baseWaUrl}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    onClick={handleWhatsAppClick}
                                                    onPointerDown={e => e.stopPropagation()}
                                                    onTouchStart={e => e.stopPropagation()}
                                                    className={`${contactBtn} text-status-confirmed hover:bg-emerald-500/15`}
                                                    aria-label="Chat on WhatsApp"
                                                >
                                                    <MessageSquare size={12.5} />
                                                </a>
                                            </CustomTooltip>
                                        )}
                                    </>
                                );
                            })()}

                            {enrollment.students?.email && (
                                <CustomTooltip content={emailCopied ? 'Copied!' : copiesContact ? `${enrollment.students.email} (click to copy)` : enrollment.students.email}>
                                    <a
                                        href={`mailto:${enrollment.students.email}`}
                                        onClick={e => {
                                            e.stopPropagation();
                                            if (copiesContact) {
                                                e.preventDefault();
                                                copyEmail(enrollment.students!.email!);
                                            }
                                        }}
                                        onPointerDown={e => e.stopPropagation()}
                                        onTouchStart={e => e.stopPropagation()}
                                        className={`${contactBtn} ${emailCopied ? 'text-status-confirmed bg-success/10' : 'text-primary/60 hover:text-brand-600 dark:hover:text-brand-400 hover:bg-primary/8'}`}
                                        aria-label={copiesContact ? `Copy email ${enrollment.students.email}` : `Send email to ${enrollment.students.email}`}
                                    >
                                        {emailCopied ? <Check size={12.5} strokeWidth={2.5} /> : <Mail size={12.5} />}
                                    </a>
                                </CustomTooltip>
                            )}

                            {!wide && dateLabel}
                        </div>
                    </div>
                </div>
            </div>

            {/* Full-width Note strip (3 lines in comfortable, 1 crisp line in compact; hover shows full text) */}
            {enrollment.notes && !isEditingNote && (
                <CustomTooltip content={<><span className="whitespace-pre-wrap">{enrollment.notes}</span>{'\n'}<span className="text-xs text-primary/50">Click to edit</span></>}>
                    <button
                        type="button"
                        onClick={handleStartEditNote}
                        onPointerDown={e => e.stopPropagation()}
                        className="card-note group/note w-full flex items-start gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-500/10 hover:bg-amber-500/18 text-xs leading-snug text-status-requested transition-colors text-left cursor-pointer min-w-0"
                    >
                        <Pencil size={11} className="shrink-0 mt-[2.5px] opacity-80 group-hover/note:opacity-100 text-status-requested" />
                        <span className="card-note-text min-w-0 flex-1 line-clamp-3 break-words">{enrollment.notes}</span>
                    </button>
                </CustomTooltip>
            )}

            {/* Full-width Inline Quick Note Editor */}
            {isEditingNote && (
                // eslint-disable-next-line jsx-a11y-x/click-events-have-key-events, jsx-a11y-x/no-static-element-interactions -- event-bubbling barrier so clicks inside the editor do not select the card
                <div
                    className="p-2 rounded-lg bg-surface-elevated border border-amber-500/40 shadow-card animate-fadeIn cursor-default select-text"
                    onClick={e => e.stopPropagation()}
                    onPointerDown={e => e.stopPropagation()}
                >
                    <div className="flex items-center justify-between mb-1.5">
                        <span className="text-xs font-bold uppercase tracking-wider text-status-requested flex items-center gap-1">
                            <Pencil size={10} /> Quick Note
                        </span>
                        <span className="text-xs text-muted font-mono">↵ Save · Esc Cancel</span>
                    </div>
                    <textarea
                        ref={noteInputRef}
                        value={noteDraft}
                        onChange={e => setNoteDraft(e.target.value)}
                        onKeyDown={handleNoteKeyDown}
                        placeholder="Add quick note for this student..."
                        rows={2}
                        className="w-full text-xs p-2 bg-background border border-border-subtle rounded-lg text-primary placeholder:text-muted focus:outline-hidden focus:border-brand-500 focus:ring-1 focus:ring-brand-500 resize-none font-sans"
                    />
                    <div className="flex items-center justify-end gap-1.5 mt-1.5">
                        <button
                            type="button"
                            onClick={handleCancelNote}
                            disabled={isSavingNote}
                            className="px-2.5 py-1 text-xs font-medium text-muted hover:text-primary rounded-lg hover:bg-surface transition-colors cursor-pointer"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={() => handleSaveNote()}
                            disabled={isSavingNote}
                            className="flex items-center gap-1 px-3 py-1 text-xs font-semibold text-white bg-brand-500 hover:bg-brand-600 active:bg-brand-700 disabled:opacity-50 rounded-lg shadow-2xs transition-colors cursor-pointer"
                        >
                            <Check size={12} />
                            Save
                        </button>
                    </div>
                </div>
            )}

            {/* Full-width Pending Completion Approval Highlight (clickable to open Pending Approvals modal) */}
            {enrollment.completion_request_status === 'pending' && (
                onOpenApprovals && !isOverlay ? (
                    <button
                        type="button"
                        onClick={e => { e.stopPropagation(); onOpenApprovals(); }}
                        onPointerDown={e => e.stopPropagation()}
                        onTouchStart={e => e.stopPropagation()}
                        title="Review pending completion approvals"
                        className="w-full flex items-center gap-1.5 px-2 py-1 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 rounded-md text-status-requested text-xs font-semibold shadow-2xs transition-colors text-left cursor-pointer"
                    >
                        <Clock size={11} className="shrink-0" />
                        <span className="truncate">
                            Completion requested for <strong>{formatDisplayDate(enrollment.pending_completion_date)}</strong>
                            {enrollment.completion_requested_by ? ` (${enrollment.completion_requested_by})` : ''}
                        </span>
                    </button>
                ) : (
                    <div className="flex items-center gap-1.5 px-2 py-1 bg-amber-500/15 border border-amber-500/40 rounded-md text-status-requested text-xs font-semibold shadow-2xs">
                        <Clock size={11} className="shrink-0" />
                        <span className="truncate">
                            Completion requested for <strong>{formatDisplayDate(enrollment.pending_completion_date)}</strong>
                            {enrollment.completion_requested_by ? ` (${enrollment.completion_requested_by})` : ''}
                        </span>
                    </div>
                )
            )}

            {/* Completed Courses dialog */}
            {completedMount.mounted && (
                <StopCardEvents>
                    <DialogLayer
                        open={showCompleted}
                        onClose={() => setShowCompleted(false)}
                        label="Completed Courses"
                        className="z-9999 flex items-center justify-center p-4"
                        panelClassName="bg-surface border border-border-subtle rounded-2xl shadow-float p-5 w-full max-w-sm cursor-default"
                    >
                        <div className="flex items-center gap-3 mb-4">
                            <div className="p-2.5 bg-warning/10 rounded-xl text-amber-500">
                                <Award size={22} strokeWidth={2.5} />
                            </div>
                            <div>
                                <h3 className="font-bold text-primary">Completed Courses</h3>
                                <p className="text-xs text-muted mt-0.5">
                                    {enrollment.students?.first_name} {enrollment.students?.last_name} has completed {completedCourses.length} course{completedCourses.length > 1 ? 's' : ''}
                                </p>
                            </div>
                        </div>
                        
                        <div className="space-y-2 max-h-[60vh] overflow-y-auto pr-1">
                            {completedCourses.map(c => (
                                <div key={c.id} className="flex items-center gap-2.5 bg-surface-elevated/60 p-3 rounded-xl border border-border-subtle shadow-xs">
                                    <div className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
                                    <span className="text-[13px] font-bold text-primary">{c.name}</span>
                                </div>
                            ))}
                        </div>
                        
                        <div className="mt-5 text-right">
                            <button
                                onClick={(e) => { e.stopPropagation(); setShowCompleted(false); }}
                                className="px-4 py-2 text-sm font-semibold text-white bg-amber-500 hover:bg-amber-600 rounded-xl transition-all shadow-xs active:scale-[0.98]"
                            >
                                Close
                            </button>
                        </div>
                    </DialogLayer>
                </StopCardEvents>
            )}

            {/* Quick move: an action sheet on phones */}
            {moveSheetMount.mounted && (
                <StopCardEvents>
                    <DialogLayer
                        open={showQuickMove && isSmallScreen}
                        onClose={() => setShowQuickMove(false)}
                        label="Move to Status"
                        className="z-9999 flex items-end justify-center"
                        backdropClassName="bg-black/60"
                        panelClassName="w-full max-w-lg bg-surface border-t border-border-subtle rounded-t-2xl shadow-float p-4 pb-6 space-y-3 max-h-[85vh] flex flex-col"
                        enter="animate-sheetSlideUp"
                        exit="animate-sheetSlideDown"
                    >
                        {/* Drag Handle Bar */}
                        <button
                            type="button"
                            aria-label="Close move sheet"
                            className="block w-12 h-1.5 bg-muted/30 rounded-full mx-auto cursor-pointer border-0 p-0"
                            onClick={() => setShowQuickMove(false)}
                        />

                        {/* Sheet Header */}
                        <div className="flex items-center justify-between px-1 pb-2 border-b border-border-subtle">
                            <div>
                                <h3 className="text-sm font-bold text-primary">Move to Status</h3>
                                <p className="text-xs text-muted truncate max-w-[260px]">
                                    {enrollment.students?.first_name} {enrollment.students?.last_name} • Current: <span className="font-semibold text-primary">{cfg.label}</span>
                                </p>
                            </div>
                            <button
                                onClick={() => setShowQuickMove(false)}
                                className="p-1.5 rounded-full text-muted hover:text-primary hover:bg-surface-elevated transition-colors"
                                aria-label="Close"
                            >
                                <X size={16} />
                            </button>
                        </div>

                        {/* Status Option Buttons */}
                        <div className="py-1 space-y-2 overflow-y-auto flex-1">
                            {(status === 'confirmed' || status === 'invited') && (
                                <button
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        setShowQuickMove(false);
                                        onMoveStatus?.(enrollment.id, status, status);
                                    }}
                                    className="w-full flex items-center justify-between px-3.5 py-3 rounded-xl border border-brand-500/30 bg-brand-500/10 text-brand-700 dark:text-brand-300 text-sm font-semibold transition-all active:scale-[0.98] text-left cursor-pointer min-h-[48px]"
                                >
                                    <div className="flex items-center gap-2.5">
                                        <span className="p-1.5 rounded-lg bg-white/20 dark:bg-black/20 shrink-0">
                                            <Calendar size={14} />
                                        </span>
                                        <span>{status === 'confirmed' ? 'Change course date…' : 'Re-invite / change date…'}</span>
                                    </div>
                                    <span className="text-xs font-normal opacity-70">Reschedule</span>
                                </button>
                            )}
                            {MOVE_TARGETS.map(st => {
                                if (st === status) return null;
                                const stCfg = STATUS_CONFIG[st];
                                if (!stCfg) return null;
                                return (
                                    <button
                                        key={st}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setShowQuickMove(false);
                                            onMoveStatus?.(enrollment.id, status, st);
                                        }}
                                        className={`w-full flex items-center justify-between px-3.5 py-3 rounded-xl border border-border-subtle text-sm font-semibold transition-all active:scale-[0.98] ${stCfg.bg} ${stCfg.color} hover:shadow-2xs text-left cursor-pointer min-h-[48px]`}
                                    >
                                        <div className="flex items-center gap-2.5">
                                            <span className="p-1.5 rounded-lg bg-white/20 dark:bg-black/20 shrink-0">
                                                {stCfg.icon}
                                            </span>
                                            <span>{stCfg.label}</span>
                                        </div>
                                        <span className="text-xs font-normal opacity-70">Tap to move</span>
                                    </button>
                                );
                            })}
                        </div>

                        {/* Cancel Button */}
                        <button
                            type="button"
                            onClick={() => setShowQuickMove(false)}
                            className="w-full py-3 text-sm font-bold text-muted hover:text-primary bg-surface hover:bg-surface-elevated border border-border-strong rounded-xl transition-all active:scale-[0.98] mt-2"
                        >
                            Cancel
                        </button>
                    </DialogLayer>
                </StopCardEvents>
            )}

            {/* Quick move: a dropdown on larger screens */}
            {showQuickMove && !isSmallScreen && popoverPos && (
                <StopCardEvents>
                    {createPortal(
                        <>
                            <div
                                aria-hidden="true"
                                className="fixed inset-0 z-9999 bg-transparent"
                                onClick={() => setShowQuickMove(false)}
                            />
                            <div
                                role="dialog"
                                aria-label="Move to Status"
                                style={{
                                    position: 'fixed',
                                    top: `${popoverPos.top}px`,
                                    left: `${popoverPos.left}px`,
                                }}
                                className={`w-44 bg-surface border border-border-subtle rounded-xl shadow-float p-1.5 space-y-1 z-10000 animate-popoverScaleIn ${popoverPos?.isAbove ? 'origin-bottom-right' : 'origin-top-right'}`}
                            >
                                <div className="px-2 py-1 text-xs font-bold text-muted uppercase tracking-wider border-b border-border-subtle flex justify-between items-center">
                                    <span>Move to Status</span>
                                    <button
                                        type="button"
                                        aria-label="Close"
                                        onClick={() => setShowQuickMove(false)}
                                        className="text-muted hover:text-primary p-0.5 rounded-sm transition-colors"
                                    >
                                        <X size={12} />
                                    </button>
                                </div>
                                <div className="py-1 space-y-0.5 overflow-y-auto">
                                    {(status === 'confirmed' || status === 'invited') && (
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setShowQuickMove(false);
                                                onMoveStatus?.(enrollment.id, status, status);
                                            }}
                                            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-brand-600 dark:text-brand-400 hover:bg-brand-500/10 transition-colors text-left cursor-pointer border-b border-border-subtle/70 mb-1 pb-2"
                                        >
                                            <Calendar size={13} className="shrink-0" />
                                            <span>{status === 'confirmed' ? 'Change date…' : 'Re-invite / date…'}</span>
                                        </button>
                                    )}
                                    {status === 'completed' && onEditCompletedDate && (
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setShowQuickMove(false);
                                                onEditCompletedDate(enrollment);
                                            }}
                                            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-brand-600 dark:text-brand-400 hover:bg-brand-500/10 transition-colors text-left cursor-pointer border-b border-border-subtle/70 mb-1 pb-2"
                                        >
                                            <Calendar size={13} className="shrink-0" />
                                            <span>Edit completion date…</span>
                                        </button>
                                    )}
                                    {MOVE_TARGETS.map(st => {
                                        if (st === status) return null;
                                        const stCfg = STATUS_CONFIG[st];
                                        if (!stCfg) return null;
                                        return (
                                            <button
                                                type="button"
                                                key={st}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setShowQuickMove(false);
                                                    onMoveStatus?.(enrollment.id, status, st);
                                                }}
                                                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-primary hover:bg-surface-elevated active:bg-brand-500/10 transition-colors text-left cursor-pointer"
                                            >
                                                <span className={`${stCfg.color} flex items-center`}>{stCfg.icon}</span>
                                                <span>{stCfg.label}</span>
                                            </button>
                                        );
                                    })}
                                    {(onChangeVariant || (onCopyWhatsAppMessage && (status === 'invited' || status === 'confirmed'))) && (
                                        <div className="pt-1 mt-1 border-t border-border-subtle/70 space-y-0.5">
                                            {onChangeVariant && (
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        setShowQuickMove(false);
                                                        onChangeVariant(enrollment);
                                                    }}
                                                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-primary hover:bg-surface-elevated transition-colors text-left cursor-pointer"
                                                >
                                                    <Globe size={13} className="shrink-0 text-violet-500" />
                                                    <span>Change language…</span>
                                                </button>
                                            )}
                                            {onCopyWhatsAppMessage && (status === 'invited' || status === 'confirmed') && (
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        setShowQuickMove(false);
                                                        onCopyWhatsAppMessage(enrollment);
                                                    }}
                                                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-primary hover:bg-surface-elevated transition-colors text-left cursor-pointer"
                                                >
                                                    <MessageSquare size={13} className="shrink-0 text-status-confirmed" />
                                                    <span>Copy WhatsApp/SMS</span>
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </div>
                        </>,
                        document.body
                    )}
                </StopCardEvents>
            )}
        </div>
    );
};

const stopEvent = (e: SyntheticEvent) => e.stopPropagation();

/**
 * A dialog portaled out of a card still bubbles React events to the card: keep its clicks and
 * presses from starting a drag or a card action. (Keys still bubble: Escape is handled on document.)
 */
function StopCardEvents({ children }: { children: ReactNode }) {
    // eslint-disable-next-line jsx-a11y-x/click-events-have-key-events, jsx-a11y-x/no-static-element-interactions -- event-bubbling barrier for portaled dialogs inside a clickable/draggable card
    return <span className="contents" onClick={stopEvent} onPointerDown={stopEvent} onTouchStart={stopEvent}>{children}</span>;
}

const sameCardData = (prev: EnrollmentCardProps, next: EnrollmentCardProps) =>
    prev.enrollment === next.enrollment &&
    prev.status === next.status &&
    prev.isSelected === next.isSelected &&
    prev.queuePosition === next.queuePosition &&
    prev.queueDetail === next.queueDetail &&
    prev.isOverlay === next.isOverlay &&
    prev.virtualized === next.virtualized &&
    prev.onUpdateNote === next.onUpdateNote &&
    prev.onEditCompletedDate === next.onEditCompletedDate &&
    prev.onChangeVariant === next.onChangeVariant &&
    prev.onCopyWhatsAppMessage === next.onCopyWhatsAppMessage &&
    prev.emailOptedOut === next.emailOptedOut &&
    prev.area === next.area &&
    prev.eligibility === next.eligibility &&
    prev.onOpenApprovals === next.onOpenApprovals &&
    prev.session === next.session &&
    prev.wide === next.wide &&
    (prev.studentFlags?.length || 0) === (next.studentFlags?.length || 0) &&
    (prev.completedCourses?.length || 0) === (next.completedCourses?.length || 0);

const MemoCardBody = memo(EnrollmentCardBody, (prev, next) =>
    sameCardData(prev, next) &&
    prev.isMobile === next.isMobile &&
    prev.isEditingNote === next.isEditingNote &&
    prev.isDragging === next.isDragging &&
    prev.dragRef === next.dragRef &&
    prev.dragListeners === next.dragListeners
);

/**
 * Thin wrapper that owns the dnd-kit subscription. `useDraggable` re-renders every card whenever
 * the drag context changes (drag start, hovering a new column, drop) — and the dragged card on every
 * pointer move — bypassing `memo`. Keeping that here means only this few-line component re-renders;
 * the heavy card body is skipped unless its own data or drag state actually changed.
 */
function DraggableEnrollmentCard(props: EnrollmentCardProps) {
    const isMobile = useIsMobile();
    const [isEditingNote, setIsEditingNote] = useState(false);
    const draggableData = useMemo(() => ({ status: props.status }), [props.status]);

    const { listeners, setNodeRef, isDragging } = useDraggable({
        id: props.enrollment.id,
        data: draggableData,
        disabled: isMobile || isEditingNote
    });

    return (
        <MemoCardBody
            {...props}
            isMobile={isMobile}
            isEditingNote={isEditingNote}
            setIsEditingNote={setIsEditingNote}
            dragRef={setNodeRef}
            dragListeners={listeners}
            isDragging={isDragging}
        />
    );
}

function EnrollmentCard(props: EnrollmentCardProps) {
    if (props.isOverlay) {
        return (
            <OverlayCardPreview
                enrollment={props.enrollment}
                status={props.status}
                isSelected={props.isSelected}
                studentFlags={props.studentFlags}
                session={props.session}
            />
        );
    }
    return <DraggableEnrollmentCard {...props} />;
}

export default memo(EnrollmentCard, sameCardData);
