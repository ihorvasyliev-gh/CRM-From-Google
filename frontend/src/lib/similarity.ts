/**
 * Normalizes a name string by converting to lowercase, removing diacritics/accents,
 * and stripping out all non-alphanumeric characters (supporting Cyrillic, Latin, etc.).
 */
export function normalizeName(name: string): string {
    if (!name) return '';
    return name
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '') // Remove diacritics
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]/gu, '') // Keep only letters and numbers across all languages/scripts
        .trim();
}

let levPrevRow = new Int32Array(64);

/**
 * Calculates the Levenshtein distance between two strings using a reusable 1D buffer.
 * When `maxDistance` is provided, exits early returning `maxDistance + 1` once no
 * path can stay within the threshold.
 */
export function levenshteinDistance(a: string, b: string, maxDistance?: number): number {
    if (a === b) return 0;
    let alen = a.length;
    let blen = b.length;

    if (alen === 0) return blen;
    if (blen === 0) return alen;
    if (maxDistance !== undefined && Math.abs(alen - blen) > maxDistance) {
        return maxDistance + 1;
    }

    // Keep `a` as the shorter string to minimize row buffer length
    if (alen > blen) {
        const swapStr = a;
        a = b;
        b = swapStr;
        const swapLen = alen;
        alen = blen;
        blen = swapLen;
    }

    if (levPrevRow.length < alen + 1) {
        levPrevRow = new Int32Array(alen + 1);
    }
    const row = levPrevRow;
    for (let i = 0; i <= alen; i++) row[i] = i;

    for (let j = 1; j <= blen; j++) {
        let diag = row[0];
        row[0] = j;
        const bj = b.charCodeAt(j - 1);
        let rowMin = row[0];

        for (let i = 1; i <= alen; i++) {
            const up = row[i];
            const cost = a.charCodeAt(i - 1) === bj ? 0 : 1;
            const ins = row[i - 1] + 1;
            const del = up + 1;
            const sub = diag + cost;
            const val = ins < del ? (ins < sub ? ins : sub) : (del < sub ? del : sub);
            diag = up;
            row[i] = val;
            if (val < rowMin) rowMin = val;
        }

        if (maxDistance !== undefined && rowMin > maxDistance) {
            return maxDistance + 1;
        }
    }

    return row[alen];
}

/**
 * Normalizes a phone number by keeping only digits and taking the last 9 digits
 * to allow reliable comparison regardless of country code prefix variations.
 */
export function normalizePhone(phone: string | null | undefined): string {
    if (!phone) return '';
    const digits = phone.replace(/\D/g, '');
    return digits.length >= 9 ? digits.slice(-9) : digits;
}

/**
 * Checks if two student names are similar, allowing Levenshtein distance of up to 2
 * for both first and last names (including swapped first/last name matches).
 */
export function areNamesSimilar(
    first1: string | null | undefined,
    last1: string | null | undefined,
    first2: string | null | undefined,
    last2: string | null | undefined
): boolean {
    const f1 = normalizeName(first1 || '');
    const l1 = normalizeName(last1 || '');
    const f2 = normalizeName(first2 || '');
    const l2 = normalizeName(last2 || '');

    if (!f1 || !l1 || !f2 || !l2) return false;

    const close = (a: string, b: string) => levenshteinDistance(a, b, 2) <= 2;
    // Direct, or with first and last names swapped
    return (close(f1, f2) && close(l1, l2)) || (close(f1, l2) && close(l1, f2));
}
