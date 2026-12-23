import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { lazyWithRetry } from './lazyWithRetry';

const Page = ({ name = 'Page' }: { name?: string }) => <p>{name} content</p>;
const show = (ui: React.ReactNode) => render(<Suspense fallback={<p>Loading</p>}>{ui}</Suspense>);

describe('lazyWithRetry', () => {
    afterEach(() => {
        delete (window as { __crmRecoverAssets?: unknown }).__crmRecoverAssets;
        vi.restoreAllMocks();
    });

    it('shows the fallback while the code downloads, then the component', async () => {
        const Lazy = lazyWithRetry(async () => ({ default: Page }));
        show(<Lazy name="Board" />);
        expect(screen.getByText('Loading')).toBeInTheDocument();
        expect(await screen.findByText('Board content')).toBeInTheDocument();
    });

    it('appears in the first render, without a fallback, once preloaded', async () => {
        const load = vi.fn(async () => ({ default: Page }));
        const Lazy = lazyWithRetry(load);
        await Promise.all([Lazy.preload(), Lazy.preload()]);

        show(<Lazy name="Board" />);
        expect(screen.queryByText('Loading')).not.toBeInTheDocument();
        expect(screen.getByText('Board content')).toBeInTheDocument();
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('downloads again when shown after a preload that failed', async () => {
        const load = vi.fn()
            .mockRejectedValueOnce(new Error('offline'))
            .mockResolvedValue({ default: Page });
        const Lazy = lazyWithRetry<typeof Page>(load);
        await expect(Lazy.preload()).rejects.toThrow('offline');

        show(<Lazy name="Board" />);
        expect(await screen.findByText('Board content')).toBeInTheDocument();
        expect(load).toHaveBeenCalledTimes(2);
    });

    it('asks for the new version when a deploy has replaced the code', async () => {
        const recover = vi.fn(async () => true);
        (window as { __crmRecoverAssets?: unknown }).__crmRecoverAssets = recover;
        const url = 'https://crm.example/assets/Board-1a2b.js';
        const Lazy = lazyWithRetry<typeof Page>(async () => {
            throw new TypeError(`Failed to fetch dynamically imported module: ${url}`);
        });

        show(<Lazy />);
        await act(async () => {});
        expect(recover).toHaveBeenCalledWith(url);
        // The page reloads: the fallback stays until then
        expect(screen.getByText('Loading')).toBeInTheDocument();
    });
});
