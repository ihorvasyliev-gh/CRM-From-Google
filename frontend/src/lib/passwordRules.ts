export const MIN_PASSWORD_LENGTH = 12;

/** What is wrong with the new password, or null when it can be saved. */
export function newPasswordProblem(current: string, next: string, repeat: string): string | null {
    if (!next) return null;
    if (next.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters`;
    if (current && next === current) return 'The new password must differ from the current one';
    if (repeat && next !== repeat) return 'The two new passwords do not match';
    return null;
}
