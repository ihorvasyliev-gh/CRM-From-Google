import { useState, useMemo, useCallback, useDeferredValue, startTransition, memo, Suspense } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Award, BookOpen, Eye, EyeOff, FileSpreadsheet, FileText, Globe, LayoutDashboard } from 'lucide-react';
import { fetchEmploymentStatuses, setExcludedFromReports } from '../lib/queries';
import { toast } from '../lib/toast';
import { lazyWithRetry } from '../lib/lazyWithRetry';
import { usePersistentState } from '../hooks/usePersistentState';
import { useEnrollmentList } from '../hooks/useEnrollments';
import { useDialogMount, useLastPresent } from '../hooks/usePresence';
import type { EnrollmentWithRelations } from '../lib/documentUtils';
import { cleanVariant, type EmploymentStatusRow, type Student } from '../lib/types';
import { Button } from './ui/Button';
import { Segmented, UnderlineTabs, type UnderlineTab } from './ui/Tabs';
import { DateInput } from './ui/DatePicker';
import { fieldCls } from './ui/styles';
import { SelectField } from './ui/FieldPrimitives';
import DrillDownModal from './Analytics/DrillDownModal';
import Overview from './Analytics/Overview';
import { enrollmentRunKey, isReportable, listCourseRuns } from './Analytics/courseRuns';
import { buildInsights, completedIn, dataSpan, registeredIn } from './Analytics/insights';
import { buildNarrative } from './Analytics/narrative';
import {
    REPORT_PRESETS, formatPeriodLabel, presetPeriod, toDayKey,
    type ReportPeriod, type ReportPresetId,
} from './Analytics/summaryReport';

// memo(): opening a drill-down or the student drawer re-renders Analytics; the combinations
// tool only needs to re-render when its data changes
const MultiCourseCompletersTab = memo(lazyWithRetry(() => import('./Analytics/MultiCourseCompletersTab')));
const SummaryReportModal = lazyWithRetry(() => import('./Analytics/SummaryReportModal'));
const StudentDetail = lazyWithRetry(() => import('./StudentDetail'));

const EMPTY_ENROLLMENTS: EnrollmentWithRelations[] = [];
const EMPTY_STATUSES: EmploymentStatusRow[] = [];

export type AnalyticsView = 'overview' | 'combinations';
type PresetId = ReportPresetId | 'all' | 'custom';
type CompareMode = 'previous' | 'yoy';

const PRESET_IDS: PresetId[] = [...REPORT_PRESETS.map(p => p.id), 'all', 'custom'];
const PRESET_OPTIONS = [...REPORT_PRESETS.map(p => ({ value: p.id as PresetId, label: p.label })), { value: 'all' as PresetId, label: 'All time' }];

const VIEWS: UnderlineTab<AnalyticsView>[] = [
    { value: 'overview', label: 'Overview', icon: LayoutDashboard },
    { value: 'combinations', label: 'Course combinations', icon: Award },
];

const isReportPeriod = (v: unknown): v is ReportPeriod =>
    typeof v === 'object' && v !== null
    && typeof (v as { start?: unknown }).start === 'string'
    && typeof (v as { end?: unknown }).end === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test((v as { start: string }).start)
    && /^\d{4}-\d{2}-\d{2}$/.test((v as { end: string }).end);

export default function Analytics({ onOpenStudentDetail }: { onOpenStudentDetail?: (studentId: string) => void } = {}) {
    const [view, setView] = usePersistentState<AnalyticsView>('analytics.view', 'overview', {
        validate: (v): v is AnalyticsView => v === 'overview' || v === 'combinations',
    });
    const [preset, setPreset] = usePersistentState<PresetId>('analytics.period', 'ytd', {
        validate: (v): v is PresetId => typeof v === 'string' && PRESET_IDS.includes(v as PresetId),
    });
    const [custom, setCustom] = usePersistentState<ReportPeriod>('analytics.custom', () => presetPeriod('ytd'), {
        validate: isReportPeriod,
    });
    const [courseId, setCourseId] = usePersistentState<string>('analytics.course', 'all', {
        validate: (v): v is string => typeof v === 'string',
    });
    const [language, setLanguage] = usePersistentState<string>('analytics.language', 'all', {
        validate: (v): v is string => typeof v === 'string',
    });
    const [compareMode, setCompareMode] = usePersistentState<CompareMode>('analytics.compareMode', 'previous', {
        validate: (v): v is CompareMode => v === 'previous' || v === 'yoy',
    });

    const [drillDown, setDrillDown] = useState<{
        isOpen: boolean;
        title: string;
        data: EnrollmentWithRelations[];
        /** Set when the list is the graduates of a course run */
        runKey?: string;
    }>({ isOpen: false, title: '', data: [] });
    const [selectedStudent, setSelectedStudent] = useState<Student | null>(null);
    const shownStudent = useLastPresent(selectedStudent);
    const [isExporting, setIsExporting] = useState(false);
    // The report dialog's chunk loads on first open and stays mounted after, so it can animate out
    const [reportOpen, setReportOpen] = useState(false);
    const [reportLoaded, setReportLoaded] = useState(false);

    // Every enrollment: the figures wait for older history, which loads after the current ones
    const enrollmentList = useEnrollmentList();
    const allEnrollments = enrollmentList.complete ? enrollmentList.data ?? EMPTY_ENROLLMENTS : EMPTY_ENROLLMENTS;
    const loading = !enrollmentList.complete;

    const { data: employmentStatuses = EMPTY_STATUSES } = useQuery({
        queryKey: ['analytics_employment_statuses_v1'],
        queryFn: fetchEmploymentStatuses,
        // Realtime sync refreshes it on changes; the page stays mounted between visits, and a
        // short staleTime re-read every status on each return
    });

    const courses = useMemo(() => {
        const names = new Map<string, string>();
        for (const e of allEnrollments) {
            if (e.courses?.id && e.courses.name) names.set(e.courses.id, e.courses.name);
        }
        return [...names].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    }, [allEnrollments]);

    const languages = useMemo(() => {
        const set = new Set<string>();
        for (const e of allEnrollments) {
            const v = cleanVariant(e.courses?.name || '', e.course_variant);
            if (v) set.add(v);
        }
        return [...set].sort((a, b) => a.localeCompare(b));
    }, [allEnrollments]);

    const effectiveCourseId = courseId === 'all' || courses.length === 0 || courses.some(c => c.id === courseId) ? courseId : 'all';
    const effectiveLanguage = language === 'all' || languages.length === 0 || languages.includes(language) ? language : 'all';
    const courseName = effectiveCourseId === 'all' ? null : courses.find(c => c.id === effectiveCourseId)?.name ?? null;
    const scopeLabel = [courseName, effectiveLanguage !== 'all' ? effectiveLanguage : null].filter(Boolean).join(' · ') || null;

    // The chosen course(s) & language: every enrollment (to list ignored course runs), and the counted ones
    const allReportable = useMemo(() => allEnrollments.filter(isReportable), [allEnrollments]);
    const scoped = useMemo(() => {
        let list = effectiveCourseId === 'all' ? allEnrollments : allEnrollments.filter(e => e.course_id === effectiveCourseId);
        if (effectiveLanguage !== 'all') {
            list = list.filter(e => cleanVariant(e.courses?.name || '', e.course_variant) === effectiveLanguage);
        }
        return list;
    }, [allEnrollments, effectiveCourseId, effectiveLanguage]);
    const counted = useMemo(() => scoped.filter(isReportable), [scoped]);

    const period = useMemo<ReportPeriod>(() => {
        if (preset === 'custom') return custom;
        if (preset === 'all') return dataSpan(counted) ?? presetPeriod('ytd');
        return presetPeriod(preset);
    }, [preset, custom, counted]);

    // The figures render from a single deferred bundle so changing preset/compareMode/period
    // never runs buildInsights twice in a row.
    const reportInputs = useMemo(
        () => ({ counted, allReportable, scoped, period, preset, compareMode }),
        [counted, allReportable, scoped, period, preset, compareMode],
    );
    const deferredInputs = useDeferredValue(reportInputs);
    const {
        counted: deferredCounted,
        allReportable: deferredAllReportable,
        scoped: deferredScoped,
        period: deferredPeriod,
        preset: deferredPreset,
        compareMode: deferredCompareMode,
    } = deferredInputs;
    const isStale = deferredInputs !== reportInputs;

    const insights = useMemo(
        () => buildInsights(deferredCounted, employmentStatuses, deferredPeriod, {
            compare: deferredPreset !== 'all',
            compareMode: deferredCompareMode,
        }),
        [deferredCounted, employmentStatuses, deferredPeriod, deferredPreset, deferredCompareMode],
    );
    const narrative = useMemo(() => buildNarrative(insights), [insights]);
    const runs = useMemo(() => listCourseRuns(deferredScoped, e => completedIn(e, deferredPeriod)), [deferredScoped, deferredPeriod]);
    const inPeriod = useMemo(
        () => deferredCounted.filter(e => registeredIn(e, deferredPeriod) || completedIn(e, deferredPeriod)),
        [deferredCounted, deferredPeriod],
    );
    const inPeriodAllCourses = useMemo(
        () => deferredAllReportable.filter(e => registeredIn(e, deferredPeriod) || completedIn(e, deferredPeriod)),
        [deferredAllReportable, deferredPeriod],
    );

    // What the Outcomes page shows: everyone who ever completed a course, ignored runs included
    const everyGraduate = useMemo(() => {
        const people = new Set(allEnrollments.filter(e => e.status === 'completed' && e.student_id).map(e => e.student_id));
        const seen = new Set<string>();
        let working = 0;
        for (const es of employmentStatuses) {
            if (seen.has(es.student_id) || !people.has(es.student_id)) continue;
            seen.add(es.student_id);
            if (es.status === 'responded' && es.is_working) working++;
        }
        return { graduates: people.size, working };
    }, [allEnrollments, employmentStatuses]);

    const choosePreset = (id: PresetId) => startTransition(() => setPreset(id));
    const setStart = (start: string) => {
        if (!start) return;
        setCustom({ start, end: start > period.end ? start : period.end });
        setPreset('custom');
    };
    const setEnd = (end: string) => {
        if (!end) return;
        setCustom({ start: end < period.start ? end : period.start, end });
        setPreset('custom');
    };

    const handleDrillDown = useCallback((title: string, data: EnrollmentWithRelations[], runKey?: string) => {
        setDrillDown({ isOpen: true, title, data, runKey });
    }, []);
    const handleCloseDrillDown = useCallback(() => {
        setDrillDown(prev => ({ ...prev, isOpen: false }));
    }, []);
    const handleOpenStudent = useCallback((student: Student) => {
        if (onOpenStudentDetail) {
            onOpenStudentDetail(student.id);
        } else {
            setSelectedStudent(student);
        }
    }, [onOpenStudentDetail]);

    // A whole course run (all its enrollments, whatever the filters) in or out of reports
    const queryClient = useQueryClient();
    const handleSetRunIgnored = useCallback(async (runKey: string, ignore: boolean) => {
        const ids = new Set(allEnrollments.filter(e => enrollmentRunKey(e) === runKey).map(e => e.id));
        if (ids.size === 0) return;
        try {
            await setExcludedFromReports([...ids], ignore);
        } catch {
            toast.error('Could not save. Is migration 82 applied?');
            return;
        }
        queryClient.setQueryData<EnrollmentWithRelations[]>(['enrollments'], old =>
            old?.map(e => (ids.has(e.id) ? { ...e, exclude_from_reports: ignore } : e)),
        );
        toast.success(ignore ? 'Course run left out of Analytics and reports' : 'Course run counted in Analytics and reports again');
    }, [allEnrollments, queryClient]);

    // The course run a drill-down lists: ignored when none of its enrollments is counted
    const drillDownMount = useDialogMount(drillDown.isOpen);
    const drillRunKey = drillDown.runKey;
    const drillRunIgnored = useMemo(() => {
        if (!drillRunKey) return false;
        const run = allEnrollments.filter(e => enrollmentRunKey(e) === drillRunKey);
        return run.length > 0 && !run.some(isReportable);
    }, [allEnrollments, drillRunKey]);
    const [savingDrillRun, setSavingDrillRun] = useState(false);
    const toggleDrillRun = async () => {
        if (!drillRunKey) return;
        setSavingDrillRun(true);
        try {
            await handleSetRunIgnored(drillRunKey, !drillRunIgnored);
        } finally {
            setSavingDrillRun(false);
        }
    };

    const handleExportExcel = async () => {
        setIsExporting(true);
        try {
            const { exportAnalyticsExcel } = await import('./Analytics/analyticsExcel');
            await exportAnalyticsExcel({
                insights,
                narrative,
                enrollments: inPeriod,
                employmentStatuses,
                courseName: scopeLabel,
                runs,
            });
        } catch {
            toast.error('Could not make the Excel file');
        } finally {
            setIsExporting(false);
        }
    };

    const today = toDayKey(new Date());
    const nothingLoaded = !loading && counted.length === 0;

    return (
        <div className="flex-1 flex flex-col gap-4 sm:gap-5 pb-12 max-w-[1400px] mx-auto w-full">
            <UnderlineTabs tabs={VIEWS} value={view} onChange={v => startTransition(() => setView(v))} ariaLabel="Analytics views" />

            {/* Period · course · language · compare · exports */}
            <div className="rounded-2xl bg-surface border border-border-subtle shadow-card p-3 sm:p-3.5 flex flex-col gap-3">
                <div className="flex flex-col lg:flex-row lg:items-center gap-3">
                    <Segmented options={PRESET_OPTIONS} value={preset} onChange={choosePreset} ariaLabel="Period" className="lg:shrink-0" />
                    <div className="flex items-center gap-1.5 lg:ml-auto">
                        <DateInput id="analytics-start" value={period.start} max={today} onChange={setStart} className={`${fieldCls} flex-1 lg:flex-none lg:w-[9.5rem] text-xs font-semibold whitespace-nowrap`} />
                        <span className="text-muted text-xs" aria-hidden>–</span>
                        <DateInput id="analytics-end" value={period.end} max={today} onChange={setEnd} className={`${fieldCls} flex-1 lg:flex-none lg:w-[9.5rem] text-xs font-semibold whitespace-nowrap`} />
                    </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 min-w-0 flex-1">
                        <SelectField label="Course" value={effectiveCourseId} onChange={setCourseId} icon={<BookOpen size={14} />} className="w-full sm:w-56">
                            <option value="all">All courses</option>
                            {courses.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </SelectField>
                        {languages.length > 1 && (
                            <SelectField label="Language" value={effectiveLanguage} onChange={setLanguage} icon={<Globe size={14} />} className="w-full sm:w-44">
                                <option value="all">All languages</option>
                                {languages.map(lang => <option key={lang} value={lang}>{lang}</option>)}
                            </SelectField>
                        )}
                        {preset !== 'all' && (
                            <Segmented<CompareMode>
                                ariaLabel="Comparison period"
                                value={compareMode}
                                onChange={setCompareMode}
                                options={[
                                    { value: 'previous', label: 'Prev period', title: 'Compare with the immediately preceding period' },
                                    { value: 'yoy', label: 'Last year (YoY)', title: 'Compare with the same calendar dates one year earlier' },
                                ]}
                            />
                        )}
                        <p className="text-xs text-muted" aria-live="polite">
                            Showing <span className="font-semibold text-primary">{formatPeriodLabel(period)}</span>
                        </p>
                    </div>
                    <div className="flex items-center gap-2">
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={handleExportExcel}
                            loading={isExporting}
                            disabled={loading || nothingLoaded}
                            title="The figures on this page and the people behind them, as an Excel file"
                        >
                            {!isExporting && <FileSpreadsheet size={14} />}
                            Excel
                        </Button>
                        <Button
                            variant="primary"
                            size="sm"
                            onClick={() => { setReportLoaded(true); setReportOpen(true); }}
                            disabled={loading || nothingLoaded}
                            title="A one- or two-page A4 report for this period, with the figures explained in words"
                        >
                            <FileText size={14} />
                            PDF report
                        </Button>
                    </div>
                </div>
            </div>

            <div className={`transition-opacity duration-200 ${isStale ? 'opacity-60' : ''}`}>
                {view === 'overview' ? (
                    <Overview
                        insights={insights}
                        narrative={narrative}
                        enrollments={deferredCounted}
                        employmentStatuses={employmentStatuses}
                        runs={runs}
                        everyGraduate={effectiveCourseId === 'all' && effectiveLanguage === 'all' ? everyGraduate : null}
                        loading={loading}
                        onDrillDown={handleDrillDown}
                        onSetRunIgnored={handleSetRunIgnored}
                    />
                ) : (
                    <Suspense
                        fallback={
                            <div className="flex flex-col items-center justify-center py-24 text-muted gap-3">
                                <div className="w-8 h-8 rounded-full border-2 border-brand-500/20 border-t-brand-500 animate-spin" />
                            </div>
                        }
                    >
                        <MultiCourseCompletersTab
                            allEnrollments={deferredAllReportable}
                            filteredEnrollments={inPeriodAllCourses}
                            employmentStatuses={employmentStatuses}
                            onOpenStudent={handleOpenStudent}
                        />
                    </Suspense>
                )}
            </div>

            {reportLoaded && (
                <Suspense fallback={null}>
                    <SummaryReportModal
                        open={reportOpen}
                        onClose={() => setReportOpen(false)}
                        insights={insights}
                        narrative={narrative}
                        courseName={scopeLabel}
                    />
                </Suspense>
            )}

            {drillDownMount.mounted && (
                <DrillDownModal
                    key={`drill-${drillDownMount.key}`}
                    isOpen={drillDown.isOpen}
                    onClose={handleCloseDrillDown}
                    title={drillDown.title}
                    data={drillDown.data}
                    employmentStatuses={employmentStatuses}
                    actions={drillRunKey && (
                        <Button
                            variant={drillRunIgnored ? 'brand-soft' : 'secondary'}
                            size="sm"
                            loading={savingDrillRun}
                            onClick={toggleDrillRun}
                            title={drillRunIgnored
                                ? 'Count this course run in Analytics and the PDF report again'
                                : 'Leave this course run out of Analytics and the PDF report'}
                        >
                            {!savingDrillRun && (drillRunIgnored ? <Eye size={14} /> : <EyeOff size={14} />)}
                            {drillRunIgnored ? 'Ignored · Count again' : 'Ignore in reports'}
                        </Button>
                    )}
                    onSelectStudent={student => {
                        if (onOpenStudentDetail) {
                            onOpenStudentDetail(student.id);
                        } else {
                            setSelectedStudent(student);
                        }
                    }}
                />
            )}

            {!onOpenStudentDetail && shownStudent && (
                <Suspense fallback={null}>
                    <StudentDetail
                        open={!!selectedStudent}
                        student={shownStudent}
                        onClose={() => setSelectedStudent(null)}
                        onStudentUpdated={setSelectedStudent}
                    />
                </Suspense>
            )}
        </div>
    );
}
