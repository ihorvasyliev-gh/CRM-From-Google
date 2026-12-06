import type { EnrollmentRow } from '../../hooks/useEnrollments';
import { COLLATOR } from '../../lib/dateUtils';

export type SortOrder = 'date-asc' | 'date-desc' | 'name';

/** What a date sort means in each column, for the sort control's hint */
export const SORT_HINT = 'Starred people come first. By date: Requested by when they asked, Invited and Confirmed by course date, Completed by completion date (latest first).';

/** Earliest ISO date string in an array without cloning or sorting. */
function earliestIsoDate(dates: readonly string[]): string {
    let min = dates[0];
    for (let i = 1; i < dates.length; i++) {
        if (dates[i] < min) min = dates[i];
    }
    return min;
}

/**
 * The date a column is ordered by: the queue by when the person asked, Invited and Confirmed by the
 * course date (what the coordinator plans around), Completed by when the course was finished.
 * Dates are ISO strings, so string order is time order.
 */
function columnDate(e: EnrollmentRow, status: string): string | null {
    if (status === 'invited') return e.invited_dates?.length ? earliestIsoDate(e.invited_dates) : e.invited_date ?? null;
    if (status === 'confirmed') return e.confirmed_date ?? null;
    if (status === 'completed') return e.completed_date ?? null;
    return e.created_at;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Sorts one column's cards in place. Starred people always come first.
 * "Oldest first" puts the longest wait or the nearest course date on top; "Newest first" reverses it.
 * Completed always shows the latest completions on top: the old ones are history.
 * A card without the column's date goes last; equal dates keep the order people asked in.
 */
export function sortColumn(rows: EnrollmentRow[], status: string, sortOrder: SortOrder): EnrollmentRow[] {
    const len = rows.length;
    if (len <= 1) return rows;

    if (sortOrder === 'name') {
        const keyed = new Array<{ row: EnrollmentRow; priority: boolean; name: string }>(len);
        for (let i = 0; i < len; i++) {
            const row = rows[i];
            keyed[i] = {
                row,
                priority: Boolean(row.is_priority),
                name: `${row.students?.last_name || ''} ${row.students?.first_name || ''}`.toLowerCase(),
            };
        }
        keyed.sort((a, b) => {
            if (a.priority !== b.priority) return a.priority ? -1 : 1;
            return COLLATOR.compare(a.name, b.name);
        });
        for (let i = 0; i < len; i++) rows[i] = keyed[i].row;
        return rows;
    }

    const direction = status === 'completed' || sortOrder === 'date-desc' ? -1 : 1;
    const useFullTimestamp = status === 'requested' || status === 'withdrawn' || status === 'rejected';

    const keyed = new Array<{ row: EnrollmentRow; priority: boolean; dateKey: string | null; createdAt: string }>(len);
    for (let i = 0; i < len; i++) {
        const row = rows[i];
        const rawDate = columnDate(row, status);
        keyed[i] = {
            row,
            priority: Boolean(row.is_priority),
            dateKey: rawDate ? (useFullTimestamp ? rawDate : rawDate.slice(0, 10)) : null,
            createdAt: row.created_at,
        };
    }

    keyed.sort((a, b) => {
        if (a.priority !== b.priority) return a.priority ? -1 : 1;
        if (!a.dateKey || !b.dateKey) {
            if (a.dateKey || b.dateKey) return a.dateKey ? -1 : 1;
            return byText(a.createdAt, b.createdAt);
        }
        const cmp = byText(a.dateKey, b.dateKey);
        return cmp !== 0 ? direction * cmp : byText(a.createdAt, b.createdAt);
    });

    for (let i = 0; i < len; i++) rows[i] = keyed[i].row;
    return rows;
}
