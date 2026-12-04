// ─── CRM → Public /certificates handoff (zero Supabase imports!) ───
// Uses localStorage (shared across same-origin tabs even with `noopener`) with a short TTL
// so clicking "Open in Certificates" from Enrollment Board, Viewer Roster, or Documents
// pre-populates the names and course date without putting personal data into the URL.

export const CERTIFICATES_HANDOFF_KEY = 'ccp_certificates_handoff_v1';
export const CERTIFICATES_HANDOFF_TTL_MS = 15 * 60 * 1000;

export interface CertificatesHandoffInput {
    names: string[];
    courseName?: string;
    /** ISO YYYY-MM-DD date if all participants share a single session date */
    courseDate?: string | null;
}

export interface CertificatesHandoffPayload {
    names: string[];
    courseName?: string;
    courseDate?: string | null;
    createdAt: number;
}

/** Clean, trim, and drop blank names while preserving original order. */
export function cleanCertificateNames(names: readonly (string | null | undefined)[]): string[] {
    const out: string[] = [];
    for (const raw of names) {
        const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim();
        if (cleaned) out.push(cleaned);
    }
    return out;
}

/** Format names one-per-line for pasting straight into `/certificates` or Excel. */
export function formatNamesForCertificates(names: readonly (string | null | undefined)[]): string {
    return cleanCertificateNames(names).join('\n');
}

/** Persist a short-lived handoff payload to localStorage for the `/certificates` tab. */
export function saveCertificatesHandoff(
    input: CertificatesHandoffInput,
    nowMs: number = Date.now(),
): CertificatesHandoffPayload | null {
    const names = cleanCertificateNames(input.names);
    if (!names.length) return null;
    const payload: CertificatesHandoffPayload = {
        names,
        courseName: input.courseName?.trim() || undefined,
        courseDate: input.courseDate ? input.courseDate.slice(0, 10) : null,
        createdAt: nowMs,
    };
    try {
        localStorage.setItem(CERTIFICATES_HANDOFF_KEY, JSON.stringify(payload));
    } catch {
        return null;
    }
    return payload;
}

/** Read and consume (remove) a fresh handoff payload; returns null if absent, invalid, or expired. */
export function consumeCertificatesHandoff(nowMs: number = Date.now()): CertificatesHandoffPayload | null {
    try {
        const raw = localStorage.getItem(CERTIFICATES_HANDOFF_KEY);
        if (!raw) return null;
        localStorage.removeItem(CERTIFICATES_HANDOFF_KEY);
        const parsed = JSON.parse(raw) as Partial<CertificatesHandoffPayload> | null;
        if (!parsed || !Array.isArray(parsed.names)) return null;
        const createdAt = typeof parsed.createdAt === 'number' ? parsed.createdAt : 0;
        if (!createdAt || nowMs - createdAt > CERTIFICATES_HANDOFF_TTL_MS || nowMs - createdAt < -60_000) {
            return null;
        }
        const names = cleanCertificateNames(parsed.names.filter((n): n is string => typeof n === 'string'));
        if (!names.length) return null;
        return {
            names,
            courseName: typeof parsed.courseName === 'string' && parsed.courseName.trim() ? parsed.courseName.trim() : undefined,
            courseDate: typeof parsed.courseDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(parsed.courseDate)
                ? parsed.courseDate.slice(0, 10)
                : null,
            createdAt,
        };
    } catch {
        return null;
    }
}

/** Save the handoff payload and open `/certificates?from=crm` in a new browser tab. */
export function openInCertificates(input: CertificatesHandoffInput): boolean {
    const saved = saveCertificatesHandoff(input);
    if (!saved) return false;
    window.open('/certificates?from=crm', '_blank', 'noopener');
    return true;
}
