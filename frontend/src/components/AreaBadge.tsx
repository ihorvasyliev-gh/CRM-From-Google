import { MapPinCheck, MapPinSearch, MapPinX } from 'lucide-react';
import { areaBadgeInfo } from '../lib/serviceArea';
import type { StudentArea } from '../lib/types';
import MarkBadge from './MarkBadge';

const ICONS = {
    outside: MapPinX,
    approved: MapPinCheck,
    unknown: MapPinSearch,
} as const;

/**
 * The Cork City mark: red "Outside" for someone who lives outside our area, grey for an
 * approved outsider or an address that couldn't be placed. Nothing for everyone else.
 * `card` is the small pill of board cards; `badge` the list and profile badge.
 */
export default function AreaBadge({
    area,
    variant = 'badge',
    long = false,
    className = '',
}: {
    area: StudentArea | null | undefined;
    variant?: 'card' | 'badge';
    /** The profile's wording ("Outside Cork City") instead of the short one */
    long?: boolean;
    className?: string;
}) {
    const info = areaBadgeInfo(area);
    if (!info || !area || area === 'inside') return null;
    return (
        <MarkBadge
            variant={variant}
            tone={info.tone === 'danger' ? 'danger' : 'muted'}
            icon={ICONS[area]}
            text={long ? info.longLabel : info.label}
            title={info.title}
            testId="area-badge"
            data={{ area }}
            className={className}
        />
    );
}
