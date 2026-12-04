-- ============================================================
-- Migration 105: Viewer Session Schedules & Archived Courses
--
-- Supports Sprint 5 QOL (P2-16):
--   1. get_viewer_courses(): includes courses.archived_at so
--      viewers hide archived courses by default with an optional
--      "Show archived" toggle.
--   2. get_viewer_upcoming_courses(): excludes archived courses
--      and joins public.invite_dates to expose start_time,
--      end_time, location, and multi-day days JSONB.
--   3. get_student_detail_restricted(): includes invited_dates,
--      course_archived_at, and session schedule (start_time,
--      end_time, location, days) from public.invite_dates.
--
-- Safe to run more than once (idempotent).
-- This file creates no tables: if the RLS warning appears,
-- choose "Run without RLS".
-- ============================================================

-- ------------------------------------------------------------
-- 1. get_viewer_courses(): add archived_at
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_viewer_courses();

CREATE FUNCTION public.get_viewer_courses()
RETURNS TABLE (
    id UUID,
    name TEXT,
    created_at TIMESTAMPTZ,
    archived_at TIMESTAMPTZ,
    total_count BIGINT,
    requested_count BIGINT,
    invited_count BIGINT,
    confirmed_count BIGINT,
    completed_count BIGINT,
    rejected_count BIGINT,
    pending_approval_count BIGINT
) AS $$
BEGIN
    IF auth.role() != 'authenticated' THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;

    RETURN QUERY
    SELECT
        c.id,
        c.name,
        c.created_at,
        c.archived_at,
        COUNT(e.id)::BIGINT AS total_count,
        COUNT(e.id) FILTER (WHERE e.status = 'requested')::BIGINT AS requested_count,
        COUNT(e.id) FILTER (WHERE e.status = 'invited')::BIGINT AS invited_count,
        COUNT(e.id) FILTER (WHERE e.status = 'confirmed')::BIGINT AS confirmed_count,
        COUNT(e.id) FILTER (WHERE e.status = 'completed')::BIGINT AS completed_count,
        COUNT(e.id) FILTER (WHERE e.status = 'rejected')::BIGINT AS rejected_count,
        COUNT(e.id) FILTER (WHERE e.completion_request_status = 'pending')::BIGINT AS pending_approval_count
    FROM public.courses c
    LEFT JOIN public.enrollments e ON e.course_id = c.id
    GROUP BY c.id, c.name, c.created_at, c.archived_at
    ORDER BY (c.archived_at IS NOT NULL) ASC, c.name ASC;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.get_viewer_courses() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_viewer_courses() TO authenticated;

-- ------------------------------------------------------------
-- 2. get_viewer_upcoming_courses(): add session schedule + skip archived
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_viewer_upcoming_courses();

CREATE FUNCTION public.get_viewer_upcoming_courses()
RETURNS TABLE (
    course_id UUID,
    course_name TEXT,
    course_date DATE,
    confirmed_count BIGINT,
    pending_count BIGINT,
    completed_count BIGINT,
    total_active_count BIGINT,
    max_capacity INT,
    is_full BOOLEAN,
    start_time TEXT,
    end_time TEXT,
    location TEXT,
    days JSONB
) AS $$
BEGIN
    IF auth.role() != 'authenticated' THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;

    RETURN QUERY
    WITH future_dates AS (
        SELECT id.course_id, id.invite_date AS course_date
        FROM public.invite_dates id
        WHERE id.invite_date >= CURRENT_DATE

        UNION

        SELECT e.course_id, e.invited_date AS course_date
        FROM public.enrollments e
        WHERE e.invited_date >= CURRENT_DATE

        UNION

        SELECT e.course_id, d AS course_date
        FROM public.enrollments e, unnest(e.invited_dates) AS d
        WHERE e.invited_dates IS NOT NULL AND d >= CURRENT_DATE

        UNION

        SELECT e.course_id, e.confirmed_date AS course_date
        FROM public.enrollments e
        WHERE e.confirmed_date >= CURRENT_DATE
    ),
    counts AS (
        SELECT
            fd.course_id,
            c.name AS course_name,
            c.max_capacity,
            fd.course_date,
            COUNT(e.id) FILTER (
                WHERE e.status = 'confirmed'
                  AND (e.confirmed_date = fd.course_date OR (e.confirmed_date IS NULL AND e.invited_date = fd.course_date))
            )::BIGINT AS confirmed_count,
            COUNT(e.id) FILTER (
                WHERE e.status = 'invited'
                  AND (e.invited_date = fd.course_date OR fd.course_date = ANY(e.invited_dates))
                  AND (e.invited_at IS NULL OR e.invited_at + (COALESCE(e.response_days, 7) || ' days')::INTERVAL >= now())
            )::BIGINT AS pending_count,
            COUNT(e.id) FILTER (
                WHERE e.status = 'completed'
                  AND (e.confirmed_date = fd.course_date OR e.completed_date = fd.course_date)
            )::BIGINT AS completed_count,
            COUNT(e.id) FILTER (
                WHERE e.status IN ('confirmed', 'completed')
                  AND e.confirmed_date = fd.course_date
            )::BIGINT AS booked_count
        FROM future_dates fd
        JOIN public.courses c ON c.id = fd.course_id AND c.archived_at IS NULL
        LEFT JOIN public.enrollments e ON e.course_id = fd.course_id
        GROUP BY fd.course_id, c.name, c.max_capacity, fd.course_date
    )
    SELECT
        ct.course_id,
        ct.course_name,
        ct.course_date,
        ct.confirmed_count,
        ct.pending_count,
        ct.completed_count,
        (ct.confirmed_count + ct.pending_count)::BIGINT AS total_active_count,
        ct.max_capacity,
        (ct.max_capacity IS NOT NULL AND ct.booked_count >= ct.max_capacity) AS is_full,
        to_char(idt.start_time, 'HH24:MI') AS start_time,
        to_char(idt.end_time, 'HH24:MI') AS end_time,
        idt.location,
        idt.days
    FROM counts ct
    LEFT JOIN public.invite_dates idt
        ON idt.course_id = ct.course_id AND idt.invite_date = ct.course_date
    WHERE ct.confirmed_count + ct.pending_count + ct.completed_count > 0
    ORDER BY ct.course_date ASC, ct.course_name ASC;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.get_viewer_upcoming_courses() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_viewer_upcoming_courses() TO authenticated;

-- ------------------------------------------------------------
-- 3. get_student_detail_restricted(): add invited_dates & session schedule
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_student_detail_restricted(p_student_id UUID)
RETURNS JSONB AS $$
DECLARE
    v_student_data JSONB;
    v_enrollments_data JSONB;
    v_flags_data JSONB;
BEGIN
    IF auth.role() != 'authenticated' THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;

    SELECT jsonb_build_object(
        'id', s.id,
        'first_name', s.first_name,
        'last_name', s.last_name,
        'email', s.email,
        'phone', s.phone,
        'address', s.address,
        'eircode', s.eircode,
        'dob', s.dob,
        'created_at', s.created_at
    ) INTO v_student_data
    FROM public.students s
    WHERE s.id = p_student_id;

    IF v_student_data IS NULL THEN
        RETURN NULL;
    END IF;

    SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
            'id', e.id,
            'status', e.status,
            'course_variant', e.course_variant,
            'created_at', e.created_at,
            'invited_at', e.invited_at,
            'invited_date', e.invited_date,
            'invited_dates', e.invited_dates,
            'confirmed_at', e.confirmed_at,
            'confirmed_date', e.confirmed_date,
            'completed_at', e.completed_at,
            'completed_date', e.completed_date,
            'pending_completion_date', e.pending_completion_date,
            'completion_request_status', COALESCE(e.completion_request_status, 'none'),
            'completion_requested_at', e.completion_requested_at,
            'completion_requested_by', e.completion_requested_by,
            'completion_rejection_reason', e.completion_rejection_reason,
            'course_id', e.course_id,
            'course_name', c.name,
            'course_archived_at', c.archived_at,
            'notes', e.notes,
            'is_priority', e.is_priority,
            'queue_position', public.get_enrollment_queue_position(e.id),
            'session_start_time', to_char(idt.start_time, 'HH24:MI'),
            'session_end_time', to_char(idt.end_time, 'HH24:MI'),
            'session_location', idt.location,
            'session_days', idt.days
        ) ORDER BY e.created_at DESC
    ), '[]'::jsonb) INTO v_enrollments_data
    FROM public.enrollments e
    JOIN public.courses c ON c.id = e.course_id
    LEFT JOIN public.invite_dates idt
        ON idt.course_id = e.course_id
       AND idt.invite_date = COALESCE(e.confirmed_date, e.invited_date)
    WHERE e.student_id = p_student_id;

    SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
            'id', sf.id,
            'course_id', sf.course_id,
            'course_name', c.name,
            'comment', sf.comment,
            'created_at', sf.created_at
        ) ORDER BY sf.created_at DESC
    ), '[]'::jsonb) INTO v_flags_data
    FROM public.student_flags sf
    JOIN public.courses c ON c.id = sf.course_id
    WHERE sf.student_id = p_student_id;

    RETURN v_student_data || jsonb_build_object(
        'enrollments', v_enrollments_data,
        'flags', v_flags_data
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.get_student_detail_restricted(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_detail_restricted(UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';
