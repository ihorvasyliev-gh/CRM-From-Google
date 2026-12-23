import { beforeEach, describe, expect, it, vi } from 'vitest';

const preloads = vi.hoisted(() => ({ calls: [] as string[], fail: false }));
vi.mock('../components/lazyComponents', () => {
    const page = (name: string) => ({
        preload: async () => {
            preloads.calls.push(name);
            if (preloads.fail) throw new Error('offline');
        },
    });
    return {
        ADMIN_PAGES: { dashboard: page('Dashboard'), enrollments: page('EnrollmentBoard') },
        VIEWER_PAGES: { home: page('ViewerHome'), students: page('ViewerStudentsDirectory') },
        OutreachShell: page('OutreachShell'),
    };
});

import { preloadStartPage } from './startPage';

const signIn = (role?: string) => localStorage.setItem('sb-project-auth-token', JSON.stringify({
    access_token: 't', user: { id: 'u1', app_metadata: role ? { role } : {} },
}));

describe('preloadStartPage', () => {
    beforeEach(() => {
        localStorage.clear();
        preloads.calls = [];
        preloads.fail = false;
    });

    it.each([
        [undefined, '/enrollments', 'EnrollmentBoard'],
        ['admin', '/', 'Dashboard'],
        ['admin', '/no-such-page', 'Dashboard'],
        ['viewer', '/students', 'ViewerStudentsDirectory'],
        ['viewer', '/dashboard', 'ViewerHome'],
        ['outreach', '/', 'OutreachShell'],
        ['forms', '/pdf-forms', 'OutreachShell'],
    ])('role %s at %s downloads %s', async (role, pathname, page) => {
        signIn(role);
        await preloadStartPage(pathname);
        expect(preloads.calls).toEqual([page]);
    });

    it('downloads no page for someone signed out, or when the stored sign-in is unreadable', async () => {
        await preloadStartPage('/enrollments');
        localStorage.setItem('sb-project-auth-token', 'not json');
        await preloadStartPage('/enrollments');
        expect(preloads.calls).toEqual([]);
    });

    it('does not fail when the page cannot be downloaded: showing it tries again', async () => {
        signIn();
        preloads.fail = true;
        await expect(preloadStartPage('/enrollments')).resolves.toBeUndefined();
    });
});
