/** From this column width on, cards go two in a row */
const PAIR_MIN_WIDTH = 580;
/** From this card width on, a card fits course and contacts on one line */
const WIDE_CARD_MIN_WIDTH = 336;

/** How the cards of a column of this width are laid out (0: not measured, as in tests) */
export function cardLayout(columnWidth: number): { perRow: 1 | 2; wide: boolean } {
    const perRow = columnWidth >= PAIR_MIN_WIDTH ? 2 : 1;
    // Without the column's padding and scrollbar, and the gap between two cards
    const cardWidth = (columnWidth - 28 - 6 * (perRow - 1)) / perRow;
    return { perRow, wide: cardWidth >= WIDE_CARD_MIN_WIDTH };
}
