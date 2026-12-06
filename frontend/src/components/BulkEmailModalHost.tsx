import { Suspense, useEffect, useState } from 'react';
import { lazyWithRetry } from '../lib/lazyWithRetry';
import { subscribeBulkEmail, type BulkEmailPayload } from '../lib/mailtoHelper';
import { useDialogMount } from '../hooks/usePresence';

const BulkEmailModal = lazyWithRetry(() => import('./BulkEmailModal'));

/**
 * Lightweight subscriber host that keeps the BulkEmailModal chunk out of initial app shells
 * until an overflowing mailto: actually needs it.
 */
export default function BulkEmailModalHost() {
    const [payload, setPayload] = useState<BulkEmailPayload | null>(null);
    const [openCount, setOpenCount] = useState(0);
    const mount = useDialogMount(payload !== null);

    useEffect(() => {
        return subscribeBulkEmail(next => {
            setPayload(next);
            setOpenCount(c => c + 1);
        });
    }, []);

    if (!mount.mounted) return null;

    return (
        <Suspense fallback={null}>
            <BulkEmailModal
                key={`bulk-email-${openCount}`}
                payload={payload}
                onClose={() => setPayload(null)}
            />
        </Suspense>
    );
}
