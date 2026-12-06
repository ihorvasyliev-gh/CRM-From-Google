// Sorting of the Outcomes tables (CRM graduates and External Lists) by one column.
import { COLLATOR } from './dateUtils';
import { EMPLOYMENT_TYPES, employmentTypeRank, isResentNotWorking } from './employmentTypes';

export type OutcomeSortKey = 'name' | 'courses' | 'completed' | 'ref' | 'tracking' | 'employment' | 'updated';
export interface OutcomeSort { key: OutcomeSortKey; dir: 'asc' | 'desc' }

/** The fields of a row that the columns sort by */
export interface SortFields {
    first_name: string;
    last_name: string;
    email: string;
    /** Courses (graduates) or IRIS ID (lists) */
    courses?: string[];
    /** Course completion date (YYYY-MM-DD) for graduates */
    completed_date?: string | null;
    ref?: string | null;
    tracking_status: 'not_contacted' | 'pending' | 'responded';
    called_no_answer_at?: string | null;
    sent_at?: string | null;
    is_working: boolean | null;
    employment_type: string | null;
    updated_at: string | null;
}

const TRACKING_RANK = { not_contacted: 0, pending: 1, responded: 2 } as const;

// 0..3: Full-time, Part-time, Self-employed, CE / TUS; 4: Working (unspecified);
// 5: Not working (responded); 6: Previously: Not working (pending follow-up); 7: No data.
const NOT_WORKING_RANK = EMPLOYMENT_TYPES.length + 1;
const PREV_NOT_WORKING_RANK = EMPLOYMENT_TYPES.length + 2;
const NO_DATA_RANK = EMPLOYMENT_TYPES.length + 3;

function employmentRank(r: SortFields): number {
    if (r.tracking_status === 'not_contacted' || r.is_working === null) return NO_DATA_RANK;
    if (r.is_working) return employmentTypeRank(r.employment_type);
    if (isResentNotWorking(r)) return PREV_NOT_WORKING_RANK;
    return NOT_WORKING_RANK;
}

const parseTime = (v: string | null | undefined): number => (v ? Date.parse(v) : NaN);

/**
 * Sorts a copy of the rows by one column. Empty values (no date, no IRIS ID) always go last,
 * whichever way the column is sorted; ties fall back to the name A–Z.
 */
export function sortOutcomeRows<T>(rows: T[], sort: OutcomeSort, fields: (row: T) => SortFields): T[] {
    const len = rows.length;
    if (len <= 1) return rows.slice();

    const sign = sort.dir === 'asc' ? 1 : -1;
    const sortKey = sort.key;

    if (sortKey === 'name') {
        const keyed = new Array<{ row: T; name: string }>(len);
        for (let i = 0; i < len; i++) {
            const row = rows[i];
            const f = fields(row);
            keyed[i] = { row, name: `${f.last_name} ${f.first_name} ${f.email}` };
        }
        keyed.sort((a, b) => sign * COLLATOR.compare(a.name, b.name));
        return keyed.map(k => k.row);
    }

    if (sortKey === 'courses' || sortKey === 'ref') {
        const keyed = new Array<{ row: T; val: string; name: string }>(len);
        for (let i = 0; i < len; i++) {
            const row = rows[i];
            const f = fields(row);
            keyed[i] = {
                row,
                val: sortKey === 'courses' ? (f.courses ?? []).join(', ') : (f.ref?.trim() ?? ''),
                name: `${f.last_name} ${f.first_name} ${f.email}`,
            };
        }
        keyed.sort((a, b) => {
            if (!a.val !== !b.val) return a.val ? -1 : 1;
            return sign * COLLATOR.compare(a.val, b.val) || COLLATOR.compare(a.name, b.name);
        });
        return keyed.map(k => k.row);
    }

    if (sortKey === 'tracking') {
        // Not contacted → Pending → Responded; inside a status, people not called yet come first,
        // then by when the survey was sent (oldest first)
        const keyed = new Array<{ row: T; rank: number; calledAt: number; sentAt: number; name: string }>(len);
        for (let i = 0; i < len; i++) {
            const row = rows[i];
            const f = fields(row);
            keyed[i] = {
                row,
                rank: TRACKING_RANK[f.tracking_status],
                calledAt: parseTime(f.called_no_answer_at),
                sentAt: parseTime(f.sent_at),
                name: `${f.last_name} ${f.first_name} ${f.email}`,
            };
        }
        keyed.sort((a, b) => {
            const d = a.rank - b.rank;
            if (d) return sign * d;
            const aCalledNaN = Number.isNaN(a.calledAt);
            const bCalledNaN = Number.isNaN(b.calledAt);
            if (aCalledNaN !== bCalledNaN) return sign * (aCalledNaN ? -1 : 1);
            if (!aCalledNaN && a.calledAt !== b.calledAt) return sign * (a.calledAt - b.calledAt);
            if (!Number.isNaN(a.sentAt) && !Number.isNaN(b.sentAt) && a.sentAt !== b.sentAt) {
                return sign * (a.sentAt - b.sentAt);
            }
            return COLLATOR.compare(a.name, b.name);
        });
        return keyed.map(k => k.row);
    }

    if (sortKey === 'employment') {
        const keyed = new Array<{ row: T; rank: number; name: string }>(len);
        for (let i = 0; i < len; i++) {
            const row = rows[i];
            const f = fields(row);
            keyed[i] = {
                row,
                rank: employmentRank(f),
                name: `${f.last_name} ${f.first_name} ${f.email}`,
            };
        }
        keyed.sort((a, b) => {
            if (a.rank === NO_DATA_RANK || b.rank === NO_DATA_RANK) {
                return a.rank === b.rank ? COLLATOR.compare(a.name, b.name) : a.rank === NO_DATA_RANK ? 1 : -1;
            }
            return sign * (a.rank - b.rank) || COLLATOR.compare(a.name, b.name);
        });
        return keyed.map(k => k.row);
    }

    // 'completed' | 'updated'
    const keyed = new Array<{ row: T; ts: number; name: string }>(len);
    for (let i = 0; i < len; i++) {
        const row = rows[i];
        const f = fields(row);
        keyed[i] = {
            row,
            ts: parseTime(sortKey === 'completed' ? f.completed_date : f.updated_at),
            name: `${f.last_name} ${f.first_name} ${f.email}`,
        };
    }
    keyed.sort((a, b) => {
        const aNaN = Number.isNaN(a.ts);
        const bNaN = Number.isNaN(b.ts);
        if (aNaN || bNaN) return aNaN === bNaN ? COLLATOR.compare(a.name, b.name) : aNaN ? 1 : -1;
        return sign * (a.ts - b.ts) || COLLATOR.compare(a.name, b.name);
    });
    return keyed.map(k => k.row);
}
