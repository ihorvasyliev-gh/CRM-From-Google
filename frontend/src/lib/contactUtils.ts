/**
 * Utility functions for contact management:
 * - Phone formatting for WhatsApp and direct call
 * - Google Maps URL generation for Address and Eircode
 * - Student contact summary formatting
 */

/**
 * Normalizes a phone number and generates a direct WhatsApp URL (https://wa.me/...).
 * Correctly handles Irish (+353, 08x), Ukrainian (+380, 0xx), UK (+44, 07x), and international numbers.
 */
export function formatPhoneForWhatsApp(phone: string | null | undefined): string | null {
    if (!phone) return null;
    let clean = phone.trim().replace(/[^\d+]/g, '');
    if (!clean) return null;

    if (clean.startsWith('00')) {
        clean = clean.substring(2);
    } else if (clean.startsWith('+')) {
        clean = clean.substring(1);
    } else if (clean.startsWith('08') && clean.length === 10) {
        // Irish mobile e.g. 087 123 4567 -> 353871234567
        clean = '353' + clean.substring(1);
    } else if (clean.startsWith('07') && clean.length === 11) {
        // UK mobile e.g. 07123 456789 -> 447123456789
        clean = '44' + clean.substring(1);
    } else {
        // Ukrainian mobile codes
        const uaCodes = ['050', '066', '095', '099', '067', '068', '096', '097', '098', '063', '073', '093', '091', '092', '094'];
        let isUa = false;
        for (const code of uaCodes) {
            if (clean.startsWith(code) && clean.length === 10) {
                clean = '38' + clean;
                isUa = true;
                break;
            }
        }
        if (!isUa && clean.startsWith('0') && clean.length >= 9) {
            // Default leading zero in Ireland
            clean = '353' + clean.substring(1);
        }
    }

    return clean ? `https://wa.me/${clean}` : null;
}

/**
 * Normalizes a phone number for direct tel: links.
 */
export function formatPhoneForCall(phone: string | null | undefined): string | null {
    if (!phone) return null;
    const clean = phone.trim().replace(/[\s-]/g, '');
    return clean ? `tel:${clean}` : null;
}

/**
 * Generates a Google Maps URL for an address or Eircode.
 */
export function formatGoogleMapsUrl(query: string | null | undefined): string | null {
    if (!query || !query.trim()) return null;
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query.trim())}`;
}

/**
 * Validates and returns a safe IRIS (Dynamics 365) HTTPS record link, or null.
 * Only permits https://*.dynamics.com URLs so untrusted/non-IRIS links are never rendered.
 */
export function safeIrisUrl(url: string | null | undefined): string | null {
    if (!url) return null;
    const trimmed = url.trim();
    if (!trimmed || trimmed.length > 500) return null;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:') return null;
        const host = parsed.hostname.toLowerCase();
        if (host !== 'dynamics.com' && !host.endsWith('.dynamics.com')) return null;
        return parsed.toString();
    } catch {
        return null;
    }
}

/**
 * Formats a clean student contact summary block ready for clipboard copying.
 */
export function formatStudentContactSummary(student: {
    first_name?: string | null;
    last_name?: string | null;
    email?: string | null;
    phone?: string | null;
    address?: string | null;
    eircode?: string | null;
    dob?: string | null;
    iris_id?: string | null;
}): string {
    const fullName = `${student.first_name || ''} ${student.last_name || ''}`.trim();
    const lines = [
        fullName || 'Student',
        student.email ? `Email: ${student.email}` : null,
        student.phone ? `Phone: ${student.phone}` : null,
        student.address ? `Address: ${student.address}` : null,
        student.eircode ? `Eircode: ${student.eircode}` : null,
        student.dob ? `Date of Birth: ${new Date(student.dob).toLocaleDateString('en-IE')}` : null,
        student.iris_id ? `IRIS ID: ${student.iris_id}` : null,
    ].filter(Boolean);

    return lines.join('\n');
}

const UA_MOBILE_CODES = ['050', '066', '095', '099', '067', '068', '096', '097', '098', '063', '073', '093', '091', '092', '094'];

/**
 * Normalizes a phone number to an international (+XXX) format before saving.
 * google-apps-script/Code.gs normalizePhone applies the same rules to form registrations: keep them in step.
 * Handles Irish (08x / 8x), UK (07x), Ukrainian (0xx) and 00-prefixed numbers.
 * Returns an empty string for empty input.
 */
export function normalizePhone(phone: string | null | undefined): string {
    let formatted = (phone || '').replace(/[^\d+]/g, '');
    if (!formatted) return '';

    if (formatted.startsWith('00')) return '+' + formatted.substring(2);
    if (formatted.startsWith('+')) return formatted;

    if (formatted.startsWith('353') || formatted.startsWith('380') || formatted.startsWith('44')) {
        return '+' + formatted;
    }
    if (formatted.startsWith('8') && formatted.length === 9) return '+353' + formatted;
    if (formatted.startsWith('08')) return '+353' + formatted.substring(1);
    if (formatted.startsWith('07') && formatted.length === 11) return '+44' + formatted.substring(1);

    for (const code of UA_MOBILE_CODES) {
        if (formatted.startsWith(code) && formatted.length === 10) {
            return '+38' + formatted;
        }
    }

    if (formatted.startsWith('0')) {
        formatted = '+353' + formatted.substring(1);
    } else if (formatted.length >= 10) {
        formatted = '+' + formatted;
    }
    return formatted;
}

/**
 * A phone number as people read it: Irish numbers the way they are dialled at home
 * ("087 123 4567", "021 456 7890", "01 234 5678"), Ukrainian and UK ones in groups after
 * the country code ("+380 67 123 4567", "+44 7123 456789"). Only for showing: links and
 * copies keep the stored number. Anything it does not recognise comes back as it was.
 */
export function formatPhoneDisplay(phone: string | null | undefined): string {
    const raw = (phone || '').trim();
    const intl = normalizePhone(raw);
    if (!/^\+\d+$/.test(intl)) return raw;

    const local = (cc: string) => intl.slice(cc.length + 1);
    if (intl.startsWith('+353')) {
        const r = local('353');
        if (r.length === 9) return `0${r.slice(0, 2)} ${r.slice(2, 5)} ${r.slice(5)}`;
        if (r.length === 8 && r.startsWith('1')) return `01 ${r.slice(1, 4)} ${r.slice(4)}`;
    } else if (intl.startsWith('+380')) {
        const r = local('380');
        if (r.length === 9) return `+380 ${r.slice(0, 2)} ${r.slice(2, 5)} ${r.slice(5)}`;
    } else if (intl.startsWith('+44')) {
        const r = local('44');
        if (r.length === 10) return `+44 ${r.slice(0, 4)} ${r.slice(4)}`;
    }
    return raw;
}

/** "t12ab34" → "T12 AB34"; anything that isn't 7 letters/digits is only upper-cased */
export function formatEircode(value: string): string {
    const compact = value.replace(/\s+/g, '').toUpperCase();
    if (/^[A-Z0-9]{7}$/.test(compact)) return `${compact.slice(0, 3)} ${compact.slice(3)}`;
    return value.toUpperCase();
}

/**
 * Generates a WhatsApp link with a pre-filled text message (`https://wa.me/<digits>?text=...`).
 */
export function formatWhatsAppUrlWithText(phone: string | null | undefined, text: string): string | null {
    const base = formatPhoneForWhatsApp(phone);
    if (!base) return null;
    const trimmed = text.trim();
    if (!trimmed) return base;
    return `${base}?text=${encodeURIComponent(trimmed)}`;
}

export interface WhatsAppSessionSummary {
    date: string;
    start_time?: string | null;
    end_time?: string | null;
    location?: string | null;
    days?: Array<{ date: string }> | null;
}

function formatDateReadable(iso: string): string {
    if (!iso) return '';
    const d = new Date(`${iso.slice(0, 10)}T12:00:00`);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString('en-IE', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

function formatSessionSnippet(session?: WhatsAppSessionSummary | null): string[] {
    if (!session) return [];
    const lines: string[] = [];
    if (session.days && session.days.length > 1) {
        const last = session.days[session.days.length - 1]?.date;
        lines.push(`Duration: ${session.days.length} days (${formatDateReadable(session.date)} – ${formatDateReadable(last)})`);
    }
    if (session.start_time && session.end_time) {
        lines.push(`Time: ${session.start_time} – ${session.end_time}`);
    } else if (session.start_time) {
        lines.push(`Time: from ${session.start_time}`);
    }
    if (session.location) {
        lines.push(`Location: ${session.location}`);
    }
    return lines;
}

/**
 * Formats a concise, ready-to-send WhatsApp/SMS course invitation message.
 */
export function formatWhatsAppInviteMessage(params: {
    courseName: string;
    dates: string[];
    sessions?: WhatsAppSessionSummary[] | null;
    responseDays?: number | null;
    confirmLink?: string | null;
    isFollowUp?: boolean;
}): string {
    const { courseName, dates, sessions, responseDays, confirmLink, isFollowUp = false } = params;
    const cleanDates = dates.filter(Boolean);
    const lines: string[] = [
        isFollowUp
            ? `Hi! Quick reminder about your invitation to the ${courseName} course with Cork City Partnership.`
            : `Hi! You're invited to the ${courseName} course with Cork City Partnership.`,
    ];

    if (cleanDates.length === 1) {
        lines.push(`Date: ${formatDateReadable(cleanDates[0])}`);
        const sess = sessions?.find(s => s.date.slice(0, 10) === cleanDates[0].slice(0, 10)) ?? sessions?.[0];
        lines.push(...formatSessionSnippet(sess));
    } else if (cleanDates.length > 1) {
        lines.push(`Available dates: ${cleanDates.map(formatDateReadable).join(' or ')}`);
        const firstSess = sessions?.find(s => s.start_time || s.location);
        lines.push(...formatSessionSnippet(firstSess));
    }

    if (confirmLink) {
        const deadline = responseDays ? ` within ${responseDays} day${responseDays === 1 ? '' : 's'}` : '';
        lines.push(`Please confirm your place${deadline} using this link:\n${confirmLink}`);
    } else if (responseDays) {
        lines.push(`Please let us know within ${responseDays} day${responseDays === 1 ? '' : 's'} if you can attend.`);
    }

    lines.push('Places are limited, so please confirm as soon as possible. Thank you!');
    return lines.join('\n');
}

/**
 * Formats a concise WhatsApp/SMS attendance reminder for a confirmed course date.
 */
export function formatWhatsAppReminderMessage(params: {
    courseName: string;
    date?: string | null;
    session?: WhatsAppSessionSummary | null;
}): string {
    const { courseName, date, session } = params;
    const lines: string[] = [
        `Hi! Friendly reminder about your upcoming ${courseName} course with Cork City Partnership.`,
    ];
    if (date) lines.push(`Date: ${formatDateReadable(date)}`);
    lines.push(...formatSessionSnippet(session));
    lines.push('Please let us know as soon as possible if you can no longer attend. See you there!');
    return lines.join('\n');
}
