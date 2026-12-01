import { Loader2, PhoneCall } from 'lucide-react';
import { formatActiveColleaguesLabel } from '../lib/callClaims';

export interface OutcomeCallBarProps {
    eligibleCount: number;
    retryNoAnswer: boolean;
    activeColleagues: string[];
    starting?: boolean;
    onStart: () => void;
    /** Compact layout for the mobile search row vs full desktop toolbar. */
    compact?: boolean;
}

/**
 * Shared toolbar control for CRM Graduates and External Lists:
 * launches Focus Call Mode ("Start Calling" / "Retry No Answer") and shows a live
 * pulsing badge whenever another colleague is currently on a call.
 */
export default function OutcomeCallBar({
    eligibleCount,
    retryNoAnswer,
    activeColleagues,
    starting = false,
    onStart,
    compact = false,
}: OutcomeCallBarProps) {
    const label = retryNoAnswer ? 'Retry calls' : 'Start calling';
    const disabled = starting || eligibleCount === 0;
    const title = eligibleCount === 0
        ? retryNoAnswer
            ? 'No contacts with a phone number left to retry today in the current filter'
            : 'No uncalled contacts with a phone number left in the current filter'
        : retryNoAnswer
            ? `Call ${eligibleCount} previously unanswered contact${eligibleCount === 1 ? '' : 's'} (skipping anyone tried today or locked by a colleague)`
            : `Start focus calling through ${eligibleCount} contact${eligibleCount === 1 ? '' : 's'} in the current filter (automatically skips anyone a colleague is calling)`;

    return (
        <div className="inline-flex items-center gap-2 shrink-0">
            <button
                type="button"
                onClick={onStart}
                disabled={disabled}
                title={title}
                className={`inline-flex items-center justify-center gap-1.5 font-semibold rounded-xl transition-all active:scale-[0.98] whitespace-nowrap cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    compact ? 'h-9 px-3 text-xs' : 'h-9 px-3.5 text-xs sm:text-sm'
                } ${
                    eligibleCount > 0
                        ? 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-xs'
                        : 'bg-surface-elevated text-muted border border-border-subtle'
                }`}
            >
                {starting
                    ? <Loader2 size={14} className="animate-spin shrink-0" aria-hidden />
                    : <PhoneCall size={14} className="shrink-0" aria-hidden />}
                <span>{compact ? (retryNoAnswer ? 'Retry' : 'Call') : label}</span>
                <span
                    className={`min-w-[20px] h-[18px] px-1.5 inline-flex items-center justify-center rounded-full text-[11px] font-bold tabular-nums ${
                        eligibleCount > 0
                            ? 'bg-white/20 text-white'
                            : 'bg-background text-muted'
                    }`}
                >
                    {eligibleCount}
                </span>
            </button>

            {!compact && activeColleagues.length > 0 && (
                <span
                    className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/35 whitespace-nowrap"
                    title="Live colleagues currently holding a call lock — Focus Call Mode skips their active contacts automatically"
                >
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse shrink-0" aria-hidden />
                    <span>{formatActiveColleaguesLabel(activeColleagues)}</span>
                </span>
            )}
        </div>
    );
}
