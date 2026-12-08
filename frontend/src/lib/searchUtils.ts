const PHONE_QUERY_RE = /^[\d\s+\-().]+$/;
const NON_DIGIT_RE = /\D/g;
const WS_RE = /\s+/g;

export interface PreparedSearchWord {
    lower: string;
    upperCompact: string;
    phoneDigits: string | null;
    phoneNoLeadingZero: string | null;
}

export interface PreparedSearchQuery {
    words: readonly PreparedSearchWord[];
}

const EMPTY_PREPARED_QUERY: PreparedSearchQuery = { words: [] };
let lastPreparedInput = '';
let lastPreparedQuery: PreparedSearchQuery = EMPTY_PREPARED_QUERY;

/** Pre-tokenizes a search query once so filtering thousands of rows skips per-row splits and regex checks. */
export function prepareSearchQuery(query: string): PreparedSearchQuery {
    if (query === lastPreparedInput) return lastPreparedQuery;
    const trimmed = query.trim();
    if (!trimmed) {
        lastPreparedInput = query;
        lastPreparedQuery = EMPTY_PREPARED_QUERY;
        return EMPTY_PREPARED_QUERY;
    }
    const words = trimmed.toLowerCase().split(WS_RE).map((word): PreparedSearchWord => {
        let phoneDigits: string | null = null;
        let phoneNoLeadingZero: string | null = null;
        if (PHONE_QUERY_RE.test(word)) {
            const digits = word.replace(NON_DIGIT_RE, '');
            if (digits.length >= 3) {
                phoneDigits = digits;
                if (digits.startsWith('0') && digits.length > 1) {
                    phoneNoLeadingZero = digits.substring(1);
                }
            }
        }
        return {
            lower: word,
            upperCompact: word.toUpperCase().replace(WS_RE, ''),
            phoneDigits,
            phoneNoLeadingZero,
        };
    });
    const prepared: PreparedSearchQuery = { words };
    lastPreparedInput = query;
    lastPreparedQuery = prepared;
    return prepared;
}

function matchesPreparedPhone(phone: string | null | undefined, word: PreparedSearchWord): boolean {
    if (!phone || !word.phoneDigits) return false;
    if (phone.toLowerCase().includes(word.lower)) return true;
    const pDigits = phone.replace(NON_DIGIT_RE, '');
    if (!pDigits) return false;
    if (pDigits.includes(word.phoneDigits)) return true;
    if (word.phoneNoLeadingZero && pDigits.includes(word.phoneNoLeadingZero)) return true;
    return false;
}

/**
 * Checks if a search query matches a phone number.
 * Only activates when the query looks like a phone number (mostly digits).
 * Handles normalized numbers by optionally ignoring a leading zero in the query.
 * For example, searching "087" will match "+353872890084".
 */
export function isPhoneMatch(phone: string | null | undefined, query: string): boolean {
    if (!phone) return false;

    // Guard: a phone search may only contain digits and phone punctuation
    // (+, spaces, dashes, dots, brackets). Any letter means the query is a
    // name, email or eircode, so "t23y2y" must not match a phone because its
    // digits "232" happen to appear inside "085 782 3299".
    if (!PHONE_QUERY_RE.test(query.trim())) return false;

    // Strip non-digits from the query
    const qDigits = query.replace(NON_DIGIT_RE, '');

    // Need at least 3 digits to avoid matching almost every phone
    if (qDigits.length < 3) return false;

    // Exact substring match on raw value (case insensitive)
    if (phone.toLowerCase().includes(query.toLowerCase())) return true;

    // Strip non-digits from phone
    const pDigits = phone.replace(NON_DIGIT_RE, '');
    if (!pDigits) return false;

    // Check if digits match
    if (pDigits.includes(qDigits)) return true;

    // If the query starts with '0', try matching without it
    // (useful for finding '+353 87...' when searching '087')
    if (qDigits.startsWith('0') && qDigits.length > 1) {
        if (pDigits.includes(qDigits.substring(1))) return true;
    }

    return false;
}

export interface SearchableFields {
    firstName?: string | null;
    lastName?: string | null;
    email?: string | null;
    phone?: string | null;
    notes?: string | null;
    eircode?: string | null;
    address?: string | null;
    irisId?: string | null;
    course?: string | null;
    variant?: string | null;
}

/** Matches a record against an already-tokenized `PreparedSearchQuery`. */
export function matchesPreparedSearch(fields: SearchableFields, prepared: PreparedSearchQuery): boolean {
    const words = prepared.words;
    if (words.length === 0) return true;

    const firstName = fields.firstName ? fields.firstName.toLowerCase() : '';
    const lastName = fields.lastName ? fields.lastName.toLowerCase() : '';
    const fullName = firstName && lastName ? `${firstName} ${lastName}` : firstName || lastName;
    const email = fields.email ? fields.email.toLowerCase() : '';
    const notes = fields.notes ? fields.notes.toLowerCase() : '';
    const address = fields.address ? fields.address.toLowerCase() : '';
    const irisId = fields.irisId ? fields.irisId.toLowerCase() : '';
    const course = fields.course ? fields.course.toLowerCase() : '';
    const variant = fields.variant ? fields.variant.toLowerCase() : '';
    const eircodeClean = fields.eircode ? fields.eircode.toUpperCase().replace(WS_RE, '') : '';

    for (let i = 0; i < words.length; i++) {
        const w = words[i];
        const lower = w.lower;
        if (
            (fullName && fullName.includes(lower))
            || (email && email.includes(lower))
            || (notes && notes.includes(lower))
            || (address && address.includes(lower))
            || (irisId && irisId.includes(lower))
            || (course && course.includes(lower))
            || (variant && variant.includes(lower))
            || matchesPreparedPhone(fields.phone, w)
            || (w.upperCompact && eircodeClean && eircodeClean.includes(w.upperCompact))
        ) {
            continue;
        }
        return false;
    }
    return true;
}

/**
 * Unified search helper. Checks whether a query matches any of the provided fields.
 *
 * Multi-word queries: ALL words must match at least one field each.
 * Single-word queries: the word must match at least one field via substring.
 *
 * Searchable fields: firstName, lastName, full name, email, phone, notes, irisId.
 */
export function matchesSearch(fields: SearchableFields, query: string): boolean {
    return matchesPreparedSearch(fields, prepareSearchQuery(query));
}

/**
 * Removes characters that have a special meaning inside a PostgREST `or=(...)`
 * filter (commas, parentheses, quotes, backslashes) and LIKE wildcards, so user
 * input like "O'Brien, John" or "(087)" can never break or widen the query.
 */
export function sanitizeFilterTerm(term: string): string {
    return term
        .replace(/[,()"\\]/g, ' ')
        .replace(/[%*]/g, '')
        .trim();
}

/**
 * Builds one PostgREST `or` filter string per search word for the `students` table.
 * Every word must match at least one of: first/last name, email, phone, eircode, iris_id.
 * Phone-like words also match without their leading zero ("087…" → "+35387…").
 */
export function buildStudentSearchFilters(query: string, { includeIrisId = true }: { includeIrisId?: boolean } = {}): string[] {
    const words = sanitizeFilterTerm(query).split(/\s+/).filter(Boolean);
    return words.map(word => {
        const eircode = word.replace(/\s+/g, '').toUpperCase();
        const conditions = [
            `first_name.ilike.%${word}%`,
            `last_name.ilike.%${word}%`,
            `email.ilike.%${word}%`,
            `phone.ilike.%${word}%`,
            `normalized_eircode.ilike.%${eircode}%`,
        ];
        if (includeIrisId) {
            conditions.push(`iris_id.ilike.%${word}%`);
        }
        if (/^0\d{3,}$/.test(word)) {
            conditions.push(`phone.ilike.%${word.substring(1)}%`);
        }
        return conditions.join(',');
    });
}
