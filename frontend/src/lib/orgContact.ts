import { useEffect, useState } from 'react';
import { supabase } from './supabase';

export const DEFAULT_ORGANIZER_NAME = 'Cork City Partnership';
export const DEFAULT_ORGANIZER_EMAIL = 'ivasyliev@partnershipcork.ie';

export interface PublicOrgContact {
    organizerName: string;
    organizerEmail: string;
}

export const DEFAULT_ORG_CONTACT: PublicOrgContact = {
    organizerName: DEFAULT_ORGANIZER_NAME,
    organizerEmail: DEFAULT_ORGANIZER_EMAIL,
};

let cachedContact: PublicOrgContact | null = null;
let inflight: Promise<PublicOrgContact> | null = null;

export function invalidateOrgContactCache(): void {
    cachedContact = null;
    inflight = null;
}

export async function fetchPublicOrgContact(): Promise<PublicOrgContact> {
    if (cachedContact) return cachedContact;
    if (inflight) return inflight;
    if (typeof (supabase as { rpc?: unknown })?.rpc !== 'function') {
        return DEFAULT_ORG_CONTACT;
    }

    inflight = (async () => {
        try {
            const res = await supabase.rpc('get_public_org_contact');
            if (!res || res.error || !res.data) {
                cachedContact = DEFAULT_ORG_CONTACT;
                return DEFAULT_ORG_CONTACT;
            }
            const row = Array.isArray(res.data) ? res.data[0] : res.data;
            const name = typeof row?.organizer_name === 'string' && row.organizer_name.trim()
                ? row.organizer_name.trim()
                : DEFAULT_ORGANIZER_NAME;
            const email = typeof row?.organizer_email === 'string' && row.organizer_email.trim()
                ? row.organizer_email.trim()
                : DEFAULT_ORGANIZER_EMAIL;
            const contact = { organizerName: name, organizerEmail: email };
            cachedContact = contact;
            return contact;
        } catch {
            cachedContact = DEFAULT_ORG_CONTACT;
            return DEFAULT_ORG_CONTACT;
        } finally {
            inflight = null;
        }
    })();

    return inflight;
}

export function useOrgContact(): PublicOrgContact {
    const [contact, setContact] = useState<PublicOrgContact>(() => cachedContact ?? DEFAULT_ORG_CONTACT);

    useEffect(() => {
        let cancelled = false;
        void fetchPublicOrgContact().then(next => {
            if (!cancelled) setContact(next);
        });
        return () => { cancelled = true; };
    }, []);

    return contact;
}

const ALLOWED_TAGS = new Set([
    'p', 'br', 'strong', 'b', 'em', 'i', 'u', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'a', 'span', 'div',
]);
const DROP_CONTENT_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math']);

function isSafeHref(href: string): boolean {
    const trimmed = href.trim().toLowerCase();
    return trimmed.startsWith('https://') || trimmed.startsWith('http://') || trimmed.startsWith('mailto:');
}

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function serializeSanitizedNode(node: Node): string {
    if (node.nodeType === 3) {
        return escapeHtml(node.textContent ?? '');
    }
    if (node.nodeType !== 1) return '';
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (DROP_CONTENT_TAGS.has(tag)) return '';

    const childrenHtml = Array.from(el.childNodes).map(serializeSanitizedNode).join('');
    if (!ALLOWED_TAGS.has(tag)) return childrenHtml;
    if (tag === 'br') return '<br />';

    if (tag === 'a') {
        const href = el.getAttribute('href') ?? '';
        if (!isSafeHref(href)) return childrenHtml;
        return `<a href="${escapeHtml(href.trim())}" target="_blank" rel="noopener noreferrer" class="underline text-brand-700 dark:text-brand-300">${childrenHtml}</a>`;
    }

    return `<${tag}>${childrenHtml}</${tag}>`;
}

/**
 * Strict allowlist HTML sanitizer for public course description / details blocks
 * rendered on `/c/:token`. Strips scripts, inline styles, event handlers, and unsafe URLs.
 */
export function sanitizePublicCourseHtml(rawHtml: string | null | undefined): string {
    if (!rawHtml || !rawHtml.trim()) return '';
    if (typeof DOMParser === 'undefined') {
        return escapeHtml(rawHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    }
    try {
        const doc = new DOMParser().parseFromString(rawHtml, 'text/html');
        const cleaned = Array.from(doc.body.childNodes).map(serializeSanitizedNode).join('').trim();
        // If text content is completely empty (e.g. "<p><br></p>"), return empty string
        const textOnly = (doc.body.textContent ?? '').trim();
        return textOnly ? cleaned : '';
    } catch {
        return '';
    }
}
