/** "1 student", "2 students"; pass the plural when it isn't singular + "s". */
export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
    return `${count} ${count === 1 ? singular : plural}`;
}
