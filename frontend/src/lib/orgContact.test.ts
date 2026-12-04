import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    DEFAULT_ORG_CONTACT,
    fetchPublicOrgContact,
    invalidateOrgContactCache,
    sanitizePublicCourseHtml,
} from './orgContact';

const rpcMock = vi.fn();
vi.mock('./supabase', () => ({
    supabase: {
        rpc: (...args: unknown[]) => rpcMock(...args),
    },
}));

describe('sanitizePublicCourseHtml', () => {
    it('strips script/style/iframe tags and event handler attributes', () => {
        const dirty =
            '<p onclick="alert(1)" style="color:red">Welcome <strong>all</strong><script>alert("xss")</script></p><iframe src="https://evil.test"></iframe>';
        const clean = sanitizePublicCourseHtml(dirty);
        expect(clean).toBe('<p>Welcome <strong>all</strong></p>');
        expect(clean).not.toContain('script');
        expect(clean).not.toContain('onclick');
        expect(clean).not.toContain('iframe');
    });

    it('keeps safe https/mailto links with rel=noopener noreferrer and strips javascript: hrefs', () => {
        const html =
            '<p><a href="https://partnershipcork.ie">Website</a> · <a href="javascript:alert(1)">Click</a></p>';
        const clean = sanitizePublicCourseHtml(html);
        expect(clean).toContain('href="https://partnershipcork.ie"');
        expect(clean).toContain('rel="noopener noreferrer"');
        expect(clean).not.toContain('javascript:');
        expect(clean).toContain('Click');
    });

    it('returns empty string for empty or whitespace-only markup', () => {
        expect(sanitizePublicCourseHtml('')).toBe('');
        expect(sanitizePublicCourseHtml('<p><br></p>')).toBe('');
    });
});

describe('fetchPublicOrgContact', () => {
    beforeEach(() => {
        invalidateOrgContactCache();
        rpcMock.mockReset();
    });

    it('returns RPC contact values and caches them', async () => {
        rpcMock.mockResolvedValue({
            data: [{ organizer_name: 'Cork Training Hub', organizer_email: 'training@example.ie' }],
            error: null,
        });
        const first = await fetchPublicOrgContact();
        const second = await fetchPublicOrgContact();
        expect(first).toEqual({ organizerName: 'Cork Training Hub', organizerEmail: 'training@example.ie' });
        expect(second).toEqual(first);
        expect(rpcMock).toHaveBeenCalledTimes(1);
    });

    it('falls back to defaults and caches when RPC fails', async () => {
        rpcMock.mockResolvedValue({ data: null, error: { message: 'rpc missing' } });
        const first = await fetchPublicOrgContact();
        const second = await fetchPublicOrgContact();
        expect(first).toEqual(DEFAULT_ORG_CONTACT);
        expect(second).toEqual(DEFAULT_ORG_CONTACT);
        expect(rpcMock).toHaveBeenCalledTimes(1);
    });
});
