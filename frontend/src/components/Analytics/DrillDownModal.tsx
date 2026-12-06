import { useState, useMemo, useEffect, useDeferredValue, type ReactNode } from 'react';
import { Download, FileSpreadsheet, Mail, User, Users, ExternalLink, Check, MapPin } from 'lucide-react';
import Modal from '../ui/Modal';
import { Button, IconButton } from '../ui/Button';
import SearchInput from '../ui/SearchInput';
import Pagination from '../ui/Pagination';
import { EmptyState } from '../ui/States';
import { PriorityStar } from '../ui/FieldPrimitives';
import { tableWrapCls, tableCls, theadCls, thCls, tbodyCls, trCls, tdCls } from '../ui/styles';
import type { EnrollmentWithRelations } from '../../lib/documentUtils';
import type { EmploymentStatusRow, EnrollmentStatus, Student } from '../../lib/types';
import { formatDateDMY, formatDisplayDate } from '../../lib/dateUtils';
import { formatPhoneDisplay } from '../../lib/contactUtils';
import { cleanVariant, fullName } from '../../lib/types';
import { STATUS_CONFIG } from '../../lib/statusConfig';
import { employmentTypeLabel, hasOutcomeAnswer } from '../../lib/employmentTypes';
import { darkHeader, downloadXlsx, valueCells } from '../../lib/excelExport';
import { copyEmailsToClipboard, exportCustomCSV, normalizeCorkAddress } from './analyticsUtils';
import { fetchOptedOutEmails, skippedNote } from '../../lib/emailOptOut';
import { toast } from '../../lib/toast';

interface DrillDownModalProps {
    isOpen: boolean;
    onClose: () => void;
    title: string;
    data: EnrollmentWithRelations[];
    employmentStatuses?: EmploymentStatusRow[];
    onSelectStudent?: (student: Student) => void;
    /** Extra buttons for what the list is (a course run: Ignore in reports) */
    actions?: ReactNode;
}

function outcomeSummary(es: EmploymentStatusRow | undefined): { label: string; tone: 'working' | 'not_working' | 'pending' | 'none' } {
    if (!es) return { label: '—', tone: 'none' };
    if (hasOutcomeAnswer({ tracking_status: es.status, is_working: es.is_working })) {
        if (es.is_working) {
            const type = es.employment_type ? employmentTypeLabel(es.employment_type) : '';
            return { label: type ? `Working (${type})` : 'Working', tone: 'working' };
        }
        return { label: 'Not working', tone: 'not_working' };
    }
    if (es.status === 'pending') return { label: 'Pending', tone: 'pending' };
    return { label: '—', tone: 'none' };
}

export default function DrillDownModal({ isOpen, onClose, title, data, employmentStatuses, onSelectStudent, actions }: DrillDownModalProps) {
    const [searchQuery, setSearchQuery] = useState('');
    const deferredSearchQuery = useDeferredValue(searchQuery);
    const [statusFilter, setStatusFilter] = useState<'all' | EnrollmentStatus>('all');
    const [currentPage, setCurrentPage] = useState(1);
    const [copiedCount, setCopiedCount] = useState<number | null>(null);
    const [exportingXlsx, setExportingXlsx] = useState(false);
    const itemsPerPage = 8;

    // Each drill-down starts fresh (previously a new cohort could open on a stale page / search)
    useEffect(() => {
        if (isOpen) {
            setSearchQuery('');
            setStatusFilter('all');
            setCurrentPage(1);
        }
    }, [isOpen, title]);

    const statusByStudent = useMemo(() => {
        const map = new Map<string, EmploymentStatusRow>();
        if (employmentStatuses) {
            for (const es of employmentStatuses) {
                if (!map.has(es.student_id)) map.set(es.student_id, es);
            }
        }
        return map;
    }, [employmentStatuses]);

    const showOutcomeCol = Boolean(employmentStatuses && employmentStatuses.length > 0);

    const statusCounts = useMemo(() => {
        const counts = new Map<EnrollmentStatus, number>();
        for (const e of data) {
            counts.set(e.status, (counts.get(e.status) ?? 0) + 1);
        }
        return [...counts.entries()];
    }, [data]);

    // Filter by status + search query
    const filteredData = useMemo(() => {
        const byStatus = statusFilter === 'all' ? data : data.filter(e => e.status === statusFilter);
        const q = deferredSearchQuery.toLowerCase().trim();
        if (!q) return byStatus;
        return byStatus.filter(e => {
            const name = `${e.students?.first_name || ''} ${e.students?.last_name || ''}`.toLowerCase();
            const email = (e.students?.email || '').toLowerCase();
            const phone = (e.students?.phone || '').toLowerCase();
            const addr = (e.students?.address || '').toLowerCase();
            const eircode = (e.students?.eircode || '').toLowerCase();
            const course = (e.courses?.name || '').toLowerCase();
            const status = (e.status || '').toLowerCase();
            if (
                name.includes(q) || email.includes(q) || phone.includes(q) ||
                addr.includes(q) || eircode.includes(q) || course.includes(q) || status.includes(q)
            ) {
                return true;
            }
            const norm = normalizeCorkAddress(e.students?.address || null, e.students?.eircode || null);
            return norm.microDistrict.toLowerCase().includes(q) || norm.macroRegion.toLowerCase().includes(q);
        });
    }, [data, statusFilter, deferredSearchQuery]);

    const totalPages = Math.ceil(filteredData.length / itemsPerPage) || 1;
    const safePage = Math.min(currentPage, totalPages);
    const paginatedData = useMemo(() => {
        const start = (safePage - 1) * itemsPerPage;
        return filteredData.slice(start, start + itemsPerPage);
    }, [filteredData, safePage]);

    const handleCopyEmails = async () => {
        const emails = filteredData.map(e => e.students?.email || '').filter(Boolean);
        try {
            const optedOut = await fetchOptedOutEmails(emails);
            const { copied, skippedOptOut } = await copyEmailsToClipboard(emails, optedOut);
            if (copied === 0) {
                toast.info(skippedOptOut > 0
                    ? `No emails to copy (${skippedOptOut} unsubscribed)`
                    : 'No valid email addresses to copy');
                return;
            }
            setCopiedCount(copied);
            toast.success(`Copied ${copied} email${copied === 1 ? '' : 's'}${skippedNote(skippedOptOut)}`);
            setTimeout(() => setCopiedCount(null), 2500);
        } catch (err) {
            console.error('Failed to copy cohort emails:', err);
            toast.error('Could not copy emails to clipboard');
        }
    };

    const handleExportCSV = () => {
        const safeTitle = title.replace(/[^a-zA-Z0-9_-]/g, '_').toLowerCase();
        exportCustomCSV(filteredData, `cohort_${safeTitle}_${new Date().toISOString().slice(0, 10)}.csv`);
    };

    const handleExportXlsx = async () => {
        setExportingXlsx(true);
        try {
            const headers = ['Name', 'Email', 'Phone', 'District', 'Course', 'Language', 'Status', 'Date', ...(showOutcomeCol ? ['Outcome'] : [])];
            const widths = [24, 28, 16, 20, 28, 14, 14, 14, ...(showOutcomeCol ? [20] : [])];
            const rows = filteredData.map(e => {
                const s = e.students;
                const norm = normalizeCorkAddress(s?.address || null, s?.eircode || null);
                const oc = showOutcomeCol ? outcomeSummary(statusByStudent.get(e.student_id)).label : '';
                return valueCells([
                    fullName(s),
                    s?.email || '',
                    s?.phone || '',
                    norm.microDistrict,
                    e.courses?.name || '',
                    cleanVariant(e.courses?.name || '', e.course_variant),
                    STATUS_CONFIG[e.status]?.label || e.status,
                    formatDateDMY(e.completed_date || e.confirmed_date || e.created_at),
                    ...(showOutcomeCol ? [oc] : []),
                ]);
            });
            const safeTitle = title.replace(/[^a-zA-Z0-9_-]/g, '_').toLowerCase().slice(0, 50);
            await downloadXlsx(
                [{ name: 'Cohort', rows: [darkHeader(headers), ...rows], widths, stickyRows: 1, filterRow: 0 }],
                `cohort_${safeTitle}_${new Date().toISOString().slice(0, 10)}.xlsx`,
            );
        } catch (err) {
            console.error('Failed to export cohort Excel:', err);
            toast.error('Could not export Excel file');
        } finally {
            setExportingXlsx(false);
        }
    };

    return (
        <Modal
            open={isOpen}
            onClose={onClose}
            title={title}
            subtitle={`${filteredData.length}${filteredData.length !== data.length ? ` of ${data.length}` : ''} records · search, copy emails or open a student profile`}
            icon={Users}
            size="3xl"
            labelId="drilldown-title"
            bodyClassName="p-0!"
            headerAction={
                <div className="hidden sm:flex items-center gap-2 mr-1">
                    {actions}
                    <Button variant="secondary" size="sm" onClick={handleCopyEmails} title="Copy email addresses to clipboard">
                        {copiedCount !== null ? <Check size={14} className="text-status-confirmed" /> : <Mail size={14} />}
                        {copiedCount !== null ? `Copied ${copiedCount}` : 'Copy emails'}
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => { void handleExportXlsx(); }} loading={exportingXlsx} disabled={filteredData.length === 0} title="Export cohort to Excel">
                        {!exportingXlsx && <FileSpreadsheet size={14} />}
                        Excel
                    </Button>
                    <Button variant="secondary" size="sm" onClick={handleExportCSV} disabled={filteredData.length === 0} title="Export cohort to CSV">
                        <Download size={14} />
                        CSV
                    </Button>
                </div>
            }
        >
            <div className="flex flex-col gap-2.5 px-5 sm:px-6 py-3 border-b border-border-subtle">
                <div className="flex items-center justify-between gap-3">
                    <SearchInput
                        value={searchQuery}
                        onChange={v => {
                            setSearchQuery(v);
                            setCurrentPage(1);
                        }}
                        placeholder="Name, email, district, course…"
                        aria-label="Search records"
                        wrapperClassName="flex-1 max-w-md"
                    />
                    <div className="flex sm:hidden items-center gap-1">
                        {actions}
                        <IconButton label="Copy emails" onClick={handleCopyEmails}>
                            {copiedCount !== null ? <Check size={16} className="text-status-confirmed" /> : <Mail size={16} />}
                        </IconButton>
                        <IconButton label="Export Excel" onClick={() => { void handleExportXlsx(); }}>
                            <FileSpreadsheet size={16} />
                        </IconButton>
                        <IconButton label="Export CSV" onClick={handleExportCSV}>
                            <Download size={16} />
                        </IconButton>
                    </div>
                </div>
                {statusCounts.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by status">
                        <button
                            type="button"
                            aria-pressed={statusFilter === 'all'}
                            onClick={() => { setStatusFilter('all'); setCurrentPage(1); }}
                            className={`text-xs font-semibold px-2.5 py-0.5 rounded-full transition-colors cursor-pointer ${
                                statusFilter === 'all'
                                    ? 'bg-brand-500 text-white'
                                    : 'bg-surface-elevated text-muted hover:text-primary border border-border-subtle'
                            }`}
                        >
                            All ({data.length})
                        </button>
                        {statusCounts.map(([st, cnt]) => (
                            <button
                                key={st}
                                type="button"
                                aria-pressed={statusFilter === st}
                                onClick={() => { setStatusFilter(st); setCurrentPage(1); }}
                                className={`text-xs font-semibold px-2.5 py-0.5 rounded-full transition-colors cursor-pointer ${
                                    statusFilter === st
                                        ? 'bg-brand-500 text-white'
                                        : 'bg-surface-elevated text-muted hover:text-primary border border-border-subtle'
                                }`}
                            >
                                {STATUS_CONFIG[st]?.label || st} ({cnt})
                            </button>
                        ))}
                    </div>
                )}
            </div>

            {filteredData.length === 0 ? (
                <EmptyState
                    bare
                    icon={<User size={22} />}
                    title={searchQuery || statusFilter !== 'all' ? 'No matching records' : 'No records'}
                    description={searchQuery || statusFilter !== 'all' ? 'No records match your search criteria.' : 'No records found for this cohort.'}
                />
            ) : (
                <div className={tableWrapCls}>
                    <table className={tableCls}>
                        <thead className={theadCls}>
                            <tr>
                                <th className={thCls}>Student</th>
                                <th className={thCls}>Location</th>
                                <th className={thCls}>Course</th>
                                <th className={thCls}>Status</th>
                                {showOutcomeCol && <th className={thCls}>Outcome</th>}
                                <th className={thCls}>Date</th>
                                <th className={thCls}><span className="sr-only">Action</span></th>
                            </tr>
                        </thead>
                        <tbody className={tbodyCls}>
                            {paginatedData.map(e => {
                                const s = e.students;
                                const statusCfg = STATUS_CONFIG[e.status];
                                const norm = normalizeCorkAddress(s?.address || null, s?.eircode || null);
                                const oc = showOutcomeCol ? outcomeSummary(statusByStudent.get(e.student_id)) : null;
                                return (
                                    <tr key={e.id} className={`${trCls} group`}>
                                        <td className={tdCls}>
                                            <button
                                                type="button"
                                                className="font-semibold text-[13px] text-primary flex items-center gap-1.5 hover:text-brand-600 dark:hover:text-brand-400 text-left"
                                                onClick={() => s && onSelectStudent && onSelectStudent(s)}
                                            >
                                                {s?.first_name} {s?.last_name}
                                                {e.is_priority && <PriorityStar />}
                                            </button>
                                            <div className="text-xs text-muted flex items-center gap-2 mt-0.5">
                                                <span className="truncate max-w-[220px]">{s?.email || 'No email'}</span>
                                                {s?.phone && <span className="tabular-nums">{formatPhoneDisplay(s.phone)}</span>}
                                            </div>
                                        </td>
                                        <td className={tdCls}>
                                            <div className="flex items-center gap-1 text-xs font-medium text-primary">
                                                <MapPin size={12} className="text-muted shrink-0" />
                                                {norm.microDistrict}
                                            </div>
                                            <div className="text-xs text-muted ml-4">{norm.macroRegion}</div>
                                        </td>
                                        <td className={tdCls}>
                                            <div className="text-[13px] text-primary font-medium">{e.courses?.name || 'Unknown'}</div>
                                            <div className="text-xs text-muted">{cleanVariant(e.courses?.name || '', e.course_variant)}</div>
                                        </td>
                                        <td className={tdCls}>
                                            <span className={`${statusCfg?.pillBg || 'status-pill-withdrawn'} inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold whitespace-nowrap`}>
                                                {statusCfg?.icon}
                                                {statusCfg?.label || e.status}
                                            </span>
                                        </td>
                                        {oc && (
                                            <td className={tdCls}>
                                                <span className={`text-xs font-medium whitespace-nowrap ${
                                                    oc.tone === 'working'
                                                        ? 'text-status-confirmed font-semibold'
                                                        : oc.tone === 'not_working'
                                                            ? 'text-status-requested'
                                                            : 'text-muted'
                                                }`}>
                                                    {oc.label}
                                                </span>
                                            </td>
                                        )}
                                        <td className={`${tdCls} text-muted text-xs tabular-nums whitespace-nowrap`}>
                                            {formatDisplayDate(e.completed_date || e.confirmed_date || e.created_at)}
                                        </td>
                                        <td className={`${tdCls} text-right`}>
                                            {s && onSelectStudent ? (
                                                <Button variant="ghost" size="sm" onClick={() => onSelectStudent(s)} className="text-brand-600 dark:text-brand-400">
                                                    Open
                                                    <ExternalLink size={12} />
                                                </Button>
                                            ) : null}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}

            <Pagination
                page={safePage}
                totalPages={totalPages}
                totalItems={filteredData.length}
                pageSize={itemsPerPage}
                onPageChange={setCurrentPage}
                itemLabel="records"
            />
        </Modal>
    );
}
