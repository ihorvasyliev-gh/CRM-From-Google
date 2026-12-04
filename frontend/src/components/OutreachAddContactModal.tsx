import { useState, type ChangeEvent, type FormEvent } from 'react';
import { UserPlus, Save, AlertCircle } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { extractEmail, phoneDigits } from '../lib/contactImport';
import type { OutreachContact } from '../hooks/useOutreach';
import Modal from './ui/Modal';
import { Button } from './ui/Button';
import { fieldCls, labelCls } from './ui/styles';
import { errorMessage } from '../lib/errors';
import { fullName } from '../lib/types';

interface OutreachAddContactModalProps {
    open: boolean;
    listId: string;
    listName: string;
    /** Lower-cased emails already on the list */
    existingEmails: Set<string>;
    /** When provided, edits this existing contact's details without touching status/answers. */
    editingContact?: OutreachContact | null;
    onClose: () => void;
    onAdded: (result: { name: string; alreadyOnList: boolean; edited?: boolean }) => void;
}

const EMPTY = { first_name: '', last_name: '', email: '', phone: '', external_ref: '', notes: '' };

/** Add or edit one person on an external list (supports phone-only contacts once migration 104 is applied). */
export default function OutreachAddContactModal({
    open,
    listId,
    listName,
    existingEmails,
    editingContact,
    onClose,
    onAdded,
}: OutreachAddContactModalProps) {
    const isEditing = !!editingContact;
    const [form, setForm] = useState(() => (editingContact ? {
        first_name: editingContact.first_name || '',
        last_name: editingContact.last_name || '',
        email: editingContact.email || '',
        phone: editingContact.phone || '',
        external_ref: editingContact.external_ref || '',
        notes: editingContact.notes || '',
    } : EMPTY));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    const set = (key: keyof typeof EMPTY) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        setForm(f => ({ ...f, [key]: e.target.value }));

    async function handleSubmit(e: FormEvent<HTMLFormElement>) {
        e.preventDefault();
        const rawEmail = form.email.trim();
        const rawPhone = form.phone.trim();
        const email = rawEmail ? extractEmail(rawEmail) : null;
        if (rawEmail && (!email || email !== rawEmail.toLowerCase())) {
            setError('Please enter a valid email address (or leave it blank if adding by phone only).');
            return;
        }
        const hasPhone = phoneDigits(rawPhone).length >= 5;
        if (!email && !hasPhone) {
            setError('Enter an email address or a phone number (at least 5 digits).');
            return;
        }

        setSaving(true);
        setError('');
        try {
            if (isEditing && editingContact) {
                const { error: updError } = await supabase
                    .from('outreach_contacts')
                    .update({
                        first_name: form.first_name.trim(),
                        last_name: form.last_name.trim(),
                        email: email || null,
                        phone: rawPhone || null,
                        external_ref: form.external_ref.trim() || null,
                        notes: form.notes.trim() || null,
                    })
                    .eq('id', editingContact.id);
                if (updError) throw updError;
                onAdded({
                    name: fullName(form) || email || rawPhone,
                    alreadyOnList: false,
                    edited: true,
                });
                onClose();
                return;
            }

            if (email) {
                const { error: rpcError } = await supabase.rpc('import_outreach_contacts', {
                    p_list_id: listId,
                    p_rows: [{
                        first_name: form.first_name.trim(),
                        last_name: form.last_name.trim(),
                        email,
                        phone: rawPhone || null,
                        external_ref: form.external_ref.trim() || null,
                    }],
                });
                if (rpcError) throw rpcError;
                if (form.notes.trim()) {
                    await supabase
                        .from('outreach_contacts')
                        .update({ notes: form.notes.trim() })
                        .eq('list_id', listId)
                        .eq('email', email);
                }
            } else {
                // Phone-only contact: try RPC first (migration 104), fall back to direct insert
                const { error: rpcError } = await supabase.rpc('import_outreach_contacts', {
                    p_list_id: listId,
                    p_rows: [{
                        first_name: form.first_name.trim(),
                        last_name: form.last_name.trim(),
                        email: '',
                        phone: rawPhone,
                        external_ref: form.external_ref.trim() || null,
                    }],
                });
                if (rpcError) throw rpcError;
                if (form.notes.trim()) {
                    await supabase
                        .from('outreach_contacts')
                        .update({ notes: form.notes.trim() })
                        .eq('list_id', listId)
                        .is('email', null)
                        .eq('phone', rawPhone);
                }
            }

            onAdded({
                name: fullName(form) || email || rawPhone,
                alreadyOnList: !!email && existingEmails.has(email),
            });
            onClose();
        } catch (err) {
            console.error('Save contact error:', err);
            const msg = errorMessage(err, isEditing ? 'Could not update the person.' : 'Could not add the person.');
            if (!email && /null value in column "email"/i.test(msg)) {
                setError('Phone-only contacts require migration 104 in Supabase. Run supabase/104_outcomes_calls_and_phone_only_outreach.sql first.');
            } else {
                setError(msg);
            }
        } finally {
            setSaving(false);
        }
    }

    return (
        <Modal
            open={open}
            onClose={onClose}
            dismissible={!saving}
            title={isEditing ? 'Edit contact details' : 'Add person'}
            subtitle={<>{isEditing ? 'In ' : 'To '}<span className="font-semibold text-brand-500">{listName}</span></>}
            icon={isEditing ? Save : UserPlus}
            size="md"
            footer={
                <>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
                    <Button variant="primary" type="submit" form="outreach-add-contact" loading={saving}>
                        {!saving && (isEditing ? <Save size={14} /> : <UserPlus size={14} />)} {isEditing ? 'Save changes' : 'Add'}
                    </Button>
                </>
            }
        >
            <form id="outreach-add-contact" onSubmit={handleSubmit} className="space-y-3" noValidate>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label htmlFor="oc-first" className={labelCls}>First name</label>
                        <input id="oc-first" autoFocus value={form.first_name} onChange={set('first_name')} className={fieldCls} />
                    </div>
                    <div>
                        <label htmlFor="oc-last" className={labelCls}>Last name</label>
                        <input id="oc-last" value={form.last_name} onChange={set('last_name')} className={fieldCls} />
                    </div>
                </div>
                <div>
                    <label htmlFor="oc-email" className={labelCls}>Email <span className="text-muted font-normal">(or provide phone below)</span></label>
                    <input id="oc-email" type="email" value={form.email} onChange={set('email')} placeholder="name@example.com" className={fieldCls} />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label htmlFor="oc-phone" className={labelCls}>Phone</label>
                        <input id="oc-phone" value={form.phone} onChange={set('phone')} placeholder="087 123 4567" className={fieldCls} />
                    </div>
                    <div>
                        <label htmlFor="oc-ref" className={labelCls}>IRIS ID</label>
                        <input id="oc-ref" value={form.external_ref} onChange={set('external_ref')} className={fieldCls} />
                    </div>
                </div>
                <div>
                    <label htmlFor="oc-notes" className={labelCls}>Notes</label>
                    <textarea
                        id="oc-notes"
                        rows={2}
                        value={form.notes}
                        onChange={set('notes')}
                        placeholder="Optional call notes or context…"
                        className={`${fieldCls} h-auto py-2`}
                    />
                </div>
                {!isEditing && (
                    <p className="text-xs text-muted">
                        Provide at least an email or a phone number. If this email is already on the list, only the name, phone and IRIS ID are refreshed — status and answers are kept.
                    </p>
                )}
                {error && (
                    <div role="alert" className="bg-danger/10 border border-danger/25 text-status-rejected text-sm px-4 py-3 rounded-xl flex items-center gap-3">
                        <AlertCircle size={16} className="shrink-0" />
                        <p>{error}</p>
                    </div>
                )}
            </form>
        </Modal>
    );
}
