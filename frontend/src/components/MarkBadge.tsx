import type { LucideIcon } from 'lucide-react';
import Badge from './ui/Badge';

export type MarkTone = 'danger' | 'warning' | 'muted';

const CARD_TONES: Record<MarkTone, string> = {
    danger: 'bg-danger/12 text-status-rejected border border-danger/20',
    warning: 'bg-warning/15 text-status-requested border border-warning/25',
    muted: 'bg-surface-elevated text-muted border border-border-subtle',
};

const BADGE_TONES = { danger: 'danger', warning: 'warning', muted: 'neutral' } as const;

/**
 * A mark on a student (Cork City, eligibility): the small pill of board cards (`card`), or the
 * list and profile badge (`badge`). `data` lands on the outer element as data-* attributes.
 */
export default function MarkBadge({
    variant,
    tone,
    icon: Icon,
    text,
    title,
    testId,
    data,
    className = '',
}: {
    variant: 'card' | 'badge';
    tone: MarkTone;
    icon: LucideIcon;
    text: string;
    title: string;
    testId: string;
    data?: Record<string, string>;
    className?: string;
}) {
    const dataAttrs = Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [`data-${k}`, v]));

    if (variant === 'card') {
        return (
            <span
                className={`card-pill inline-flex items-center gap-0.5 h-[18px] px-1.5 rounded-md text-[10px] leading-none font-semibold whitespace-nowrap shrink-0 ${CARD_TONES[tone]} ${className}`}
                title={title}
                data-testid={testId}
                {...dataAttrs}
            >
                <Icon size={10} className="shrink-0" aria-hidden /> {text}
            </span>
        );
    }

    return (
        <span data-testid={testId} {...dataAttrs} className={`inline-flex ${className}`}>
            <Badge tone={BADGE_TONES[tone]} title={title} icon={<Icon size={11} className="shrink-0" aria-hidden />}>
                {text}
            </Badge>
        </span>
    );
}
