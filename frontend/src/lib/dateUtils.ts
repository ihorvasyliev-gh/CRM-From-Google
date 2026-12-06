/**
 * Consolidated date formatting utilities
 */

/** Shared locale-aware natural string collator (avoids rebuilding Intl.Collator per sort comparison). */
export const COLLATOR = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

const FMT_DMY = new Intl.DateTimeFormat('en-IE', { day: '2-digit', month: '2-digit', year: 'numeric' });
const FMT_LONG = new Intl.DateTimeFormat('en-IE', { day: '2-digit', month: 'short', year: 'numeric' });
const FMT_DISPLAY = new Intl.DateTimeFormat('en-IE', { day: 'numeric', month: 'short', year: 'numeric' });
const FMT_SHORT = new Intl.DateTimeFormat('en-IE', { day: 'numeric', month: 'short' });
const FMT_DAY_SHORT = new Intl.DateTimeFormat('en-IE', { weekday: 'short', day: 'numeric', month: 'short' });
const FMT_WEEKDAY_SHORT = new Intl.DateTimeFormat('en-IE', { weekday: 'short' });
const FMT_MONTH_SHORT = new Intl.DateTimeFormat('en-IE', { month: 'short' });
const FMT_LONG_WEEKDAY = new Intl.DateTimeFormat('en-IE', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });

const formatters = new Map<string, Intl.DateTimeFormat>();

/**
 * `date.toLocaleDateString(locale, options)` with the formatter built once and reused.
 * Each toLocaleDateString call builds a new Intl.DateTimeFormat, which is slow: on a board or
 * dashboard of a few thousand enrollments it was most of the render time (seconds on a phone).
 */
export function formatLocalDate(date: Date, options?: Intl.DateTimeFormatOptions, locale = 'en-IE'): string {
    const key = `${locale}|${options ? JSON.stringify(options) : ''}`;
    let formatter = formatters.get(key);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat(locale, options);
        formatters.set(key, formatter);
    }
    return formatter.format(date);
}

export function todayISO(): string {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Whole calendar days from `fromKey` to `toKey` (both YYYY-MM-DD). */
export function daysBetween(fromKey: string, toKey: string): number {
    const a = Date.UTC(+fromKey.slice(0, 4), +fromKey.slice(5, 7) - 1, +fromKey.slice(8, 10));
    const b = Date.UTC(+toKey.slice(0, 4), +toKey.slice(5, 7) - 1, +toKey.slice(8, 10));
    return Math.round((b - a) / (24 * 60 * 60 * 1000));
}

function parseDate(dateStr: string): Date {
    // If date-only string like YYYY-MM-DD, append T12:00:00 to prevent UTC midnight timezone shift
    const cleanStr = dateStr.length === 10 && !dateStr.includes('T') ? `${dateStr}T12:00:00` : dateStr;
    return new Date(cleanStr);
}

export function formatDateDMY(dateStr: string | null | undefined): string {
    if (!dateStr) return '';
    const d = parseDate(dateStr);
    if (isNaN(d.getTime())) return '';
    return FMT_DMY.format(d);
}

export function formatDateLong(dateStr: string | null | undefined): string {
    if (!dateStr) return '';
    const d = parseDate(dateStr);
    if (isNaN(d.getTime())) return '';
    return FMT_LONG.format(d);
}

/**
 * The app's one way to show a date on screen: "4 Oct 2026" (formatShortDate: "4 Oct"). Exports
 * keep formatDateDMY, documents and emails formatDateLong.
 */
export function formatDisplayDate(dateStr: string | null | undefined): string {
    if (!dateStr) return '';
    const d = parseDate(dateStr);
    if (isNaN(d.getTime())) return '';
    return FMT_DISPLAY.format(d);
}

export function formatShortDate(dateStr: string | null | undefined): string {
    if (!dateStr) return '';
    const d = parseDate(dateStr);
    if (isNaN(d.getTime())) return '';
    return FMT_SHORT.format(d);
}

export function formatDayDateShort(dateStr: string | null | undefined): string {
    if (!dateStr) return '';
    const d = parseDate(dateStr);
    if (isNaN(d.getTime())) return '';
    return FMT_DAY_SHORT.format(d);
}

export function formatDateSpaces(dateStr: string | null | undefined): string {
    if (!dateStr) return '';
    const d = parseDate(dateStr);
    if (isNaN(d.getTime())) return '';
    return `${String(d.getDate()).padStart(2, '0')} ${String(d.getMonth() + 1).padStart(2, '0')} ${d.getFullYear()}`;
}


/** Sorted, de-duplicated YYYY-MM-DD dates (drops empty values). */
export function normalizeDateList(dates: (string | null | undefined)[]): string[] {
    return [...new Set(dates.filter((d): d is string => !!d).map(d => d.split('T')[0]))].sort();
}

/**
 * Human-readable list of alternative course dates, month/year written once per group:
 * ['2026-10-14','2026-10-15','2026-10-16'] → "Wed 14, Thu 15 or Fri 16 Oct 2026".
 * A single date falls back to formatDateLong.
 */
export function formatDateChoiceList(dates: string[]): string {
    const list = normalizeDateList(dates);
    if (list.length <= 1) return formatDateLong(list[0]);

    const parsed = list.map(parseDate);
    const parts = parsed.map((d, i) => {
        const next = parsed[i + 1];
        const weekday = FMT_WEEKDAY_SHORT.format(d);
        let text = `${weekday} ${d.getDate()}`;
        const monthChanges = !next || next.getMonth() !== d.getMonth() || next.getFullYear() !== d.getFullYear();
        const yearChanges = !next || next.getFullYear() !== d.getFullYear();
        if (monthChanges) text += ` ${FMT_MONTH_SHORT.format(d)}`;
        if (yearChanges) text += ` ${d.getFullYear()}`;
        return text;
    });
    return `${parts.slice(0, -1).join(', ')} or ${parts[parts.length - 1]}`;
}

/** Compact chip label for several dates: "14/15/16 Oct", or "30 Sep / 1 Oct" across months. */
export function formatShortDateList(dates: string[]): string {
    const list = normalizeDateList(dates);
    if (list.length <= 1) return formatShortDate(list[0]);
    const parsed = list.map(parseDate);
    const sameMonth = parsed.every(d => d.getMonth() === parsed[0].getMonth() && d.getFullYear() === parsed[0].getFullYear());
    if (sameMonth) {
        return `${parsed.map(d => d.getDate()).join('/')} ${FMT_MONTH_SHORT.format(parsed[0])}`;
    }
    return list.map(formatShortDate).join(' / ');
}

/** "Wed, 14 Oct 2026" */
export function formatDateLongWithWeekday(dateStr: string | null | undefined): string {
    if (!dateStr) return '';
    const d = parseDate(dateStr);
    if (isNaN(d.getTime())) return '';
    return FMT_LONG_WEEKDAY.format(d);
}
