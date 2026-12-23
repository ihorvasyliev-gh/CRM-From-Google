// Shared by the Outcomes graduates table and the External lists (OutreachLists).
import { memo, useState, useEffect, type MouseEvent } from 'react';
import { AlertCircle, Briefcase, CheckCircle, Loader2, Mail, MailX, Phone, PhoneMissed, PhoneOutgoing, Send, X } from 'lucide-react';
import { formatDisplayDate } from '../lib/dateUtils';
import { employmentTypeLabel, type OutcomeTrackingStatus } from '../lib/employmentTypes';
import { formatPhoneDisplay, formatPhoneForCall } from '../lib/contactUtils';
import { formatClaimAge, formatClaimerShortName, type OutcomeCallClaim } from '../lib/callClaims';
import { useIsMobile } from '../hooks/useScreenSize';
import { useNowMinute } from '../hooks/useNow';

const pillCls = 'inline-flex items-center gap-1 text-xs font-bold px-2 py-0.5 rounded-full';

/** A computer with a mouse (not a phone or a tablet): a click on a phone number copies it there. */
function hasMouse(): boolean {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
    return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

export function TrackingBadge({ status }: { status: OutcomeTrackingStatus }) {
    if (status === 'responded') return <span className={`${pillCls} bg-success/15 text-status-confirmed`}><CheckCircle size={10} /> Responded</span>;
    if (status === 'pending') return <span className={`${pillCls} bg-info/15 text-status-invited whitespace-nowrap`}><Send size={10} /> Pending</span>;
    return <span className={`${pillCls} bg-muted/15 text-muted whitespace-nowrap`}><Mail size={10} /> Not contacted</span>;
}

export function EmploymentBadge({ status, row }: {
    status: OutcomeTrackingStatus;
    row: { is_working: boolean | null; employment_type: string | null; field_of_work: string | null };
}) {
    const typeLabel = employmentTypeLabel(row.employment_type);

    if (status === 'responded' && row.is_working === true) {
        return (
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span className={`${pillCls} bg-success/15 text-status-confirmed`}>
                    <Briefcase size={10} /> Working{typeLabel ? ` · ${typeLabel}` : ''}
                </span>
                {row.field_of_work && <span className="text-xs text-muted">in {row.field_of_work}</span>}
            </div>
        );
    }

    if (status === 'responded' && row.is_working === false) {
        return <span className={`${pillCls} bg-orange-500/15 text-orange-800 dark:text-orange-300`}>Not working</span>;
    }

    if (status === 'pending' && row.is_working === false) {
        return (
            <span
                className={`${pillCls} font-semibold border border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300`}
                title="Previously answered Not working — awaiting follow-up reply"
            >
                Previously: Not working
            </span>
        );
    }

    if (status === 'pending' && row.is_working === true) {
        return (
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span
                    className={`${pillCls} font-semibold border border-success/30 bg-success/10 text-status-confirmed`}
                    title="Previously answered Working — awaiting follow-up reply"
                >
                    <Briefcase size={10} /> Previously: Working{typeLabel ? ` · ${typeLabel}` : ''}
                </span>
                {row.field_of_work && <span className="text-xs text-muted">in {row.field_of_work}</span>}
            </div>
        );
    }

    return <span className="text-xs text-muted italic">No data</span>;
}

/**
 * "Called, no answer" mark for a row that hasn't answered the survey. It never changes
 * the tracking status: it only shows who was already phoned, and when. Click to set or clear.
 */
export function CallMarkButton({ status, calledAt, busy, onToggle, name }: {
    status: OutcomeTrackingStatus;
    calledAt: string | null | undefined;
    busy?: boolean;
    onToggle: () => void;
    name: string;
}) {
    if (status === 'responded') return null;
    const click = (e: MouseEvent) => { e.stopPropagation(); if (!busy) onToggle(); };
    if (calledAt) {
        return (
            <button
                type="button"
                onClick={click}
                disabled={busy}
                aria-pressed="true"
                aria-label={`${name}: called, no answer on ${formatDisplayDate(calledAt)}. Click to clear`}
                title="Called, didn't pick up. Click to clear"
                className={`${pillCls} bg-warning/15 text-status-requested hover:bg-warning/25 transition-colors disabled:opacity-60`}
            >
                {busy ? <Loader2 size={10} className="animate-spin" /> : <PhoneMissed size={10} />} No answer · {formatDisplayDate(calledAt)}
            </button>
        );
    }
    return (
        <button
            type="button"
            onClick={click}
            disabled={busy}
            aria-pressed="false"
            aria-label={`Mark ${name} as called, no answer`}
            title="Phoned and they didn't pick up? Mark it here (the status stays as it is)"
            className={`${pillCls} whitespace-nowrap font-semibold border border-dashed border-border-strong text-muted hover:text-primary hover:border-brand-500/50 transition-colors disabled:opacity-60`}
        >
            {busy ? <Loader2 size={10} className="animate-spin" /> : <PhoneMissed size={10} />} Mark no answer
        </button>
    );
}

/**
 * Shows a formatted phone number. On desktop (with a mouse) clicking copies it to the
 * clipboard and briefly displays "Copied"; on mobile/touch it dials via tel:.
 */
export function PhoneLink({
    phone,
    onInteract,
    blockedByColleague = false,
}: {
    phone: string | null | undefined;
    /** Called when the user clicks to copy (desktop) or tap to dial (mobile). */
    onInteract?: () => void;
    /** When true, intercepts the click so the parent can show a takeover confirmation first. */
    blockedByColleague?: boolean;
}) {
    const isMobile = useIsMobile();
    const [phoneCopied, setPhoneCopied] = useState(false);

    useEffect(() => {
        if (!phoneCopied) return;
        const timer = setTimeout(() => setPhoneCopied(false), 1500);
        return () => clearTimeout(timer);
    }, [phoneCopied]);

    if (!phone?.trim()) return null;

    const display = formatPhoneDisplay(phone);
    const telUrl = formatPhoneForCall(phone);
    const copiesPhone = !isMobile && hasMouse();

    const copyPhone = (number: string) => {
        navigator.clipboard?.writeText(number)
            .then(() => setPhoneCopied(true))
            .catch(() => { /* the number stays visible to copy by hand */ });
    };

    if (telUrl) {
        return (
            <a
                href={telUrl}
                onClick={e => {
                    e.stopPropagation();
                    if (blockedByColleague) {
                        e.preventDefault();
                        onInteract?.();
                        return;
                    }
                    if (copiesPhone) {
                        e.preventDefault();
                        copyPhone(display);
                    }
                    onInteract?.();
                }}
                className={`inline-flex items-center gap-1 text-xs tabular-nums transition-colors truncate ${
                    phoneCopied ? 'text-status-confirmed font-semibold' : 'text-muted hover:text-brand-500'
                }`}
                title={
                    blockedByColleague
                        ? 'A colleague is currently calling this person'
                        : copiesPhone
                            ? 'Click to copy the number'
                            : 'Click to call'
                }
            >
                <Phone size={10} className="shrink-0" />
                <span className="truncate" aria-live="polite">{phoneCopied ? 'Copied' : display}</span>
            </a>
        );
    }

    return (
        <span className="inline-flex items-center gap-1 text-xs tabular-nums text-muted truncate" title={phone}>
            <Phone size={10} className="shrink-0" />
            <span className="truncate">{display}</span>
        </span>
    );
}

/**
 * Live presence pill shown on a row while someone is actively calling that person.
 * Own claim includes an inline release (×) button; colleague claim shows who & since when.
 */
export const CallClaimBadge = memo(function CallClaimBadge({
    claim,
    isMine,
    nowMs,
    onRelease,
    onTakeOver,
}: {
    claim: OutcomeCallClaim;
    isMine: boolean;
    nowMs?: number;
    onRelease?: () => void;
    onTakeOver?: () => void;
}) {
    const tickNow = useNowMinute(true);
    const effectiveNow = nowMs !== undefined ? Math.max(tickNow, nowMs) : tickNow;
    const shortName = formatClaimerShortName(claim.claimer_name);
    const age = formatClaimAge(claim.claimed_at, effectiveNow);

    if (isMine) {
        return (
            <span
                className="inline-flex items-center gap-1 text-[11px] font-bold pl-2 pr-1 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 shrink-0"
                title={`Claimed by you (${age}) — colleagues see this person as in progress`}
            >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping-few shrink-0" aria-hidden />
                <span>You&apos;re calling</span>
                {onRelease && (
                    <button
                        type="button"
                        onClick={e => {
                            e.stopPropagation();
                            onRelease();
                        }}
                        aria-label="Release call claim"
                        title="Release claim"
                        className="ml-0.5 p-0.5 rounded-full hover:bg-emerald-500/20 transition-colors cursor-pointer"
                    >
                        <X size={10} />
                    </button>
                )}
            </span>
        );
    }

    if (onTakeOver) {
        return (
            <button
                type="button"
                onClick={e => {
                    e.stopPropagation();
                    onTakeOver();
                }}
                title={`${claim.claimer_name || shortName} started calling ${age}. Click to take over if needed.`}
                className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/35 hover:bg-amber-500/25 transition-colors shrink-0 cursor-pointer"
            >
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-ping-few shrink-0" aria-hidden />
                <span>Calling · {shortName}</span>
            </button>
        );
    }

    return (
        <span
            title={`${claim.claimer_name || shortName} started calling ${age}`}
            className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/35 shrink-0"
        >
            <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-ping-few shrink-0" aria-hidden />
            <span>Calling · {shortName}</span>
        </span>
    );
});

/**
 * Compact desktop action button so someone reading a number off-screen to dial on a desk phone
 * can claim/release a row in one click without needing to copy the number or open Edit.
 */
export function CallingToggleButton({
    name,
    isMine,
    colleagueClaim,
    busy,
    onToggle,
}: {
    name: string;
    isMine: boolean;
    colleagueClaim: OutcomeCallClaim | null;
    busy?: boolean;
    onToggle: () => void;
}) {
    const click = (e: MouseEvent) => {
        e.stopPropagation();
        if (!busy) onToggle();
    };

    if (isMine) {
        return (
            <button
                type="button"
                onClick={click}
                disabled={busy}
                aria-pressed="true"
                aria-label={`Release call lock for ${name}`}
                title="You're calling this person — click to release"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
            >
                {busy ? <Loader2 size={12} className="animate-spin" /> : <PhoneOutgoing size={12} />}
                <span className="hidden lg:inline">Calling</span>
                <X size={11} className="opacity-75" />
            </button>
        );
    }

    if (colleagueClaim) {
        const shortName = formatClaimerShortName(colleagueClaim.claimer_name);
        return (
            <button
                type="button"
                onClick={click}
                disabled={busy}
                aria-label={`${shortName} is calling ${name}. Click to take over`}
                title={`${colleagueClaim.claimer_name || shortName} is calling — click to take over`}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-amber-800 dark:text-amber-300 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
            >
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-ping-few shrink-0" aria-hidden />
                <span className="hidden lg:inline">{shortName}</span>
            </button>
        );
    }

    return (
        <button
            type="button"
            onClick={click}
            disabled={busy}
            aria-pressed="false"
            aria-label={`Mark ${name} as currently calling`}
            title="Dialing on a separate phone? Click to mark as calling so colleagues don't call at the same time"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-muted hover:text-emerald-700 dark:hover:text-emerald-300 bg-surface-elevated/60 hover:bg-emerald-500/10 border border-border-subtle hover:border-emerald-500/35 rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
        >
            {busy ? <Loader2 size={12} className="animate-spin" /> : <PhoneOutgoing size={12} />}
            <span className="hidden lg:inline">Call</span>
        </button>
    );
}

/** Subtle status badge when a person cannot be emailed (missing email or unsubscribed). */
export function EmailStatusBadges({ email, optedOut }: { email?: string | null; optedOut?: boolean }) {
    if (!email?.trim()) {
        return (
            <span
                className={`${pillCls} bg-warning/15 text-status-requested font-semibold`}
                title="No email address on file — skipped automatically"
            >
                <AlertCircle size={10} /> No email
            </span>
        );
    }
    if (optedOut) {
        return (
            <span
                className={`${pillCls} bg-danger/10 text-status-rejected font-semibold`}
                title="Unsubscribed from emails — skipped automatically"
            >
                <MailX size={10} /> Unsubscribed
            </span>
        );
    }
    return null;
}
