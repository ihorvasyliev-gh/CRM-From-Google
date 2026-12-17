import { UserRoundSearch, UserRoundX } from 'lucide-react';
import { eligibilityBadgeInfo } from '../lib/eligibility';
import type { EligibilityHint, NotEligibleReason, StudentEligibility } from '../lib/types';
import MarkBadge from './MarkBadge';

/**
 * The eligibility mark (migration 116): red "Not eligible" when set by hand, amber "Works?" /
 * "Student?" while a hint waits to be checked. Nothing for everyone else.
 * `card` is the small pill of board cards; `badge` the list and profile badge.
 */
export default function EligibilityBadge({
    eligibility,
    reason,
    variant = 'badge',
    long = false,
    className = '',
}: {
    eligibility: StudentEligibility | null | undefined;
    reason: NotEligibleReason | EligibilityHint | null | undefined;
    variant?: 'card' | 'badge';
    /** The profile's wording ("Not eligible · working") instead of the short one */
    long?: boolean;
    className?: string;
}) {
    const info = eligibilityBadgeInfo(eligibility, reason);
    if (!info || !eligibility) return null;
    return (
        <MarkBadge
            variant={variant}
            tone={info.tone}
            icon={eligibility === 'not_eligible' ? UserRoundX : UserRoundSearch}
            text={long ? info.longLabel : info.label}
            title={info.title}
            testId="eligibility-badge"
            data={{ eligibility }}
            className={className}
        />
    );
}

