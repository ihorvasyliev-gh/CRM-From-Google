import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    CERTIFICATES_HANDOFF_KEY,
    CERTIFICATES_HANDOFF_TTL_MS,
    cleanCertificateNames,
    consumeCertificatesHandoff,
    formatNamesForCertificates,
    openInCertificates,
    saveCertificatesHandoff,
} from './handoff';

describe('certificates handoff helpers', () => {
    beforeEach(() => {
        localStorage.clear();
        vi.restoreAllMocks();
    });

    it('cleans whitespace and drops blank names while preserving order', () => {
        expect(cleanCertificateNames(['  Mary   O\'Brien ', '', null, undefined, '  ', 'John   Doe'])).toEqual([
            'Mary O\'Brien',
            'John Doe',
        ]);
    });

    it('formats names one per line for clipboard copy', () => {
        expect(formatNamesForCertificates(['Anna Smith', '  ', 'Brian Kelly'])).toBe('Anna Smith\nBrian Kelly');
    });

    it('saves and consumes a handoff payload once', () => {
        const now = 1_700_000_000_000;
        const saved = saveCertificatesHandoff(
            { names: ['Anna Smith', 'Brian Kelly'], courseName: 'Manual Handling', courseDate: '2026-09-21T10:00:00Z' },
            now,
        );
        expect(saved).toEqual({
            names: ['Anna Smith', 'Brian Kelly'],
            courseName: 'Manual Handling',
            courseDate: '2026-09-21',
            createdAt: now,
        });

        const consumed = consumeCertificatesHandoff(now + 10_000);
        expect(consumed).toEqual(saved);
        // Consumed payload is cleared from storage
        expect(localStorage.getItem(CERTIFICATES_HANDOFF_KEY)).toBeNull();
        expect(consumeCertificatesHandoff(now + 20_000)).toBeNull();
    });

    it('ignores expired handoff payloads', () => {
        const now = 1_700_000_000_000;
        saveCertificatesHandoff({ names: ['Anna Smith'] }, now);
        expect(consumeCertificatesHandoff(now + CERTIFICATES_HANDOFF_TTL_MS + 1)).toBeNull();
        expect(localStorage.getItem(CERTIFICATES_HANDOFF_KEY)).toBeNull();
    });

    it('returns null when saving only empty names', () => {
        expect(saveCertificatesHandoff({ names: ['', '   '] })).toBeNull();
        expect(localStorage.getItem(CERTIFICATES_HANDOFF_KEY)).toBeNull();
    });

    it('opens /certificates?from=crm in a new tab with noopener', () => {
        const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
        const ok = openInCertificates({ names: ['Anna Smith'], courseName: 'SafePass', courseDate: '2026-10-01' });
        expect(ok).toBe(true);
        expect(openSpy).toHaveBeenCalledWith('/certificates?from=crm', '_blank', 'noopener');
        expect(localStorage.getItem(CERTIFICATES_HANDOFF_KEY)).not.toBeNull();
    });
});
