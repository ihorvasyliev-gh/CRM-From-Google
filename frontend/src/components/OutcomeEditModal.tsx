import { useState, useEffect, useId } from 'react';
import { X, Save, AlertCircle, Loader2, Trash2 } from 'lucide-react';
import { MonthPicker } from './ui/DatePicker';
import DialogLayer from './ui/DialogLayer';
import ConfirmDialog from './ConfirmDialog';
import { errorMessage } from '../lib/errors';
import { todayISO } from '../lib/dateUtils';
import { EMPLOYMENT_TYPES } from '../lib/employmentTypes';

/** Survey answer as stored for a graduate or an outreach list contact. */
export interface OutcomeValues {
    tracking_status: 'not_contacted' | 'pending' | 'responded';
    is_working: boolean | null;
    started_month: string | null;
    field_of_work: string | null;
    employment_type: string | null;
    notes?: string | null;
}

interface OutcomeEditModalProps {
    isOpen: boolean;
    person: (OutcomeValues & { first_name: string; last_name: string }) | null;
    onClose: () => void;
    onSaved: () => void;
    /** Persist the values. Answer fields are already null when not responded / not working. */
    onSave: (values: OutcomeValues) => Promise<void>;
    /** Optional "remove" action shown in the footer (e.g. remove a contact from a list). */
    onDelete?: () => Promise<void>;
    deleteLabel?: string;
}

export default function OutcomeEditModal({ isOpen, person: graduate, onClose, onSaved, onSave, onDelete, deleteLabel = 'Remove' }: OutcomeEditModalProps) {
    const idPrefix = useId();
    const [trackingStatus, setTrackingStatus] = useState<'not_contacted' | 'pending' | 'responded'>('not_contacted');
    const [isWorking, setIsWorking] = useState<boolean | null>(null);
    const [startedMonth, setStartedMonth] = useState('');
    const [fieldOfWork, setFieldOfWork] = useState('');
    const [employmentType, setEmploymentType] = useState<string>('');
    const [notes, setNotes] = useState('');
    const [notesTouched, setNotesTouched] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [confirmDelete, setConfirmDelete] = useState(false);
    const currentMonth = todayISO().slice(0, 7);

    // Load initial data when graduate changes
    useEffect(() => {
        if (graduate) {
            setTrackingStatus(graduate.tracking_status);
            setIsWorking(graduate.is_working);
            setStartedMonth(graduate.started_month || '');
            setFieldOfWork(graduate.field_of_work || '');
            setEmploymentType(graduate.employment_type || '');
            setNotes(graduate.notes || '');
            setNotesTouched(false);
            setError('');
        }
    }, [graduate, isOpen]);

    if (!graduate) return null;

    async function handleSave(e: React.FormEvent) {
        e.preventDefault();
        setSaving(true);
        setError('');

        const responded = trackingStatus === 'responded';
        const working = responded && isWorking === true;
        try {
            const payload: OutcomeValues = {
                tracking_status: trackingStatus,
                is_working: responded ? isWorking : null,
                started_month: working ? (startedMonth || null) : null,
                field_of_work: working ? (fieldOfWork.trim() || null) : null,
                employment_type: working ? (employmentType || null) : null,
            };
            if (notesTouched) {
                payload.notes = notes.trim() || null;
            }
            await onSave(payload);

            onSaved();
            onClose();
        } catch (err) {
            console.error('Save error:', err);
            setError(errorMessage(err, 'Failed to update outcomes.'));
        } finally {
            setSaving(false);
        }
    }

    async function handleDelete() {
        if (!onDelete) return;
        setSaving(true);
        setError('');
        try {
            await onDelete();
            onClose();
        } catch (err) {
            console.error('Delete error:', err);
            setError(errorMessage(err, 'Failed to remove.'));
        } finally {
            setSaving(false);
            setConfirmDelete(false);
        }
    }

    const isWorkingSelected = trackingStatus === 'responded' && isWorking === true;
    const isNotWorkingSelected = trackingStatus === 'responded' && isWorking === false;

    return (
        <DialogLayer
            open={isOpen}
            onClose={onClose}
            dismissible={!saving}
            labelledBy="outcome-edit-title"
            className="z-100 flex items-center justify-center p-4"
            backdropClassName="bg-background/80 backdrop-blur-xs"
            panelClassName="bg-surface rounded-2xl shadow-float border border-border-subtle w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh]"
        >
            {/* Header */}
            <div className="flex items-center justify-between p-5 border-b border-border-subtle shrink-0">
                <div>
                    <h2 id="outcome-edit-title" className="text-lg font-bold text-primary">Edit Employment Status</h2>
                    <p className="text-xs text-muted mt-1">
                        Updating records for <span className="font-semibold text-brand-400">{graduate.first_name} {graduate.last_name}</span>
                    </p>
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    disabled={saving}
                    aria-label="Close"
                    className="text-muted hover:text-primary transition-colors p-2 rounded-xl hover:bg-surface disabled:opacity-50"
                >
                    <X size={20} />
                </button>
            </div>

            {/* Form Body */}
            <div className="p-5 overflow-y-auto custom-scrollbar">
                <form id="edit-outcome-form" onSubmit={handleSave} className="space-y-5">
                    {/* Tracking Status */}
                    <div>
                        <p id={`${idPrefix}-tracking-status`} className="text-xs font-semibold text-muted mb-2 uppercase tracking-wider">
                            Tracking Status
                        </p>
                        <div role="group" aria-labelledby={`${idPrefix}-tracking-status`} className="grid grid-cols-3 gap-2">
                            <button
                                type="button"
                                aria-pressed={trackingStatus === 'not_contacted'}
                                onClick={() => setTrackingStatus('not_contacted')}
                                className={`py-2 px-3 rounded-xl text-xs font-semibold border transition-all ${
                                    trackingStatus === 'not_contacted'
                                        ? 'bg-muted/15 text-primary border-border-strong shadow-xs'
                                        : 'bg-background text-muted border-border-strong hover:border-border-subtle hover:text-primary'
                                }`}
                            >
                                Not Contacted
                            </button>
                            <button
                                type="button"
                                aria-pressed={trackingStatus === 'pending'}
                                onClick={() => setTrackingStatus('pending')}
                                className={`py-2 px-3 rounded-xl text-xs font-semibold border transition-all ${
                                    trackingStatus === 'pending'
                                        ? 'bg-info/15 text-status-invited border-info/40 shadow-xs'
                                        : 'bg-background text-muted border-border-strong hover:border-border-subtle hover:text-primary'
                                }`}
                            >
                                Pending
                            </button>
                            <button
                                type="button"
                                aria-pressed={trackingStatus === 'responded'}
                                onClick={() => setTrackingStatus('responded')}
                                className={`py-2 px-3 rounded-xl text-xs font-semibold border transition-all ${
                                    trackingStatus === 'responded'
                                        ? 'bg-success/15 text-status-confirmed border-success/40 shadow-xs'
                                        : 'bg-background text-muted border-border-strong hover:border-border-subtle hover:text-primary'
                                }`}
                            >
                                Responded
                            </button>
                        </div>
                    </div>

                    {/* Working answer — shown immediately so staff can jump straight to Responded in one click */}
                    <div className="space-y-4 pt-4 border-t border-border-subtle">
                        <div>
                            <div className="flex items-baseline justify-between mb-3">
                                <p id={`${idPrefix}-is-working`} className="text-xs font-semibold text-muted uppercase tracking-wider">
                                    Is the person working?
                                </p>
                                {trackingStatus !== 'responded' && (
                                    <span className="text-[11px] text-muted">Sets status to Responded</span>
                                )}
                            </div>
                            <div role="group" aria-labelledby={`${idPrefix}-is-working`} className="grid grid-cols-2 gap-3">
                                <button
                                    type="button"
                                    aria-pressed={isWorkingSelected}
                                    onClick={() => {
                                        setTrackingStatus('responded');
                                        setIsWorking(true);
                                    }}
                                    className={`flex items-center justify-center gap-2 py-2 px-4 rounded-xl text-sm font-semibold border transition-all ${
                                        isWorkingSelected
                                            ? 'bg-brand-500/20 text-brand-400 border-brand-500/40 shadow-xs'
                                            : 'bg-background text-muted border-border-strong hover:border-border-subtle hover:text-primary'
                                    }`}
                                >
                                    Yes
                                </button>
                                <button
                                    type="button"
                                    aria-pressed={isNotWorkingSelected}
                                    onClick={() => {
                                        setTrackingStatus('responded');
                                        setIsWorking(false);
                                    }}
                                    className={`flex items-center justify-center gap-2 py-2 px-4 rounded-xl text-sm font-semibold border transition-all ${
                                        isNotWorkingSelected
                                            ? 'bg-orange-500/20 text-orange-400 border-orange-500/40 shadow-xs'
                                            : 'bg-background text-muted border-border-strong hover:border-border-subtle hover:text-primary'
                                    }`}
                                >
                                    No
                                </button>
                            </div>
                        </div>

                        {isWorkingSelected && (
                            <div className="space-y-4 animate-fadeIn">
                                <div>
                                    <p className="text-xs font-semibold text-muted mb-2 uppercase tracking-wider">
                                        Started Month
                                    </p>
                                    <MonthPicker label="Started month" value={startedMonth} max={currentMonth} onChange={setStartedMonth} />
                                </div>

                                <div>
                                    <label htmlFor={`${idPrefix}-field-of-work`} className="block text-xs font-semibold text-muted mb-2 uppercase tracking-wider">
                                        Field / Sector
                                    </label>
                                    <input
                                        id={`${idPrefix}-field-of-work`}
                                        type="text"
                                        value={fieldOfWork}
                                        onChange={(e) => setFieldOfWork(e.target.value)}
                                        placeholder="e.g. IT, Hospitality, Healthcare..."
                                        className="w-full bg-surface text-primary text-sm rounded-xl border border-border-subtle px-4 py-2.5 focus:outline-hidden focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 transition-all font-medium placeholder:text-muted/40"
                                    />
                                </div>

                                <div>
                                    <p id={`${idPrefix}-employment-type`} className="text-xs font-semibold text-muted mb-3 uppercase tracking-wider">
                                        Employment Type
                                    </p>
                                    <div role="group" aria-labelledby={`${idPrefix}-employment-type`} className="grid grid-cols-2 gap-2.5">
                                        {EMPLOYMENT_TYPES.map((opt) => (
                                            <button
                                                key={opt.value}
                                                type="button"
                                                aria-pressed={employmentType === opt.value}
                                                onClick={() => setEmploymentType(prev => (prev === opt.value ? '' : opt.value))}
                                                className={`py-2 px-4 rounded-xl text-sm font-semibold border transition-all ${
                                                    employmentType === opt.value
                                                        ? 'bg-completed/15 text-status-completed border-completed/40 shadow-xs'
                                                        : 'bg-background text-muted border-border-strong hover:border-border-subtle hover:text-primary'
                                                }`}
                                            >
                                                {opt.label}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Call / Coordinator Notes */}
                    <div className="pt-4 border-t border-border-subtle">
                        <label htmlFor={`${idPrefix}-notes`} className="block text-xs font-semibold text-muted mb-2 uppercase tracking-wider">
                            Notes (optional)
                        </label>
                        <textarea
                            id={`${idPrefix}-notes`}
                            rows={2}
                            value={notes}
                            onChange={e => {
                                setNotes(e.target.value);
                                setNotesTouched(true);
                            }}
                            placeholder="e.g. Call back after 4pm, voicemail left, starting work next month…"
                            className="w-full bg-surface text-primary text-sm rounded-xl border border-border-subtle px-3.5 py-2 focus:outline-hidden focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 transition-all placeholder:text-muted/40"
                        />
                    </div>

                    {error && (
                        <div className="bg-danger/10 border border-danger/25 text-status-rejected text-sm px-4 py-3 rounded-xl flex items-center gap-3 animate-fadeIn">
                            <AlertCircle size={16} className="shrink-0" />
                            <p>{error}</p>
                        </div>
                    )}
                </form>
            </div>

            {/* Footer */}
            <div className="px-5 py-3.5 border-t border-border-subtle bg-surface-elevated/40 flex justify-end gap-2 shrink-0">
                {onDelete && (
                    <button
                        type="button"
                        onClick={() => setConfirmDelete(true)}
                        disabled={saving}
                        className="mr-auto px-3 py-2.5 rounded-xl text-sm font-semibold text-status-rejected hover:bg-danger/10 flex items-center gap-1.5 transition-all disabled:opacity-50"
                    >
                        <Trash2 size={15} /> {deleteLabel}
                    </button>
                )}
                <button
                    type="button"
                    onClick={onClose}
                    disabled={saving}
                    className="px-5 py-2.5 rounded-xl text-sm font-semibold text-muted hover:text-primary hover:bg-surface border border-transparent transition-all disabled:opacity-50"
                >
                    Cancel
                </button>
                <button
                    type="submit"
                    form="edit-outcome-form"
                    disabled={saving || (trackingStatus === 'responded' && isWorking === null)}
                    className="px-5 py-2.5 rounded-xl text-sm font-semibold text-white bg-brand-600 hover:bg-brand-500 active:bg-brand-700 shadow-xs shadow-brand-500/20 flex items-center gap-2 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                >
                    {saving ? (
                        <><Loader2 size={16} className="animate-spin" /> Saving...</>
                    ) : (
                        <><Save size={16} /> Save Changes</>
                    )}
                </button>
            </div>
            {onDelete && graduate && (
                <ConfirmDialog
                    open={confirmDelete}
                    title={`${deleteLabel}: ${graduate.first_name} ${graduate.last_name}?`}
                    message="Their row and answers come off this list. This cannot be undone."
                    confirmLabel={deleteLabel}
                    onConfirm={handleDelete}
                    onCancel={() => setConfirmDelete(false)}
                />
            )}
        </DialogLayer>
    );
}
