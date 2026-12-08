// ─── Student records: the writes the app makes from several places ──────
import type { PostgrestError } from '@supabase/supabase-js';
import { supabase } from './supabase';
import type { Student, StudentPayload } from './types';

/** students_first_last_email_key: the same first name, last name and email can't be stored twice. */
function writeError(error: PostgrestError): Error {
    if (error.code === '23505' || /duplicate|unique/i.test(error.message)) {
        return new Error('A student with this name and email already exists');
    }
    return new Error(error.message);
}

export async function fetchStudent(id: string): Promise<Student> {
    const { data, error } = await supabase.from('students').select('*').eq('id', id).single();
    if (error) throw error;
    return data as Student;
}

/** Looks up the latest CRM student record matching an email address (case-insensitive). */
export async function fetchStudentByEmail(email: string): Promise<Student | null> {
    const normalized = email.trim().toLowerCase();
    if (!normalized) return null;
    const escaped = normalized.replace(/[\\%_]/g, '\\$&');
    const { data, error } = await supabase
        .from('students')
        .select('*')
        .ilike('email', escaped)
        .order('created_at', { ascending: false })
        .limit(1);
    if (error) throw error;
    return (data?.[0] as Student | undefined) ?? null;
}

function isMissingIrisColumnError(error: PostgrestError): boolean {
    if (error.code !== '42703' && error.code !== 'PGRST204') return false;
    return /iris_id|iris_url/i.test(error.message ?? '');
}

function stripEmptyIrisFields<T extends Record<string, unknown>>(fields: T): Record<string, unknown> | null {
    if (!('iris_id' in fields) && !('iris_url' in fields)) return null;
    if (fields.iris_id || fields.iris_url) return null;
    const { iris_id: _irisId, iris_url: _irisUrl, ...rest } = fields;
    return rest;
}

/** Adds a student; throws a readable error (e.g. for a duplicate). */
export async function createStudent(payload: StudentPayload): Promise<Student | null> {
    const { id: _id, ...fields } = payload;
    const { data, error } = await supabase.from('students').insert(fields).select().maybeSingle();
    if (error) {
        const fallback = isMissingIrisColumnError(error) ? stripEmptyIrisFields(fields) : null;
        if (fallback) {
            const retry = await supabase.from('students').insert(fallback).select().maybeSingle();
            if (retry.error) throw writeError(retry.error);
            return retry.data as Student | null;
        }
        throw writeError(error);
    }
    return data as Student | null;
}

/** Saves changes to a student; resolves to the stored row (null if it can't be read back). */
export async function updateStudent(id: string, fields: Omit<StudentPayload, 'id'>): Promise<Student | null> {
    const { data, error } = await supabase.from('students').update(fields).eq('id', id).select().maybeSingle();
    if (error) {
        const fallback = isMissingIrisColumnError(error) ? stripEmptyIrisFields(fields) : null;
        if (fallback) {
            const retry = await supabase.from('students').update(fallback).eq('id', id).select().maybeSingle();
            if (retry.error) throw writeError(retry.error);
            return retry.data as Student | null;
        }
        throw writeError(error);
    }
    return data as Student | null;
}

/** Updates a subset of fields on a student (inline edits); resolves to the stored row. */
export async function patchStudent(id: string, fields: Partial<Omit<StudentPayload, 'id'>>): Promise<Student | null> {
    const { data, error } = await supabase.from('students').update(fields).eq('id', id).select().maybeSingle();
    if (error) {
        const fallback = isMissingIrisColumnError(error) ? stripEmptyIrisFields(fields) : null;
        if (fallback && Object.keys(fallback).length > 0) {
            const retry = await supabase.from('students').update(fallback).eq('id', id).select().maybeSingle();
            if (retry.error) throw writeError(retry.error);
            return retry.data as Student | null;
        }
        throw writeError(error);
    }
    return data as Student | null;
}

/** Deletes a student; their enrollments, flags and outcomes go with them (ON DELETE CASCADE). */
export async function deleteStudent(id: string): Promise<void> {
    const { error } = await supabase.from('students').delete().eq('id', id);
    if (error) throw error;
}
