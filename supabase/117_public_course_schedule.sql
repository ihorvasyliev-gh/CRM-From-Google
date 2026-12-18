-- ============================================================
-- Migration 117: Public page of upcoming courses (/schedule)
--
--   get_public_course_schedule(): what the public /schedule page
--   shows, for anyone with the link (no sign-in):
--     - every course date from today on (Irish time), also the
--       dates nobody has confirmed yet: the saved course dates
--       (invite_dates), plus any date someone is confirmed for or
--       has an open invitation to
--     - the course's capacity (max_capacity, NULL = no limit)
--     - how many people are confirmed for each date
--     - the course's waiting queue: people with status 'requested',
--       each person once, and per language
--   Pending invitations (status 'invited') are never counted or
--   returned. Only counts leave the database: no names, emails or
--   ids. Archived courses are left out.
--
--   One row per course date. A course with people waiting but no
--   date yet gets one row with course_date NULL. A course with
--   neither is left out.
--
-- Safe to run more than once (idempotent). Needs migration 81
-- (course_variant_key) and 79 (course date schedule).
-- This file creates no tables: if the RLS warning appears,
-- choose "Run without RLS".
-- ============================================================

DROP FUNCTION IF EXISTS public.get_public_course_schedule();

CREATE FUNCTION public.get_public_course_schedule()
RETURNS TABLE (
    course_name     TEXT,
    max_capacity    INT,
    -- People waiting for the course (each person once, whatever the language)
    queue_count     BIGINT,
    -- [{"language": "English", "count": 12}, ...], largest first
    queue_languages JSONB,
    -- First day of the course date; NULL = people waiting, no date yet
    course_date     DATE,
    start_time      TEXT,
    end_time        TEXT,
    location        TEXT,
    -- Every day of a multi-day course: [{date, start?, end?}]
    days            JSONB,
    -- Confirmed for this date (with anyone already marked completed)
    confirmed_count BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_today DATE := (now() AT TIME ZONE 'Europe/Dublin')::date;
BEGIN
    RETURN QUERY
    WITH active_courses AS (
        SELECT c.id, c.name, c.max_capacity
        FROM public.courses c
        WHERE c.archived_at IS NULL
    ),
    -- People with a place, per course date (as count_confirmed_for_date, migration 57)
    confirmed AS (
        SELECT e.course_id, COALESCE(e.confirmed_date, e.invited_date) AS course_date, COUNT(*)::BIGINT AS n
        FROM public.enrollments e
        WHERE (e.status = 'confirmed' AND COALESCE(e.confirmed_date, e.invited_date) >= v_today)
           OR (e.status = 'completed' AND e.confirmed_date >= v_today)
        GROUP BY 1, 2
    ),
    -- Every upcoming course date, with or without people
    dates AS (
        SELECT idt.course_id, idt.invite_date AS course_date
        FROM public.invite_dates idt
        WHERE idt.invite_date >= v_today

        UNION

        SELECT cf.course_id, cf.course_date
        FROM confirmed cf

        UNION

        SELECT e.course_id, d.dt
        FROM public.enrollments e
        CROSS JOIN LATERAL (
            SELECT e.invited_date AS dt
            UNION
            SELECT u.dt FROM unnest(e.invited_dates) AS u(dt)
        ) d
        WHERE e.status = 'invited'
          AND (e.invited_at IS NULL OR e.invited_at + make_interval(days => COALESCE(e.response_days, 7)) >= now())
          AND d.dt >= v_today
    ),
    waiting AS (
        SELECT
            e.course_id,
            e.student_id,
            public.course_variant_key(ac.name, e.course_variant) AS lang
        FROM public.enrollments e
        JOIN active_courses ac ON ac.id = e.course_id
        WHERE e.status = 'requested'
    ),
    queue AS (
        SELECT
            w.course_id,
            COUNT(DISTINCT w.student_id)::BIGINT AS people,
            (
                SELECT jsonb_agg(
                    jsonb_build_object('language', upper(left(l.lang, 1)) || substr(l.lang, 2), 'count', l.n)
                    ORDER BY l.n DESC, l.lang
                )
                FROM (
                    SELECT w2.lang, COUNT(*)::BIGINT AS n
                    FROM waiting w2
                    WHERE w2.course_id = w.course_id
                    GROUP BY w2.lang
                ) l
            ) AS languages
        FROM waiting w
        GROUP BY w.course_id
    ),
    rows_out AS (
        -- Course dates
        SELECT ac.id AS course_id, d.course_date
        FROM dates d
        JOIN active_courses ac ON ac.id = d.course_id
        WHERE d.course_date IS NOT NULL

        UNION ALL

        -- People waiting, no date yet
        SELECT q.course_id, NULL::DATE
        FROM queue q
        WHERE NOT EXISTS (
            SELECT 1 FROM dates d WHERE d.course_id = q.course_id AND d.course_date IS NOT NULL
        )
    )
    SELECT
        ac.name,
        ac.max_capacity,
        COALESCE(q.people, 0),
        COALESCE(q.languages, '[]'::jsonb),
        r.course_date,
        to_char(idt.start_time, 'HH24:MI'),
        to_char(idt.end_time, 'HH24:MI'),
        NULLIF(btrim(idt.location), ''),
        idt.days,
        COALESCE(cf.n, 0)
    FROM rows_out r
    JOIN active_courses ac ON ac.id = r.course_id
    LEFT JOIN queue q ON q.course_id = r.course_id
    LEFT JOIN confirmed cf ON cf.course_id = r.course_id AND cf.course_date = r.course_date
    LEFT JOIN public.invite_dates idt ON idt.course_id = r.course_id AND idt.invite_date = r.course_date
    ORDER BY r.course_date ASC NULLS LAST, ac.name ASC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_public_course_schedule() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_course_schedule() TO anon, authenticated, service_role;
