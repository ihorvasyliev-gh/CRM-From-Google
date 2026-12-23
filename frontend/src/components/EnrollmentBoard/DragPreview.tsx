import type { EnrollmentRow } from '../../hooks/useEnrollments';
import { STATUS_CONFIG } from '../../lib/statusConfig';
import { getCoursePill } from '../../lib/types';
import { PREVIEW_WIDTH } from './dragPosition';

/**
 * What follows the pointer while a card is dragged: who and which course, on a solid surface.
 * Several selected people travel as a stack with their number.
 */
export default function DragPreview({ enrollment, count = 1 }: { enrollment: EnrollmentRow; count?: number }) {
    const first = enrollment.students?.first_name || '';
    const last = enrollment.students?.last_name || '';
    const initials = `${first[0] || ''}${last[0] || ''}`.toUpperCase() || '?';
    const sheet = 'absolute inset-0 rounded-xl border border-border-strong bg-surface-elevated';

    return (
        <div data-testid="drag-preview" className="relative cursor-grabbing select-none" style={{ width: PREVIEW_WIDTH }}>
            {count > 2 && <span aria-hidden className={`${sheet} translate-y-2 scale-x-[0.94] shadow-card`} />}
            {count > 1 && <span aria-hidden className={`${sheet} translate-y-1 scale-x-[0.97] shadow-card`} />}
            <div className="relative flex items-center gap-2.5 h-[53px] px-3 rounded-xl border border-brand-500 bg-surface dark:bg-surface-elevated shadow-float">
                <span className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 text-xs font-extrabold ${STATUS_CONFIG[enrollment.status].pillBg}`}>
                    {initials}
                </span>
                <span className="min-w-0 flex-1">
                    <span className="block h-5 text-sm leading-5 font-bold text-primary truncate">{`${first} ${last}`.trim()}</span>
                    <span className="block h-5 text-[13px] leading-5 text-primary/75 truncate">
                        {count > 1 ? `and ${count - 1} more` : getCoursePill(enrollment)}
                    </span>
                </span>
                {count > 1 && (
                    <span data-testid="drag-count" className="shrink-0 min-w-6 h-6 px-1.5 inline-flex items-center justify-center rounded-full bg-brand-500 text-white text-xs font-bold tabular-nums">
                        {count}
                    </span>
                )}
            </div>
        </div>
    );
}
