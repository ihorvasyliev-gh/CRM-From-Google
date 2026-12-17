import { MapPinCheck, MapPinSearch, MapPinX } from 'lucide-react';
import { areaBadgeInfo } from '../lib/serviceArea';
import type { StudentArea } from '../lib/types';
import Badge from './ui/Badge';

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
    const Icon = ICONS[area];
    const text = long ? info.longLabel : info.label;

    if (variant === 'card') {
        const tone = info.tone === 'danger'
            ? 'bg-danger/10 text-status-rejected'
            : 'bg-surface-elevated text-muted border border-border-subtle';
        return (
            <span
                className={`card-pill inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] leading-none font-bold shrink-0 ${tone} ${className}`}
                title={info.title}
                data-testid="area-badge"
                data-area={area}
            >
                <Icon size={10} className="shrink-0" aria-hidden /> {text}
            </span>
        );
    }

    return (
        <span data-testid="area-badge" data-area={area} className={`inline-flex ${className}`}>
            <Badge
                tone={info.tone === 'danger' ? 'danger' : 'neutral'}
                title={info.title}
                icon={<Icon size={11} className="shrink-0" aria-hidden />}
            >
                {text}
            </Badge>
        </span>
    );
}
