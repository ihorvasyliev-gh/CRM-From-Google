import { Children, type HTMLAttributes } from 'react';
import { useListAnimation } from '../../hooks/useListAnimation';

const MAX_ANIMATED_ITEMS = 30;

interface AnimatedListProps extends HTMLAttributes<HTMLUListElement> {
    /** Disable FLIP animation (e.g. during virtualization or large batches). */
    enabled?: boolean;
    /** Changing this key swaps items instantaneously (filter/search switch). */
    resetKey?: unknown;
}

/** A <ul> whose items fade in and out and slide into place when the list changes (capped at 30 rows) */
export default function AnimatedList({ enabled = true, resetKey, children, ...props }: AnimatedListProps) {
    const active = enabled && Children.count(children) <= MAX_ANIMATED_ITEMS;
    const ref = useListAnimation<HTMLUListElement>(active, resetKey);
    return <ul ref={ref} {...props}>{children}</ul>;
}
