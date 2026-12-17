import { memo, Suspense, useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient, keepPreviousData, type InfiniteData } from '@tanstack/react-query';
import { Plus, Edit2, Trash2, ChevronRight, ChevronUp, ChevronDown, ChevronsUpDown, Loader2, Users, Phone, MessageSquare, X, Copy, Check, ExternalLink } from 'lucide-react';
import { lazyWithRetry } from '../lib/lazyWithRetry';
import StudentModal from './StudentModal';
import { useDialogMount, useLastPresent } from '../hooks/usePresence';
import { usePersistentState } from '../hooks/usePersistentState';
import { isAnyModalOpen } from '../hooks/useModalBehavior';
import { useStudentFlags } from '../hooks/useStudentFlags';
import { useIsSmallScreen } from '../hooks/useScreenSize';
import { usePageVirtualizer } from '../hooks/usePageVirtualizer';
import ConfirmDialog from './ConfirmDialog';

const StudentDetail = lazyWithRetry(() => import('./StudentDetail'));
const EnrollmentModal = lazyWithRetry(() => import('./EnrollmentModal'));
import { notify, showToast } from '../lib/toast';
import { Student, StudentFormData, StudentPayload, fullName, getAvatarGradient } from '../lib/types';
import { useDebounce } from '../hooks/useDebounce';
import SearchInput from './ui/SearchInput';
import Badge from './ui/Badge';
import AreaBadge from './AreaBadge';
import EligibilityBadge from './EligibilityBadge';
import { studentEligibilityReason } from '../lib/eligibility';
import { Toolbar } from './ui/Card';
import { Button, IconButton } from './ui/Button';
import { EmptyState, SkeletonRows } from './ui/States';
import { tableCls, theadCls, thCls, tbodyCls, tdCls } from './ui/styles';
import { formatPhoneForWhatsApp, formatPhoneForCall, formatPhoneDisplay, safeIrisUrl } from '../lib/contactUtils';
import { fetchOptedOutEmails, partitionByOptOut, skippedNote } from '../lib/emailOptOut';
import { formatDisplayDate } from '../lib/dateUtils';
import { fetchCourses, type StudentsPage } from '../lib/queries';
import { useEnrollmentList, type EnrollmentRow } from '../hooks/useEnrollments';
import { STATUS_CONFIG } from '../lib/statusConfig';
import { CustomTooltip } from './ui/Tooltip';
import { createStudent, deleteStudent, fetchStudent, updateStudent } from '../lib/students';
import { removeCachedEnrollments } from '../lib/enrollmentCache';
import { applyStudentChange } from '../lib/studentCache';
import type { NavigateFn, NavState } from '../lib/navigation';
import { errorMessage } from '../lib/errors';
import MergeModal from './MergeModal';
import StudentFilterBar from './Students/StudentFilterBar';
import StudentBulkBar from './Students/StudentBulkBar';
import BulkEnrollModal from './Students/BulkEnrollModal';
import { exportStudentsToExcel } from './Students/studentExport';
import {
    DEFAULT_LIST_SORT, NO_FILTERS, fetchAdminStudentsRpcPage, fetchAllStudents, fetchStudentsListPage, firstDirection, hasFilters, matchesFilters,
    deleteStudentMessage, needsAllStudents, sortStudents, type ListSort, type StudentFilters,
} from './Students/studentListData';

function SkeletonRow() {
    return (
        <tr className="animate-pulse">
            <td className={`${tdCls} w-10 pr-0`}><div className="w-4 h-4 rounded-sm bg-muted/15" /></td>
            <td className={tdCls}>
                <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-full bg-muted/15" />
                    <div className="space-y-1.5">
                        <div className="h-3.5 w-32 rounded-sm bg-muted/15" />
                        <div className="h-3 w-44 rounded-sm bg-muted/10" />
                    </div>
                </div>
            </td>
            <td className={tdCls}><div className="h-3.5 w-28 rounded-sm bg-muted/15" /></td>
            <td className={tdCls}><div className="h-3.5 w-32 rounded-sm bg-muted/10" /></td>
            <td className={tdCls}><div className="h-5 w-24 rounded-sm bg-muted/15" /></td>
            <td className={`${tdCls} hidden lg:table-cell`}><div className="h-5 w-16 rounded-sm bg-muted/15" /></td>
            <td className={`${tdCls} hidden xl:table-cell`}><div className="h-3.5 w-20 rounded-sm bg-muted/10" /></td>
            <td className={tdCls}><div className="h-3.5 w-16 rounded-sm bg-muted/10 ml-auto" /></td>
        </tr>
    );
}

// A student's courses, the ones still going first
const STATUS_RANK: Record<string, number> = {
    confirmed: 0,
    invited: 1,
    requested: 2,
    completed: 3,
    withdrawn: 4,
    rejected: 5,
};
const SHOWN_COURSES = 2;

/** The courses a student is in (already pre-sorted by status rank in enrollmentsByStudent). */
const StudentCourses = memo(function StudentCourses({ enrollments, loading }: { enrollments: EnrollmentRow[] | undefined; loading: boolean }) {
    if (!enrollments?.length) {
        return loading
            ? <div className="h-3.5 w-24 rounded-sm bg-muted/10 animate-pulse" />
            : <span className="text-xs text-muted">No courses</span>;
    }
    const more = enrollments.length - SHOWN_COURSES;
    return (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
            {enrollments.slice(0, SHOWN_COURSES).map(e => {
                const cfg = STATUS_CONFIG[e.status];
                return (
                    <CustomTooltip key={e.id} content={`${e.courses?.name ?? 'Course'}: ${cfg?.label ?? e.status}`}>
                        <span className={`inline-flex items-center gap-1 max-w-48 text-xs font-medium ${cfg?.color ?? 'text-muted'} [&_svg]:size-3 [&_svg]:shrink-0`}>
                            {cfg?.icon}
                            <span className="truncate">{e.courses?.name ?? 'Course'}</span>
                            <span className="sr-only">({cfg?.label ?? e.status})</span>
                        </span>
                    </CustomTooltip>
                );
            })}
            {more > 0 && (
                <CustomTooltip content={enrollments.slice(SHOWN_COURSES).map(e => `${e.courses?.name ?? 'Course'}: ${STATUS_CONFIG[e.status]?.label ?? e.status}`).join('\n')}>
                    <span className="text-xs font-semibold text-muted">+{more}</span>
                </CustomTooltip>
            )}
        </div>
    );
});

/** A column header that sorts the list; aria-sort tells screen readers which one is in use */
function SortHeader({ label, column, sort, onSort, className = '' }: {
    label: string; column: ListSort['key']; sort: ListSort; onSort: (s: ListSort) => void; className?: string;
}) {
    const active = sort.key === column;
    const firstDir = firstDirection(column);
    const Icon = !active ? ChevronsUpDown : sort.dir === 'asc' ? ChevronUp : ChevronDown;
    return (
        <th className={`${thCls} ${className}`} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
            <button
                type="button"
                onClick={() => onSort({ key: column, dir: active ? (sort.dir === 'asc' ? 'desc' : 'asc') : firstDir })}
                className={`group/sort inline-flex items-center gap-1 -mx-1 px-1 rounded-md uppercase tracking-wider transition-colors hover:text-primary ${active ? 'text-primary' : ''}`}
            >
                {label}
                <Icon size={13} className={active ? '' : 'opacity-40 group-hover/sort:opacity-100'} aria-hidden />
            </button>
        </th>
    );
}

/** Cache updater for the loaded student pages that rewrites each page's students. */
const mapStudentPages = (update: (students: Student[]) => Student[]) =>
    (oldData: InfiniteData<StudentsPage> | undefined) => oldData && {
        ...oldData,
        pages: oldData.pages.map(page => ({ ...page, data: update(page.data) })),
    };

const isListSort = (v: unknown): v is ListSort =>
    !!v && typeof v === 'object' && 'key' in v && 'dir' in v
    && ['created_at', 'name', 'phone', 'courses', 'eircode', 'iris_id'].includes((v as ListSort).key)
    && ((v as ListSort).dir === 'asc' || (v as ListSort).dir === 'desc');

const isStudentFilters = (v: unknown): v is StudentFilters =>
    !!v && typeof v === 'object' && 'noCourses' in v && typeof (v as StudentFilters).noCourses === 'boolean';

interface StudentListProps {
    onNavigate?: NavigateFn;
    onOpenStudentDetail?: (student: Student, actions?: { onEdit?: (s: Student) => void; onDelete?: (s: Student) => void; studentList?: Student[] }) => void;
    navState?: NavState | null;
    navKey?: string;
}


/** A row's tick box; clicks on it never open the student (supports Shift+Click range selection) */
function SelectBox({ checked, onToggle, label, indeterminate = false }: { checked: boolean; onToggle: (shiftKey?: boolean) => void; label: string; indeterminate?: boolean }) {
    const lastShiftRef = useRef(false);
    return (
        <input
            type="checkbox"
            checked={checked}
            ref={el => { if (el) el.indeterminate = indeterminate && !checked; }}
            onClick={e => {
                e.stopPropagation();
                lastShiftRef.current = e.shiftKey;
                if (e.shiftKey) window.getSelection?.()?.removeAllRanges();
            }}
            onChange={() => {
                const shift = lastShiftRef.current;
                lastShiftRef.current = false;
                onToggle(shift);
            }}
            onKeyDown={e => e.stopPropagation()}
            aria-label={label}
            className="w-4 h-4 rounded-sm border-border-strong accent-brand-500 cursor-pointer shrink-0"
        />
    );
}

const initialsOf = (s: Student) => `${(s.first_name?.[0] || '').toUpperCase()}${(s.last_name?.[0] || '').toUpperCase()}`;

interface StudentRowHandlers {
    onOpen: (student: Student) => void;
    onToggleSelect: (student: Student, shiftKey?: boolean) => void;
    onEnroll: (studentId: string) => void;
    onEdit: (student: Student) => void;
    onDelete: (student: Student) => void;
    onCopyCell: (value: string, label: string) => void;
}

const StudentMobileCard = memo(function StudentMobileCard({
    student,
    isSelected,
    enrollments,
    enrollmentsLoading,
    handlers,
    measureRef,
    dataIndex,
}: {
    student: Student;
    isSelected: boolean;
    enrollments: EnrollmentRow[] | undefined;
    enrollmentsLoading: boolean;
    handlers: StudentRowHandlers;
    measureRef?: (node: Element | null) => void;
    dataIndex?: number;
}) {
    const telUrl = student.phone ? formatPhoneForCall(student.phone) : null;
    const waUrl = student.phone ? formatPhoneForWhatsApp(student.phone) : null;
    const displayPhone = student.phone ? formatPhoneDisplay(student.phone) : '';
    const irisUrl = safeIrisUrl(student.iris_url);
    const name = fullName(student);

    return (
        <li ref={measureRef} data-index={dataIndex}>
            <div
                role="button"
                tabIndex={0}
                onClick={() => handlers.onOpen(student)}
                onKeyDown={e => {
                    if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
                        e.preventDefault();
                        handlers.onOpen(student);
                    }
                }}
                className={`px-4 py-3.5 cursor-pointer transition-colors flex gap-3 outline-hidden focus-visible:bg-surface-elevated/60 ${isSelected ? 'bg-brand-500/5' : 'hover:bg-surface-elevated/50 active:bg-surface-elevated'}`}
            >
                <div className="pt-3">
                    <SelectBox checked={isSelected} onToggle={shift => handlers.onToggleSelect(student, shift)} label={`Select ${name}`} />
                </div>
                <div className="flex-1 min-w-0 flex flex-col gap-2.5">
                    <div className="flex items-start justify-between gap-2.5">
                        <div className="flex items-center gap-3 min-w-0">
                            <div className={`w-10 h-10 bg-linear-to-br ${getAvatarGradient(student.id)} rounded-full flex items-center justify-center text-white font-bold text-xs shrink-0`}>
                                {initialsOf(student)}
                            </div>
                            <div className="min-w-0">
                                <div className="flex items-center gap-1.5 min-w-0">
                                    <p className="font-semibold text-primary text-sm leading-tight truncate">
                                        {student.first_name} {student.last_name}
                                    </p>
                                    <AreaBadge area={student.area} className="shrink-0" />
                            <EligibilityBadge eligibility={student.eligibility} reason={studentEligibilityReason(student)} className="shrink-0" />
                                    <EligibilityBadge eligibility={student.eligibility} reason={studentEligibilityReason(student)} className="shrink-0" />
                                </div>
                                <p className="text-xs text-muted truncate mt-0.5">{student.email}</p>
                                {student.created_at && (
                                    <span className="text-xs text-muted block mt-0.5">
                                        Joined {formatDisplayDate(student.created_at)}
                                    </span>
                                )}
                            </div>
                        </div>
                        {/* eslint-disable-next-line jsx-a11y-x/click-events-have-key-events, jsx-a11y-x/no-static-element-interactions -- prevents nested action clicks from opening the student card */}
                        <div className="flex items-center gap-0.5 shrink-0" onClick={e => e.stopPropagation()}>
                            <button
                                type="button"
                                onClick={() => handlers.onEnroll(student.id)}
                                className="h-8 px-2 text-brand-600 dark:text-brand-400 bg-brand-500/10 hover:bg-brand-500/15 rounded-lg transition-colors text-xs font-semibold flex items-center gap-1"
                                title="Enroll student in course"
                                aria-label={`Enroll ${name} in a course`}
                            >
                                <Plus size={14} />
                                <span className="hidden xs:inline">Enroll</span>
                            </button>
                            <IconButton size="sm" tone="brand" label="Edit student" onClick={() => handlers.onEdit(student)}>
                                <Edit2 size={14} />
                            </IconButton>
                            <IconButton size="sm" tone="danger" label="Delete student" onClick={() => handlers.onDelete(student)}>
                                <Trash2 size={14} />
                            </IconButton>
                        </div>
                    </div>

                    <div className="pl-[52px]">
                        <StudentCourses enrollments={enrollments} loading={enrollmentsLoading} />
                    </div>

                    {(student.phone || student.dob || student.eircode || student.iris_id) && (
                        // eslint-disable-next-line jsx-a11y-x/click-events-have-key-events, jsx-a11y-x/no-static-element-interactions -- prevents nested contact link clicks from opening the student card
                        <div className="flex flex-wrap items-center gap-1.5 pl-[52px] text-xs" onClick={e => e.stopPropagation()}>
                            {student.phone && (
                                <>
                                    <a
                                        href={telUrl || undefined}
                                        className="inline-flex items-center gap-1 h-6 px-2 text-primary font-medium bg-surface-elevated hover:bg-border-subtle rounded-md border border-border-subtle transition-colors"
                                    >
                                        <Phone size={11} className="text-muted" />
                                        <span className="tabular-nums">{displayPhone}</span>
                                    </a>
                                    {waUrl && (
                                        <CustomTooltip content="Chat on WhatsApp">
                                            <a
                                                href={waUrl}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="hit-area inline-flex items-center justify-center w-6 h-6 text-status-confirmed bg-success/10 hover:bg-success/20 border border-success/25 rounded-md transition-colors"
                                                title="Chat on WhatsApp"
                                            >
                                                <MessageSquare size={12} />
                                            </a>
                                        </CustomTooltip>
                                    )}
                                </>
                            )}
                            {student.iris_id && (
                                irisUrl ? (
                                    <a
                                        href={irisUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        title={`Open ${student.iris_id} in IRIS`}
                                        className="inline-flex items-center gap-1 h-5 px-2 text-xs font-semibold rounded-md border bg-success/10 text-status-confirmed border-success/25 hover:bg-success/20 transition-colors"
                                    >
                                        <Check size={10} aria-hidden />
                                        <span>In IRIS</span>
                                        <span className="font-mono">{student.iris_id}</span>
                                        <ExternalLink size={10} aria-hidden className="opacity-75" />
                                    </a>
                                ) : (
                                    <Badge tone="success" icon={<Check size={10} aria-hidden />}>
                                        In IRIS · <span className="font-mono">{student.iris_id}</span>
                                    </Badge>
                                )
                            )}
                            {student.eircode && <Badge className="font-mono">{student.eircode}</Badge>}
                            {student.dob && <Badge>DOB: {formatDisplayDate(student.dob)}</Badge>}
                        </div>
                    )}
                </div>
            </div>
        </li>
    );
});

const StudentDesktopRow = memo(function StudentDesktopRow({
    student,
    isSelected,
    enrollments,
    enrollmentsLoading,
    handlers,
    measureRef,
    dataIndex,
    virtualized,
}: {
    student: Student;
    isSelected: boolean;
    enrollments: EnrollmentRow[] | undefined;
    enrollmentsLoading: boolean;
    handlers: StudentRowHandlers;
    measureRef?: (node: Element | null) => void;
    dataIndex?: number;
    virtualized: boolean;
}) {
    const telUrl = student.phone ? formatPhoneForCall(student.phone) : null;
    const waUrl = student.phone ? formatPhoneForWhatsApp(student.phone) : null;
    const displayPhone = student.phone ? formatPhoneDisplay(student.phone) : '';
    const irisUrl = safeIrisUrl(student.iris_url);
    const name = fullName(student);

    return (
        <tr
            ref={measureRef}
            data-index={dataIndex}
            className={`${virtualized ? '' : 'cv-auto-row'} focus-visible:bg-surface-elevated/60 cursor-pointer transition-colors group outline-hidden ${isSelected ? 'bg-brand-500/5' : 'hover:bg-surface-elevated/50'}`}
            onClick={() => handlers.onOpen(student)}
            tabIndex={0}
            onKeyDown={e => {
                if (e.key === 'Enter' && e.target === e.currentTarget) {
                    handlers.onOpen(student);
                }
            }}
        >
            <td className={`${tdCls} w-10 pr-0`} onClick={e => e.stopPropagation()}>
                <SelectBox checked={isSelected} onToggle={shift => handlers.onToggleSelect(student, shift)} label={`Select ${name}`} />
            </td>
            <td className={tdCls}>
                <div className="flex items-center gap-3 min-w-0">
                    <div className={`table-avatar w-9 h-9 bg-linear-to-br ${getAvatarGradient(student.id)} rounded-full flex items-center justify-center text-white font-bold text-xs shrink-0`}>
                        {initialsOf(student)}
                    </div>
                    <div className="min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                            <p className="font-semibold text-primary truncate group-hover:text-brand-600 dark:group-hover:text-brand-400 transition-colors">
                                {student.first_name} {student.last_name}
                            </p>
                            <AreaBadge area={student.area} className="shrink-0" />
                            <EligibilityBadge eligibility={student.eligibility} reason={studentEligibilityReason(student)} className="shrink-0" />
                        </div>
                        {student.email && (
                            <div className="flex items-center gap-1 max-w-[320px] group/email">
                                <p className="text-xs text-muted truncate">{student.email}</p>
                                <button
                                    type="button"
                                    onClick={e => { e.stopPropagation(); handlers.onCopyCell(student.email, 'Email'); }}
                                    aria-label={`Copy email for ${name}`}
                                    title="Copy email"
                                    className="opacity-0 group-hover/email:opacity-100 group-hover:opacity-70 hover:opacity-100! focus-visible:opacity-100 p-0.5 text-muted hover:text-brand-500 rounded-sm transition-opacity shrink-0"
                                >
                                    <Copy size={11} />
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            </td>
            <td className={tdCls}>
                {student.phone ? (
                    // eslint-disable-next-line jsx-a11y-x/click-events-have-key-events, jsx-a11y-x/no-static-element-interactions -- prevents nested contact link clicks from opening the student row
                    <div className="flex items-center gap-1" onClick={e => e.stopPropagation()}>
                        <a href={telUrl || undefined} className="text-[13px] text-primary tabular-nums whitespace-nowrap hover:text-brand-600 dark:hover:text-brand-400">
                            {displayPhone}
                        </a>
                        <button
                            type="button"
                            onClick={() => handlers.onCopyCell(displayPhone, 'Phone')}
                            aria-label={`Copy phone for ${name}`}
                            title="Copy phone"
                            className="opacity-0 group-hover:opacity-70 hover:opacity-100! focus-visible:opacity-100 p-1 text-muted hover:text-brand-500 rounded-md transition-opacity"
                        >
                            <Copy size={11} />
                        </button>
                        {waUrl && (
                            <CustomTooltip content="Chat on WhatsApp">
                                <a
                                    href={waUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="hit-area inline-flex items-center justify-center w-6 h-6 text-muted hover:text-status-confirmed hover:bg-success/10 rounded-md transition-colors"
                                    title="Chat on WhatsApp"
                                >
                                    <MessageSquare size={12} />
                                </a>
                            </CustomTooltip>
                        )}
                    </div>
                ) : (
                    <span className="text-muted">—</span>
                )}
            </td>
            <td className={`${tdCls} max-w-72`}>
                <StudentCourses enrollments={enrollments} loading={enrollmentsLoading} />
            </td>
            <td className={tdCls}>
                {student.iris_id ? (
                    // eslint-disable-next-line jsx-a11y-x/click-events-have-key-events, jsx-a11y-x/no-static-element-interactions -- prevents nested IRIS link/copy clicks from opening the student row
                    <div className="flex flex-col items-start gap-1" onClick={e => e.stopPropagation()}>
                        <Badge tone="success" shape="pill" icon={<Check size={10} aria-hidden />}>In IRIS</Badge>
                        <div className="flex items-center gap-1 group/iris">
                            {irisUrl ? (
                                <a
                                    href={irisUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title={`Open ${student.iris_id} in IRIS`}
                                    className="inline-flex items-center gap-1 font-mono text-xs text-brand-600 dark:text-brand-400 hover:underline whitespace-nowrap"
                                >
                                    <span>{student.iris_id}</span>
                                    <ExternalLink size={11} aria-hidden className="shrink-0 opacity-75" />
                                </a>
                            ) : (
                                <span className="font-mono text-xs text-primary whitespace-nowrap">{student.iris_id}</span>
                            )}
                            <button
                                type="button"
                                onClick={() => handlers.onCopyCell(student.iris_id!, 'IRIS ID')}
                                aria-label={`Copy IRIS ID for ${name}`}
                                title="Copy IRIS ID"
                                className="opacity-0 group-hover/iris:opacity-100 group-hover:opacity-70 hover:opacity-100! focus-visible:opacity-100 p-0.5 text-muted hover:text-brand-500 rounded-sm transition-opacity shrink-0"
                            >
                                <Copy size={11} />
                            </button>
                        </div>
                    </div>
                ) : (
                    <span className="text-muted">—</span>
                )}
            </td>
            <td className={`${tdCls} hidden lg:table-cell`}>
                {student.eircode ? (
                    <button
                        type="button"
                        onClick={e => { e.stopPropagation(); handlers.onCopyCell(student.eircode!, 'Eircode'); }}
                        title="Copy eircode"
                        className="inline-flex items-center gap-1 group/ec hover:opacity-80 transition-opacity"
                    >
                        <Badge className="font-mono">{student.eircode}</Badge>
                        <Copy size={11} className="text-muted opacity-0 group-hover/ec:opacity-100 transition-opacity" />
                    </button>
                ) : (
                    <span className="text-muted">—</span>
                )}
            </td>
            <td className={`${tdCls} hidden xl:table-cell text-xs text-muted tabular-nums whitespace-nowrap`}>
                {student.created_at ? formatDisplayDate(student.created_at) : '—'}
            </td>
            <td className={tdCls}>
                {/* eslint-disable-next-line jsx-a11y-x/click-events-have-key-events, jsx-a11y-x/no-static-element-interactions -- prevents nested row action clicks from opening the student row */}
                <div className="flex items-center justify-end gap-0.5 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100 transition-opacity" onClick={e => e.stopPropagation()}>
                    <IconButton size="sm" tone="brand" label="Enroll in a course" onClick={() => handlers.onEnroll(student.id)}>
                        <Plus size={15} />
                    </IconButton>
                    <IconButton size="sm" tone="brand" label="Edit" onClick={() => handlers.onEdit(student)}>
                        <Edit2 size={14} />
                    </IconButton>
                    <IconButton size="sm" tone="danger" label="Delete" onClick={() => handlers.onDelete(student)}>
                        <Trash2 size={14} />
                    </IconButton>
                    <ChevronRight size={15} className="text-muted/60 ml-0.5" />
                </div>
            </td>
        </tr>
    );
});

const StudentListContent = memo(function StudentListContent({
    isSmallScreen,
    students,
    selected,
    enrollmentsByStudent,
    enrollmentsLoading,
    handlers,
    allShownSelected,
    someShownSelected,
    toggleAllShown,
    selectAllLabel,
    shownCount,
    sort,
    onSort,
}: {
    isSmallScreen: boolean;
    students: Student[];
    selected: Map<string, Student>;
    enrollmentsByStudent: Map<string, EnrollmentRow[]>;
    enrollmentsLoading: boolean;
    handlers: StudentRowHandlers;
    allShownSelected: boolean;
    someShownSelected: boolean;
    toggleAllShown: () => void;
    selectAllLabel: string;
    shownCount: number;
    sort: ListSort;
    onSort: (s: ListSort) => void;
}) {
    const estimateSize = useCallback(() => (isSmallScreen ? 136 : 64), [isSmallScreen]);
    const getItemKey = useCallback((i: number) => students[i]?.id ?? i, [students]);
    const { listRef, virtualized, virtualItems, paddingTop, paddingBottom, measureElement } = usePageVirtualizer({
        count: students.length,
        estimateSize,
        getItemKey,
    });

    if (isSmallScreen) {
        return (
            <div>
                <div className="flex items-center gap-3 px-4 py-2.5 border-b border-border-subtle bg-surface-elevated/40">
                    <SelectBox checked={allShownSelected} indeterminate={someShownSelected} onToggle={toggleAllShown} label={selectAllLabel} />
                    <span className="text-xs font-medium text-muted">
                        {allShownSelected ? 'All shown selected' : `Select all ${shownCount} shown`}
                    </span>
                </div>
                <ul ref={listRef} className="divide-y divide-border-subtle">
                    {virtualized && paddingTop > 0 && <li aria-hidden="true" style={{ height: paddingTop, border: 0 }} />}
                    {virtualized
                        ? virtualItems.map(vItem => {
                            const student = students[vItem.index];
                            if (!student) return null;
                            return (
                                <StudentMobileCard
                                    key={student.id}
                                    student={student}
                                    isSelected={selected.has(student.id)}
                                    enrollments={enrollmentsByStudent.get(student.id)}
                                    enrollmentsLoading={enrollmentsLoading}
                                    handlers={handlers}
                                    measureRef={measureElement}
                                    dataIndex={vItem.index}
                                />
                            );
                        })
                        : students.map(student => (
                            <StudentMobileCard
                                key={student.id}
                                student={student}
                                isSelected={selected.has(student.id)}
                                enrollments={enrollmentsByStudent.get(student.id)}
                                enrollmentsLoading={enrollmentsLoading}
                                handlers={handlers}
                            />
                        ))}
                    {virtualized && paddingBottom > 0 && <li aria-hidden="true" style={{ height: paddingBottom, border: 0 }} />}
                </ul>
            </div>
        );
    }

    return (
        <div ref={listRef} className="overflow-x-auto">
            <table className={tableCls}>
                <thead className={theadCls}>
                    <tr>
                        <th className={`${thCls} w-10 pr-0`}>
                            <SelectBox checked={allShownSelected} indeterminate={someShownSelected} onToggle={toggleAllShown} label={selectAllLabel} />
                        </th>
                        <SortHeader label="Student" column="name" sort={sort} onSort={onSort} />
                        <SortHeader label="Phone" column="phone" sort={sort} onSort={onSort} />
                        <SortHeader label="Courses" column="courses" sort={sort} onSort={onSort} />
                        <SortHeader label="IRIS" column="iris_id" sort={sort} onSort={onSort} />
                        <SortHeader label="Eircode" column="eircode" sort={sort} onSort={onSort} className="hidden lg:table-cell" />
                        <SortHeader label="Added" column="created_at" sort={sort} onSort={onSort} className="hidden xl:table-cell" />
                        <th className={`${thCls} w-36`}><span className="sr-only">Actions</span></th>
                    </tr>
                </thead>
                <tbody className={tbodyCls}>
                    {virtualized && paddingTop > 0 && (
                        <tr aria-hidden="true"><td colSpan={8} style={{ height: paddingTop, padding: 0, border: 0 }} /></tr>
                    )}
                    {virtualized
                        ? virtualItems.map(vItem => {
                            const student = students[vItem.index];
                            if (!student) return null;
                            return (
                                <StudentDesktopRow
                                    key={student.id}
                                    student={student}
                                    isSelected={selected.has(student.id)}
                                    enrollments={enrollmentsByStudent.get(student.id)}
                                    enrollmentsLoading={enrollmentsLoading}
                                    handlers={handlers}
                                    measureRef={measureElement}
                                    dataIndex={vItem.index}
                                    virtualized
                                />
                            );
                        })
                        : students.map(student => (
                            <StudentDesktopRow
                                key={student.id}
                                student={student}
                                isSelected={selected.has(student.id)}
                                enrollments={enrollmentsByStudent.get(student.id)}
                                enrollmentsLoading={enrollmentsLoading}
                                handlers={handlers}
                                virtualized={false}
                            />
                        ))}
                    {virtualized && paddingBottom > 0 && (
                        <tr aria-hidden="true"><td colSpan={8} style={{ height: paddingBottom, padding: 0, border: 0 }} /></tr>
                    )}
                </tbody>
            </table>
        </div>
    );
});

export default function StudentList({ onNavigate, onOpenStudentDetail, navState, navKey }: StudentListProps) {
    const isSmallScreen = useIsSmallScreen();
    const queryClient = useQueryClient();
    const [search, setSearch] = useState('');
    const handledNavKeyRef = useRef<string | undefined>(undefined);
    useEffect(() => {
        if (!navState || !navKey || handledNavKeyRef.current === navKey) return;
        handledNavKeyRef.current = navKey;
        if (typeof navState.studentSearch === 'string') {
            setSearch(navState.studentSearch);
        }
    }, [navState, navKey]);
    const debouncedSearch = useDebounce(search, 300);
    const [sort, setSort] = usePersistentState<ListSort>('students.sort', DEFAULT_LIST_SORT, { validate: isListSort });
    const [filters, setFilters] = usePersistentState<StudentFilters>('students.filters', NO_FILTERS, { validate: isStudentFilters });
    const filtering = hasFilters(filters);
    // Filters and the Courses sort work on the whole list; otherwise it loads page by page
    const allMode = needsAllStudents(filters, sort);
    // The usual order keeps the plain key, which the sidebar prefetches
    const studentsKey = useMemo(() => sort.key === DEFAULT_LIST_SORT.key && sort.dir === DEFAULT_LIST_SORT.dir
        ? ['students', debouncedSearch]
        : ['students', debouncedSearch, sort.key, sort.dir], [debouncedSearch, sort]);
    // Each student's courses, from the enrollment list the board and dashboard share
    const { data: allEnrollments, isLoading: enrollmentsLoading, complete: enrollmentsComplete } = useEnrollmentList();
    const studentFlagsHook = useStudentFlags(showToast);
    const flaggedStudentIds = useMemo(() => {
        const set = new Set<string>();
        studentFlagsHook.flagsByStudentId.forEach((flags, id) => {
            if (flags.length > 0) set.add(id);
        });
        return set;
    }, [studentFlagsHook.flagsByStudentId]);
    // Group and pre-sort each student's courses once so row renders never clone/sort
    const enrollmentsByStudent = useMemo(() => {
        const map = new Map<string, EnrollmentRow[]>();
        for (const e of allEnrollments ?? []) {
            const list = map.get(e.student_id);
            if (list) list.push(e);
            else map.set(e.student_id, [e]);
        }
        map.forEach(list => {
            if (list.length > 1) {
                list.sort((a, b) => (STATUS_RANK[a.status] ?? 99) - (STATUS_RANK[b.status] ?? 99));
            }
        });
        return map;
    }, [allEnrollments]);
    const enrollmentsOf = useCallback((id: string) => enrollmentsByStudent.get(id), [enrollmentsByStudent]);
    const { data: courses = [] } = useQuery({ queryKey: ['courses'], queryFn: fetchCourses });

    const {
        data,
        isLoading: pagesLoading,
        fetchNextPage: fetchDefaultNextPage,
        hasNextPage: hasDefaultNextPage,
        isFetchingNextPage: isFetchingDefaultNextPage,
        isFetching: pagesFetching,
        isError: pagesError,
        refetch: refetchPages,
    } = useInfiniteQuery({
        queryKey: studentsKey,
        queryFn: fetchStudentsListPage,
        getNextPageParam: (lastPage) => lastPage.nextPage,
        initialPageParam: 0,
        enabled: !allMode,
        // Keep the current list on screen while a new search runs instead of flashing skeletons
        placeholderData: keepPreviousData,
    });

    // Server-side filtered & sorted pagination (migrations 101, 106, 110 & 112); returns null if RPC not yet applied
    const rpcFilteredQuery = useInfiniteQuery({
        queryKey: ['students', 'rpc_filtered', debouncedSearch, filters.courseId, filters.status, filters.noCourses, filters.missingField ?? null, !!filters.hasFlags, filters.irisStatus ?? null, filters.area ?? null, sort.key, sort.dir],
        queryFn: ({ pageParam = 0 }) => fetchAdminStudentsRpcPage({ pageParam, search: debouncedSearch, filters, sort }),
        getNextPageParam: (lastPage) => lastPage?.nextPage,
        initialPageParam: 0,
        enabled: allMode,
        placeholderData: keepPreviousData,
    });

    const rpcUnavailable = allMode && rpcFilteredQuery.data?.pages[0] === null;
    const useClientFallback = allMode && rpcUnavailable;

    const allQuery = useQuery({
        queryKey: ['students', 'all_for_filters', debouncedSearch],
        queryFn: () => fetchAllStudents(debouncedSearch),
        enabled: useClientFallback,
        placeholderData: keepPreviousData,
    });

    const filteredStudents = useMemo(() => {
        if (!useClientFallback || !allQuery.data) return [];
        const matching = allQuery.data.filter(s => matchesFilters(enrollmentsByStudent.get(s.id), filters, s, flaggedStudentIds));
        return sortStudents(matching, sort, id => enrollmentsByStudent.get(id)?.length ?? 0);
    }, [useClientFallback, allQuery.data, enrollmentsByStudent, filters, sort, flaggedStudentIds]);

    const rpcStudents = useMemo(
        () => (rpcFilteredQuery.data ? rpcFilteredQuery.data.pages.flatMap(page => page?.data ?? []) : []),
        [rpcFilteredQuery.data],
    );
    const pagedStudents = useMemo(() => data ? data.pages.flatMap(page => page.data) : [], [data]);
    const serverPaged = !allMode || !useClientFallback;
    const activePages = allMode ? rpcStudents : pagedStudents;
    const fetchNextPage = allMode ? rpcFilteredQuery.fetchNextPage : fetchDefaultNextPage;
    const hasNextPage = allMode ? rpcFilteredQuery.hasNextPage : hasDefaultNextPage;
    const isFetchingNextPage = allMode ? rpcFilteredQuery.isFetchingNextPage : isFetchingDefaultNextPage;

    // Every student the list holds (virtualized when > 30 rows)
    const shownStudents = useClientFallback ? filteredStudents : activePages;
    const displayedStudents = shownStudents;

    const loading = useClientFallback
        ? (allQuery.isLoading || (filtering && !enrollmentsComplete))
        : allMode
            ? rpcFilteredQuery.isLoading
            : pagesLoading;
    const isError = useClientFallback ? allQuery.isError : allMode ? rpcFilteredQuery.isError : pagesError;
    const refetch = useClientFallback ? allQuery.refetch : allMode ? rpcFilteredQuery.refetch : refetchPages;
    const isFetching = useClientFallback ? allQuery.isFetching : allMode ? rpcFilteredQuery.isFetching : pagesFetching;
    const totalCount = useClientFallback
        ? filteredStudents.length
        : allMode
            ? (rpcFilteredQuery.data?.pages[0]?.count ?? 0)
            : (data?.pages[0]?.count || 0);
    const searchPending = search.trim() !== debouncedSearch.trim() || (isFetching && !isFetchingNextPage && !!debouncedSearch);

    const [studentModalOpen, setStudentModalOpen] = useState(false);
    const [editingStudent, setEditingStudent] = useState<StudentFormData | null>(null);
    const [detailStudent, setDetailStudent] = useState<Student | null>(null);
    // Dialogs stay mounted while they animate out; each opening starts fresh
    const shownDetail = useLastPresent(detailStudent);
    const studentModalMount = useDialogMount(studentModalOpen);
    const [enrollModalOpen, setEnrollModalOpen] = useState(false);
    const enrollModalMount = useDialogMount(enrollModalOpen);
    const [enrollStudentId, setEnrollStudentId] = useState<string | undefined>();
    const [deleteTarget, setDeleteTarget] = useState<Student | null>(null);
    const [mergePair, setMergePair] = useState<{ student: Student; target: Student } | null>(null);
    const shownMerge = useLastPresent(mergePair);

    // Ticked students, kept with their records so a new search or filter doesn't lose them
    const [selected, setSelected] = useState<Map<string, Student>>(() => new Map());
    const lastSelectedAnchorRef = useRef<string | null>(null);
    const [bulkEnrollOpen, setBulkEnrollOpen] = useState(false);
    const bulkEnrollMount = useDialogMount(bulkEnrollOpen);
    const [exporting, setExporting] = useState(false);
    const [selectingAll, setSelectingAll] = useState(false);
    const selectedStudents = useMemo(() => [...selected.values()], [selected]);

    // Esc clears selection when no dialog is open
    useEffect(() => {
        if (selected.size === 0) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || e.defaultPrevented || isAnyModalOpen()) return;
            const tag = (e.target as HTMLElement | null)?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
            setSelected(new Map());
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [selected.size]);

    const toggleSelected = useCallback((student: Student, shiftKey = false) => {
        const anchor = lastSelectedAnchorRef.current;
        lastSelectedAnchorRef.current = student.id;
        if (shiftKey && anchor && anchor !== student.id) {
            const from = displayedStudents.findIndex(s => s.id === anchor);
            const to = displayedStudents.findIndex(s => s.id === student.id);
            if (from !== -1 && to !== -1) {
                const slice = displayedStudents.slice(Math.min(from, to), Math.max(from, to) + 1);
                setSelected(prev => {
                    const next = new Map(prev);
                    slice.forEach(s => next.set(s.id, s));
                    return next;
                });
                return;
            }
        }
        setSelected(prev => {
            const next = new Map(prev);
            if (next.has(student.id)) next.delete(student.id);
            else next.set(student.id, student);
            return next;
        });
    }, [displayedStudents]);

    const allShownSelected = shownStudents.length > 0 && shownStudents.every(s => selected.has(s.id));
    const someShownSelected = shownStudents.some(s => selected.has(s.id));
    const toggleAllShown = useCallback(() => {
        setSelected(prev => {
            const next = new Map(prev);
            if (allShownSelected) shownStudents.forEach(s => next.delete(s.id));
            else shownStudents.forEach(s => next.set(s.id, s));
            return next;
        });
    }, [allShownSelected, shownStudents]);
    const selectAllLabel = allShownSelected ? 'Unselect all shown students' : `Select all ${shownStudents.length} shown students`;

    const handleCopyCell = useCallback((value: string, label: string) => {
        if (!value) return;
        navigator.clipboard?.writeText(value)
            .then(() => notify({ message: `${label} copied`, type: 'success' }))
            .catch(() => notify({ message: `Could not copy ${label.toLowerCase()}`, type: 'error' }));
    }, []);

    const handleCopySelectedEmails = useCallback(async () => {
        if (selectedStudents.length === 0) return;
        try {
            const optedOut = await fetchOptedOutEmails(selectedStudents.map(s => s.email));
            const { allowed, skipped } = partitionByOptOut(selectedStudents, s => s.email, optedOut);
            const emails = [...new Set(allowed.map(s => s.email?.trim()).filter((e): e is string => !!e))];
            if (emails.length === 0) {
                notify({ message: skipped.length > 0 ? 'All selected students have unsubscribed or have no email' : 'No email addresses to copy', type: 'error' });
                return;
            }
            await navigator.clipboard.writeText(emails.join('; '));
            notify({ message: `Copied ${emails.length} email${emails.length === 1 ? '' : 's'}${skippedNote(skipped.length)}`, type: 'success' });
        } catch {
            notify({ message: 'Failed to copy emails', type: 'error' });
        }
    }, [selectedStudents]);

    const handleCopySelectedPhones = useCallback(async () => {
        if (selectedStudents.length === 0) return;
        const phones = [...new Set(selectedStudents.map(s => s.phone?.trim()).filter((p): p is string => !!p).map(formatPhoneDisplay))];
        if (phones.length === 0) {
            notify({ message: 'No phone numbers to copy', type: 'error' });
            return;
        }
        try {
            await navigator.clipboard.writeText(phones.join('\n'));
            notify({ message: `Copied ${phones.length} phone number${phones.length === 1 ? '' : 's'}`, type: 'success' });
        } catch {
            notify({ message: 'Failed to copy phone numbers', type: 'error' });
        }
    }, [selectedStudents]);

    const handleSelectAllMatching = useCallback(async () => {
        if (selectingAll) return;
        setSelectingAll(true);
        try {
            let matching: Student[] = [];
            if (useClientFallback) {
                matching = filteredStudents.slice(0, 500);
            } else if (allMode) {
                const res = await fetchAdminStudentsRpcPage({ pageParam: 0, search: debouncedSearch, filters, sort, pageSize: 500 });
                matching = res?.data ?? shownStudents;
            } else {
                matching = await fetchAllStudents(debouncedSearch, 500);
            }
            setSelected(new Map(matching.map(s => [s.id, s])));
            notify({ message: `Selected ${matching.length} matching student${matching.length === 1 ? '' : 's'}`, type: 'success' });
        } catch {
            notify({ message: 'Could not select all matching students', type: 'error' });
        } finally {
            setSelectingAll(false);
        }
    }, [selectingAll, useClientFallback, filteredStudents, allMode, debouncedSearch, filters, sort, shownStudents]);

    async function handleExport() {
        if (exporting || selectedStudents.length === 0) return;
        setExporting(true);
        try {
            await exportStudentsToExcel(selectedStudents, enrollmentsOf);
            notify({ message: `Exported ${selectedStudents.length} student${selectedStudents.length === 1 ? '' : 's'} to Excel`, type: 'success' });
        } catch (err) {
            console.error('Student export failed:', err);
            notify({ message: 'Could not make the Excel file. Please try again.', type: 'error' });
        } finally {
            setExporting(false);
        }
    }

    const sentinelRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const sentinel = sentinelRef.current;
        if (!sentinel || !serverPaged) return;
        const observer = new IntersectionObserver((entries) => {
            if (entries[0].isIntersecting && hasNextPage && !isFetchingNextPage) {
                fetchNextPage();
            }
        }, { rootMargin: '200px' });
        observer.observe(sentinel);
        return () => observer.disconnect();
    }, [hasNextPage, isFetchingNextPage, fetchNextPage, serverPaged]);

    // Optimistic cache updates: this page's row and the open card's starting copy
    const patchStudentRow = useCallback((updatedStudent: Student) => {
        queryClient.setQueryData(studentsKey, mapStudentPages(students =>
            students.map(s => s.id === updatedStudent.id ? updatedStudent : s)
        ));
        setDetailStudent(prev => (prev?.id === updatedStudent.id ? updatedStudent : prev));
        setSelected(prev => prev.has(updatedStudent.id) ? new Map(prev).set(updatedStudent.id, updatedStudent) : prev);
    }, [queryClient, studentsKey]);

    const updateStudentInCache = useCallback((updatedStudent: Student) => {
        patchStudentRow(updatedStudent);
        // The open card, the board's cards and every other list of students show the new values
        applyStudentChange(queryClient, updatedStudent);
    }, [queryClient, patchStudentRow]);

    const addStudentToCache = useCallback(() => {
        queryClient.invalidateQueries({ queryKey: ['students'] });
    }, [queryClient]);

    const removeStudentFromCache = useCallback((id: string) => {
        queryClient.setQueryData(studentsKey, mapStudentPages(students =>
            students.filter(s => s.id !== id)
        ));
        queryClient.invalidateQueries({ queryKey: ['students'] });
    }, [queryClient, studentsKey]);

    async function handleSaveStudent(formData: StudentPayload) {
        const name = `${formData.first_name} ${formData.last_name}`.trim();
        if (formData.id) {
            const { id, ...rest } = formData;
            const updated = await updateStudent(id, rest);
            const merged = (updated || { ...detailStudent, ...formData }) as Student;
            updateStudentInCache(merged);
            notify({ message: `Saved changes to ${name}`, type: 'success' });
        } else {
            const created = await createStudent(formData);
            addStudentToCache();
            notify({ message: `Added ${name}`, type: 'success' });
            return created;
        }
    }

    async function handleDeleteStudent() {
        if (!deleteTarget) return;
        const target = deleteTarget;
        setDeleteTarget(null);
        try {
            await deleteStudent(target.id);
        } catch (err) {
            console.error('Failed to delete student:', err);
            notify({ message: `Could not delete ${fullName(target)}. Please try again.`, type: 'error' });
            return;
        }
        removeStudentFromCache(target.id);
        // Enrollments are cascade-deleted together with the student
        removeCachedEnrollments(queryClient, e => e.student_id === target.id);
        queryClient.invalidateQueries({ queryKey: ['dashboard_stats'] });
        if (detailStudent?.id === target.id) setDetailStudent(null);
        setSelected(prev => {
            if (!prev.has(target.id)) return prev;
            const next = new Map(prev);
            next.delete(target.id);
            return next;
        });
        notify({ message: `Deleted ${fullName(target)}`, type: 'success' });
    }

    /** From the form's duplicate warning: show the student who is already there */
    async function openExistingStudent(id: string) {
        setStudentModalOpen(false);
        try {
            const existing = await fetchStudent(id);
            if (onOpenStudentDetail) {
                onOpenStudentDetail(existing, {
                    onEdit: openEdit,
                    onDelete: target => setDeleteTarget(target),
                });
            } else {
                setDetailStudent(existing);
            }
        } catch (err) {
            notify({ message: errorMessage(err, 'Could not open that student'), type: 'error' });
        }
    }

    /** From the edit form's duplicate warning: merge the two records */
    async function mergeWithExisting(existingId: string) {
        const editingId = editingStudent?.id;
        if (!editingId) return;
        setStudentModalOpen(false);
        try {
            const [student, target] = await Promise.all([fetchStudent(editingId), fetchStudent(existingId)]);
            setMergePair({ student, target });
        } catch (err) {
            notify({ message: errorMessage(err, 'Could not open the merge'), type: 'error' });
        }
    }

    const openEdit = useCallback((student: Student) => {
        setEditingStudent({
            id: student.id,
            first_name: student.first_name || '',
            last_name: student.last_name || '',
            email: student.email || '',
            phone: student.phone || '',
            address: student.address || '',
            eircode: student.eircode || '',
            dob: student.dob || '',
            iris_id: student.iris_id || '',
            iris_url: student.iris_url || '',
        });
        setStudentModalOpen(true);
    }, []);

    function openEnrollFromDetail() {
        if (detailStudent) {
            setEnrollStudentId(detailStudent.id);
            setEnrollModalOpen(true);
        }
    }

    const openStudent = useCallback((student: Student) => {
        if (onOpenStudentDetail) {
            onOpenStudentDetail(student, { onEdit: openEdit, onDelete: setDeleteTarget, studentList: displayedStudents });
        } else {
            setDetailStudent(student);
        }
    }, [onOpenStudentDetail, openEdit, displayedStudents]);

    const handleEnrollStudent = useCallback((studentId: string) => {
        setEnrollStudentId(studentId);
        setEnrollModalOpen(true);
    }, []);

    const rowHandlers = useMemo<StudentRowHandlers>(() => ({
        onOpen: openStudent,
        onToggleSelect: toggleSelected,
        onEnroll: handleEnrollStudent,
        onEdit: openEdit,
        onDelete: setDeleteTarget,
        onCopyCell: handleCopyCell,
    }), [openStudent, toggleSelected, handleEnrollStudent, openEdit, handleCopyCell]);

    const standaloneDetailIndex = !onOpenStudentDetail && detailStudent
        ? displayedStudents.findIndex(s => s.id === detailStudent.id)
        : -1;
    const standalonePrevStudent = standaloneDetailIndex > 0 ? displayedStudents[standaloneDetailIndex - 1] : undefined;
    const standaloneNextStudent = standaloneDetailIndex >= 0 && standaloneDetailIndex < displayedStudents.length - 1
        ? displayedStudents[standaloneDetailIndex + 1]
        : undefined;

    const openCreate = () => { setEditingStudent(null); setStudentModalOpen(true); };

    return (
        <div className={`space-y-4 ${selected.size > 0 ? 'pb-20' : ''}`}>
            {/* Toolbar */}
            <Toolbar className="sm:flex-wrap">
                <div className="flex items-center gap-2.5 min-w-0">
                    <span className="hidden md:flex items-center justify-center w-8 h-8 rounded-xl bg-brand-500/10 text-brand-600 dark:text-brand-400 shrink-0">
                        <Users size={16} />
                    </span>
                    <span className="text-sm font-semibold text-primary">{filtering ? 'Matching students' : 'All students'}</span>
                    <Badge tone="brand" shape="pill" className="tabular-nums">{loading ? '…' : totalCount}</Badge>
                </div>
                <div className="flex items-center gap-2 w-full sm:w-auto sm:ml-auto">
                    <SearchInput
                        wrapperClassName="flex-1 sm:w-80"
                        placeholder="Name, email, phone, eircode, IRIS ID…"
                        value={search}
                        onChange={setSearch}
                        loading={searchPending}
                        aria-label="Search students"
                    />
                    <Button variant="primary" size="lg" onClick={openCreate} aria-label="Add Student">
                        <Plus size={16} /> <span className="hidden xs:inline sm:inline">Add Student</span>
                    </Button>
                </div>
                <div className="w-full sm:basis-full pt-3 border-t border-border-subtle">
                    <StudentFilterBar filters={filters} onChange={setFilters} courses={courses} sort={sort} onSort={setSort} />
                </div>
            </Toolbar>

            {/* Table or Mobile Cards (single branch via useIsSmallScreen + virtualized > 30 rows) */}
            <div className="bg-surface rounded-2xl shadow-card border border-border-subtle overflow-hidden">
                {loading ? (
                    isSmallScreen ? (
                        <SkeletonRows rows={5} bare />
                    ) : (
                        <div className="overflow-x-auto">
                            <table className={tableCls}>
                                <thead className={theadCls}>
                                    <tr>
                                        <th className={`${thCls} w-10 pr-0`} />
                                        <th className={thCls}>Student</th>
                                        <th className={thCls}>Phone</th>
                                        <th className={thCls}>Courses</th>
                                        <th className={thCls}>IRIS</th>
                                        <th className={`${thCls} hidden lg:table-cell`}>Eircode</th>
                                        <th className={`${thCls} hidden xl:table-cell`}>Added</th>
                                        <th className={`${thCls} w-36`}><span className="sr-only">Actions</span></th>
                                    </tr>
                                </thead>
                                <tbody className={tbodyCls}>
                                    {Array.from({ length: 8 }).map((_, i) => <SkeletonRow key={i} />)}
                                </tbody>
                            </table>
                        </div>
                    )
                ) : displayedStudents.length === 0 ? (
                    <EmptyState
                        bare
                        className="py-16!"
                        icon={<Users size={24} />}
                        title={isError ? 'Could not load students' : filtering ? 'No students match these filters' : 'No students found'}
                        description={isError
                            ? 'Check your connection and try again'
                            : search ? `Nothing matches "${search.trim()}"${filtering ? ' with these filters' : ''}`
                                : filtering ? 'Try another course or status, or reset the filters'
                                    : 'Add your first student to get started'}
                        action={
                            isError ? (
                                <Button variant="secondary" onClick={() => refetch()}>Retry</Button>
                            ) : search ? (
                                <Button variant="secondary" onClick={() => setSearch('')}><X size={14} /> Clear search</Button>
                            ) : filtering ? (
                                <Button variant="secondary" onClick={() => setFilters(NO_FILTERS)}><X size={14} /> Reset filters</Button>
                            ) : (
                                <Button variant="primary" onClick={openCreate}><Plus size={16} /> Add Student</Button>
                            )
                        }
                    />
                ) : (
                    <StudentListContent
                        isSmallScreen={isSmallScreen}
                        students={displayedStudents}
                        selected={selected}
                        enrollmentsByStudent={enrollmentsByStudent}
                        enrollmentsLoading={enrollmentsLoading}
                        handlers={rowHandlers}
                        allShownSelected={allShownSelected}
                        someShownSelected={someShownSelected}
                        toggleAllShown={toggleAllShown}
                        selectAllLabel={selectAllLabel}
                        shownCount={shownStudents.length}
                        sort={sort}
                        onSort={setSort}
                    />
                )}
            </div>

            {/* Infinite scroll sentinel + loading indicator */}
            <div ref={sentinelRef} className="flex flex-col items-center gap-2 py-2">
                {isFetchingNextPage && (
                    <div className="flex items-center gap-2 text-muted">
                        <Loader2 size={16} className="animate-spin" />
                        <span className="text-xs font-medium">Loading more...</span>
                    </div>
                )}
                {!loading && (
                    <div className="text-xs text-muted text-center">
                        {allMode ? (
                            <><span className="font-semibold text-primary tabular-nums">{totalCount}</span> student{totalCount === 1 ? '' : 's'}{filtering ? ` ${totalCount === 1 ? 'matches' : 'match'} the filters${search ? ' and the search' : ''}` : search ? ' match the search' : ''}</>
                        ) : (
                            <>
                                Showing <span className="font-semibold text-primary tabular-nums">{displayedStudents.length}</span> of <span className="font-semibold text-primary tabular-nums">{totalCount}</span> students
                                {search && <span className="text-muted"> (filtered)</span>}
                            </>
                        )}
                    </div>
                )}
            </div>

            <StudentBulkBar
                count={selected.size}
                exporting={exporting}
                onEnroll={() => setBulkEnrollOpen(true)}
                onExport={handleExport}
                onCopyEmails={handleCopySelectedEmails}
                onCopyPhones={handleCopySelectedPhones}
                onMergeTwo={selectedStudents.length === 2 ? () => setMergePair({ student: selectedStudents[0], target: selectedStudents[1] }) : undefined}
                selectAllMatchingCount={totalCount > selected.size && totalCount > displayedStudents.length ? Math.min(totalCount, 500) : undefined}
                selectingAll={selectingAll}
                onSelectAllMatching={handleSelectAllMatching}
                onClear={() => setSelected(new Map())}
            />

            {!onOpenStudentDetail && shownDetail && (
                <Suspense fallback={null}>
                    <StudentDetail
                        open={!!detailStudent}
                        student={shownDetail}
                        onClose={() => setDetailStudent(null)}
                        onEdit={openEdit}
                        onDelete={() => setDeleteTarget(shownDetail)}
                        onEnroll={openEnrollFromDetail}
                        onStudentUpdated={patchStudentRow}
                        onNavigate={onNavigate}
                        onPrev={standalonePrevStudent ? () => setDetailStudent(standalonePrevStudent) : undefined}
                        onNext={standaloneNextStudent ? () => setDetailStudent(standaloneNextStudent) : undefined}
                        navLabel={standaloneDetailIndex >= 0 ? `${standaloneDetailIndex + 1} / ${displayedStudents.length}` : undefined}
                    />
                </Suspense>
            )}

            {studentModalMount.mounted && (
                <StudentModal
                    key={studentModalMount.key}
                    open={studentModalOpen}
                    student={editingStudent}
                    onSave={handleSaveStudent}
                    onSaveAndEnroll={student => { setEnrollStudentId(student.id); setEnrollModalOpen(true); }}
                    onOpenExisting={openExistingStudent}
                    onMergeWith={editingStudent?.id ? mergeWithExisting : undefined}
                    onClose={() => setStudentModalOpen(false)}
                />
            )}
            {enrollModalMount.mounted && (
                <Suspense fallback={null}>
                    <EnrollmentModal
                        key={enrollModalMount.key}
                        open={enrollModalOpen}
                        preselectedStudentId={enrollStudentId}
                        onSave={() => {
                            notify({ message: 'Enrollment created', type: 'success' });
                            if (detailStudent) setDetailStudent({ ...detailStudent });
                        }}
                        onClose={() => setEnrollModalOpen(false)}
                    />
                </Suspense>
            )}
            {bulkEnrollMount.mounted && (
                <BulkEnrollModal
                    key={bulkEnrollMount.key}
                    open={bulkEnrollOpen}
                    students={selectedStudents}
                    enrollmentsOf={enrollmentsOf}
                    onDone={() => setSelected(new Map())}
                    onClose={() => setBulkEnrollOpen(false)}
                />
            )}
            {shownMerge && (
                <MergeModal
                    open={!!mergePair}
                    student={shownMerge.student}
                    initialTargetStudent={shownMerge.target}
                    onClose={() => setMergePair(null)}
                    onSuccess={() => notify({ message: 'Students merged', type: 'success' })}
                />
            )}
            <ConfirmDialog
                open={!!deleteTarget}
                title={`Delete ${fullName(deleteTarget) || 'student'}?`}
                message={deleteStudentMessage(deleteTarget, deleteTarget ? enrollmentsByStudent.get(deleteTarget.id) : undefined)}
                confirmLabel="Delete student"
                onConfirm={handleDeleteStudent}
                onCancel={() => setDeleteTarget(null)}
            />
        </div>
    );
}
