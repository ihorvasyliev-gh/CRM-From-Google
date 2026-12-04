import type { EnrollmentWithRelations } from '../../lib/documentUtils';
import { employmentTypeLabel } from '../../lib/employmentTypes';
import { cleanVariant, fullName, type EmploymentStatusRow } from '../../lib/types';
import { formatDateDMY, formatLocalDate } from '../../lib/dateUtils';
import { darkHeader, downloadXlsx, valueCells, type Row, type XlsxSheet } from '../../lib/excelExport';
import { normalizeCorkAddress } from './analyticsUtils';
import type { CourseRun } from './courseRuns';
import { completedIn, registeredIn, type Insights } from './insights';
import { percent, type Narrative } from './narrative';
import { completionDay, formatPeriodLabel, registrationDay } from './summaryReport';

function formatStartedMonth(ym: string | null | undefined): string {
    if (!ym) return '';
    if (!/^\d{4}-\d{2}$/.test(ym)) return ym;
    return formatLocalDate(new Date(`${ym}-01T12:00:00`), { month: 'short', year: 'numeric' }, 'en-GB');
}

/**
 * The Analytics page as a workbook: the figures and their summary in words, then the people
 * behind them (who registered, who completed and what they answered in the outcome survey).
 */
export async function exportAnalyticsExcel({ insights, narrative, enrollments, employmentStatuses, courseName, runs }: {
    insights: Insights;
    narrative: Narrative;
    /** Counted enrollments registered or completed in the period */
    enrollments: EnrollmentWithRelations[];
    employmentStatuses: EmploymentStatusRow[];
    courseName: string | null;
    runs?: CourseRun[];
}): Promise<void> {
    const { summary, previous, previousOutcomes, period, queue, outcomes, fates, people } = insights;

    const heading = (title: string): Row => [
        { value: title, fontWeight: 'bold', fontSize: 12, textColor: '#FFFFFF', backgroundColor: '#1E293B', height: 22, columnSpan: 3 },
        null, null,
    ];
    const figure = (label: string, value: string | number, note = ''): Row => valueCells([label, value, note]);
    const text = (sentences: string[]): Row[] => sentences.map(s => [{ value: s, wrap: true, columnSpan: 3 }, null, null]);
    const shares = (items: { name: string; count: number }[], total: number): Row[] =>
        items.map(i => figure(i.name, i.count, `${percent(i.count, total)}%`));

    const compareDelta = (before: number | undefined, now: number) => {
        if (before === undefined || before === 0) return '';
        const diff = Math.round(((now - before) / before) * 100);
        return ` (${diff >= 0 ? '+' : ''}${diff}% vs ${formatPeriodLabel(previous!.period)})`;
    };

    const summaryRows: Row[] = [
        [{ value: 'Courses report', fontWeight: 'bold', fontSize: 16 }],
        [{ value: `${courseName ?? 'All courses'} · ${formatPeriodLabel(period)} · prepared ${formatDateDMY(new Date().toISOString())}`, textColor: '#64748B' }],
        [],
        heading('Summary'),
        ...text([...narrative.summary, ...narrative.courses]),
        [],
        heading('Key figures'),
        figure('People registered', summary.peopleRegistered, `${summary.registrations} course registrations${compareDelta(previous?.registrations, summary.registrations)}`),
        figure('People completed a course', summary.peopleCompleted, `${summary.completions} completions${compareDelta(previous?.completions, summary.completions)}`),
        figure('Course runs with graduates', summary.courseRuns, `across ${summary.coursesDelivered} courses`),
        ...(previous ? [
            figure(`Comparison period (${formatPeriodLabel(previous.period)})`, `${previous.peopleRegistered} registered / ${previous.peopleCompleted} completed`, `${previous.registrations} registrations, ${previous.completions} completions`),
        ] : []),
        ...(previousOutcomes && previousOutcomes.employmentRate !== null ? [
            figure(`Comparison employment rate (${formatPeriodLabel(previousOutcomes.period)})`, `${previousOutcomes.employmentRate}%`, `${previousOutcomes.working} of ${previousOutcomes.responded} answered`),
        ] : []),
        [],
        heading('Where registrations stand'),
        ...text(narrative.pipeline),
        figure('Period registrations: completed', fates.completed, `${percent(fates.completed, fates.total)}%`),
        figure('Period registrations: confirmed', fates.confirmed, `${percent(fates.confirmed, fates.total)}%`),
        figure('Period registrations: invited', fates.invited, `${percent(fates.invited, fates.total)}%`),
        figure('Period registrations: waiting', fates.waiting, `${percent(fates.waiting, fates.total)}%`),
        figure('Period registrations: withdrew / not accepted', fates.left, `${percent(fates.left, fates.total)}%`),
        figure('Waiting for an invitation today', queue.waiting),
        figure('Invited today', queue.invited),
        figure('Confirmed today', queue.confirmed),
        [],
        heading('Employment after the course'),
        ...text(narrative.outcomes),
        figure('Completed a course in the period (people)', outcomes.graduates),
        figure('Sent the survey', outcomes.asked, `${percent(outcomes.asked, outcomes.graduates)}%`),
        figure('Answered', outcomes.responded, `${percent(outcomes.responded, outcomes.asked)}% of those asked`),
        figure('Working', outcomes.working, outcomes.responded > 0
            ? `${percent(outcomes.working, outcomes.responded)}% of respondents (${percent(outcomes.working, outcomes.asked)}% of surveyed)`
            : '0%'),
        figure('Full-time', outcomes.fullTime),
        figure('Part-time', outcomes.partTime),
        figure('Self-employed', outcomes.selfEmployed),
        figure('CE / TUS', outcomes.ceTus),
        ...shares(outcomes.fields.map(f => ({ ...f, name: `Field: ${f.name}` })), outcomes.working),
        [],
        heading('Who registered'),
        ...text(narrative.people),
        ...shares(people.languages.map(s => ({ ...s, name: `Language: ${s.name}` })), people.total),
        ...shares(people.areas.map(s => ({ ...s, name: `Area: ${s.name}` })), people.total),
        ...shares(people.ages.map(s => ({ ...s, name: `Age: ${s.name}` })), people.total),
    ];

    const waitingBy = new Map(queue.courses.map(c => [c.courseId, c.waiting]));
    const table = (name: string, columns: [header: string, width: number][], rows: Row[]): XlsxSheet => ({
        name,
        rows: [darkHeader(columns.map(([header]) => header)), ...rows],
        widths: columns.map(([, width]) => width),
        stickyRows: 1,
        filterRow: 0,
    });

    const statusByStudent = new Map<string, EmploymentStatusRow>();
    for (const es of employmentStatuses) {
        if (!statusByStudent.has(es.student_id)) statusByStudent.set(es.student_id, es);
    }
    const person = (e: EnrollmentWithRelations) => {
        const s = e.students;
        const place = normalizeCorkAddress(s?.address || null, s?.eircode || null);
        return [fullName(s), s?.email || '', s?.phone || '', place.microDistrict, e.courses?.name || '', cleanVariant(e.courses?.name || '', e.course_variant)];
    };
    const PERSON_COLUMNS: [string, number][] = [['Name', 26], ['Email', 30], ['Phone', 16], ['Area', 22], ['Course', 30], ['Language', 14]];

    const registeredRows = enrollments
        .filter(e => registeredIn(e, period))
        .map(e => valueCells([...person(e), formatDateDMY(registrationDay(e)), e.status]));
    const completedRows = enrollments
        .filter(e => completedIn(e, period))
        .map(e => {
            const es = statusByStudent.get(e.student_id);
            const answered = es?.status === 'responded' || (es?.is_working !== null && es?.is_working !== undefined);
            const surveyLabel = es?.status === 'responded'
                ? 'Answered'
                : es?.status === 'pending'
                    ? (answered ? 'Follow-up sent' : 'Sent, no answer')
                    : answered
                        ? 'Answered'
                        : 'Not sent';
            return valueCells([
                ...person(e),
                formatDateDMY(completionDay(e)),
                surveyLabel,
                answered ? (es?.is_working ? 'Yes' : 'No') : '',
                answered && es?.is_working ? employmentTypeLabel(es.employment_type) : '',
                answered && es?.is_working ? es.field_of_work || '' : '',
                answered && es?.is_working ? formatStartedMonth(es.started_month) : '',
            ]);
        });

    const sheets: XlsxSheet[] = [
        { name: 'Summary', rows: summaryRows, widths: [46, 18, 60] },
        table('Courses', [['Course', 36], ['Registered', 14], ['Completed', 14], ['Course runs', 14], ['Waiting now', 14]],
            summary.courses.map(c => valueCells([c.name, c.registered, c.completed, c.runs, waitingBy.get(c.courseId) ?? 0]))),
        table('By month', [['Month', 14], ['Registered', 14], ['Completed', 14]],
            summary.months.map(m => valueCells([m.month, m.registered, m.completed]))),
    ];

    if (runs && runs.length > 0) {
        sheets.push(
            table('Course runs', [['Date', 16], ['Course', 34], ['Language', 16], ['Graduates', 12], ['In reports', 14]],
                runs.map(r => valueCells([
                    r.date ? formatDateDMY(r.date) : 'No date',
                    r.courseName,
                    r.variant,
                    r.graduates.length,
                    r.ignored ? 'Ignored' : 'Counted',
                ]))),
        );
    }

    sheets.push(
        table('Registered', [...PERSON_COLUMNS, ['Registered on', 16], ['Status today', 14]], registeredRows),
        table('Completed', [...PERSON_COLUMNS, ['Completed on', 16], ['Survey', 16], ['Working', 10], ['Type of work', 14], ['Field of work', 24], ['Started work', 14]], completedRows),
    );

    const safeCourse = courseName ? ` - ${courseName.replace(/[\\/:*?"<>|]/g, '').trim()}` : '';
    await downloadXlsx(sheets, `Courses report${safeCourse} ${period.start} to ${period.end}.xlsx`);
}
