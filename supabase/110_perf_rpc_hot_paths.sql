-- ============================================================
-- Migration 110: Hot-Path RPC Optimization & Lightweight Summary RPCs
--
-- Performance Plan Phases P0-5, P0-6, P2-5, P3-1 & P3-3 (Sprint 2):
--   1. course_variant_key(): pure SQL IMMUTABLE PARALLEL SAFE.
--   2. change_enrollment_status(): replace dual-Seq-Scan OR EXISTS
--      with index-backed UNION + single LEFT JOIN invite_dates for
--      multi-day session_last_day().
--   3. get_outreach_contacts(p_list_id): set-based RPC replacing
--      3xN per-row SECURITY DEFINER calls in outreach_contacts_view.
--   4. get_outcome_graduates(): restore deterministic ORDER BY for
--      >1,000-row pagination and lift GROUP BY before joining students.
--   5. get_admin_students_page(): dynamic SQL leveraging pg_trgm
--      search_text/phone_digits, direct B-tree ORDER BY streaming
--      (idx_students_created_at_id), and separate count only on
--      offset = 0 (raises max page size to 500 for Select All Matching).
--   6. get_course_enrollment_counts(): STABLE + COUNT(*) for
--      Index-Only Scan on idx_enrollments_course_status.
--   7. get_viewer_courses(), get_viewer_upcoming_courses() (single
--      narrow pass, no O(dates x history) join), get_viewer_course_roster(),
--      get_viewer_students_directory() (paginate before heavy joins),
--      get_student_detail_restricted() (single queue CTE for requested
--      rows only) — all marked STABLE.
--   8. Lightweight RPCs:
--        - get_admin_todo_badge_counts(p_today)
--        - get_cheque_suppliers_summary()
--        - get_outreach_lists_summary()
--        - claim_enrollment_confirmation_push(p_enrollment_id) [service_role]
--
-- Requires Migration 109 (students.search_text & phone_digits).
-- Safe to run more than once (idempotent).
-- This file creates no tables: if the RLS warning appears,
-- choose "Run without RLS".
-- ============================================================

-- ------------------------------------------------------------
-- 1. Pure SQL IMMUTABLE course_variant_key()
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.course_variant_key(p_course_name TEXT, p_variant TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
    SELECT CASE
        WHEN btrim(COALESCE(p_variant, '')) = '' THEN 'english'
        WHEN NULLIF(btrim(substring(btrim(p_variant) FROM '\((.*?)\)')), '') IS NOT NULL
            THEN lower(btrim(substring(btrim(p_variant) FROM '\((.*?)\)')))
        WHEN COALESCE(p_course_name, '') <> ''
             AND left(lower(btrim(p_variant)), length(p_course_name)) = lower(p_course_name)
             AND NULLIF(
                 btrim(regexp_replace(btrim(substr(btrim(p_variant), length(p_course_name) + 1)), '^[-()_:]+|[-()_:]+$', '', 'g')),
                 ''
             ) IS NOT NULL
            THEN lower(
                btrim(regexp_replace(btrim(substr(btrim(p_variant), length(p_course_name) + 1)), '^[-()_:]+|[-()_:]+$', '', 'g'))
            )
        ELSE lower(btrim(p_variant))
    END;
$$;

REVOKE EXECUTE ON FUNCTION public.course_variant_key(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.course_variant_key(TEXT, TEXT) TO authenticated;

-- ------------------------------------------------------------
-- 2. change_enrollment_status(): index-backed UNION + batch session_last_day
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.change_enrollment_status(
    p_ids            UUID[],
    p_status         TEXT,
    p_confirmed_date DATE DEFAULT NULL,
    p_invited_date   DATE DEFAULT NULL,
    p_today          DATE DEFAULT CURRENT_DATE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_now         TIMESTAMPTZ := now();
    v_ids         UUID[];
    v_related_ids UUID[];
    v_update_ids  UUID[];
    v_previous    JSONB;
    v_updated     JSONB;
    v_removed     JSONB := '[]'::jsonb;
BEGIN
    IF p_status IS NULL OR p_status NOT IN ('requested', 'invited', 'confirmed', 'completed', 'withdrawn', 'rejected') THEN
        RAISE EXCEPTION 'Unknown enrollment status: %', p_status USING ERRCODE = '22023';
    END IF;

    SELECT array_agg(DISTINCT x ORDER BY x) INTO v_ids
    FROM unnest(p_ids) AS x
    WHERE x IS NOT NULL;

    IF v_ids IS NULL THEN
        RETURN jsonb_build_object('previous', '[]'::jsonb, 'updated', '[]'::jsonb, 'removed', '[]'::jsonb);
    END IF;

    -- Collect the chosen rows plus same-(student_id, course_id) sibling rows via UNION
    -- (Index Scan on PK + idx_enrollments_student_status_course instead of Seq Scan OR EXISTS)
    WITH chosen AS (
        SELECT e.id, e.student_id, e.course_id
        FROM public.enrollments e
        WHERE e.id = ANY (v_ids)
    ),
    pairs AS (
        SELECT DISTINCT c.student_id, c.course_id FROM chosen c
    ),
    related AS (
        SELECT c.id FROM chosen c
        UNION
        SELECT e.id
        FROM public.enrollments e
        JOIN pairs p ON p.student_id = e.student_id AND p.course_id = e.course_id
    )
    SELECT array_agg(r.id ORDER BY r.id) INTO v_related_ids
    FROM related r;

    IF v_related_ids IS NULL THEN
        RAISE EXCEPTION 'Some enrollments were not found: deleted meanwhile, or not yours to change'
            USING ERRCODE = 'P0002';
    END IF;

    -- Lock all target + sibling rows in deterministic id order (PK index scan, deadlock-free)
    PERFORM e.id
    FROM public.enrollments e
    WHERE e.id = ANY (v_related_ids)
    ORDER BY e.id
    FOR UPDATE OF e;

    -- Every chosen row must exist and be visible to the caller (RLS)
    IF (SELECT count(*) FROM public.enrollments WHERE id = ANY (v_ids)) < cardinality(v_ids) THEN
        RAISE EXCEPTION 'Some enrollments were not found: deleted meanwhile, or not yours to change'
            USING ERRCODE = 'P0002';
    END IF;

    -- Rows written: chosen ones, plus for a withdrawal every sibling row on the same course
    IF p_status = 'withdrawn' THEN
        v_update_ids := v_related_ids;
    ELSE
        v_update_ids := v_ids;
    END IF;

    -- As they were, for Undo
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', e.id, 'status', e.status,
        'confirmed_date', e.confirmed_date, 'confirmed_at', e.confirmed_at,
        'invited_date', e.invited_date, 'invited_dates', e.invited_dates, 'invited_at', e.invited_at,
        'completed_date', e.completed_date, 'completed_at', e.completed_at
    )), '[]'::jsonb) INTO v_previous
    FROM public.enrollments e
    WHERE e.id = ANY (v_update_ids);

    -- Precompute multi-day session end dates once per distinct (course_id, confirmed_date)
    -- via LEFT JOIN invite_dates instead of calling session_last_day() per row.
    WITH session_ends AS (
        SELECT
            d.course_id,
            d.confirmed_date,
            GREATEST(
                d.confirmed_date,
                COALESCE(
                    (
                        SELECT MAX((elem->>'date')::date)
                        FROM jsonb_array_elements(
                            CASE WHEN jsonb_typeof(idt.days) = 'array' THEN idt.days ELSE '[]'::jsonb END
                        ) AS elem
                        WHERE elem ? 'date'
                          AND (elem->>'date') ~ '^\d{4}-\d{2}-\d{2}$'
                    ),
                    d.confirmed_date
                )
            ) AS last_day
        FROM (
            SELECT DISTINCT e0.course_id, e0.confirmed_date
            FROM public.enrollments e0
            WHERE p_status = 'completed'
              AND e0.id = ANY (v_update_ids)
              AND e0.confirmed_date IS NOT NULL
        ) d
        LEFT JOIN public.invite_dates idt
          ON idt.course_id = d.course_id
         AND idt.invite_date = d.confirmed_date
    ),
    target_rows AS (
        SELECT e1.id, se.last_day
        FROM public.enrollments e1
        LEFT JOIN session_ends se
          ON se.course_id = e1.course_id
         AND se.confirmed_date = e1.confirmed_date
        WHERE e1.id = ANY (v_update_ids)
    ),
    changed AS (
        UPDATE public.enrollments e SET
            status = p_status,
            confirmed_date = CASE
                WHEN p_status IN ('requested', 'rejected') THEN NULL
                WHEN p_status = 'confirmed' AND p_confirmed_date IS NOT NULL THEN p_confirmed_date
                ELSE e.confirmed_date END,
            invited_date = CASE
                WHEN p_status IN ('requested', 'rejected') THEN NULL
                WHEN p_status = 'invited' AND p_invited_date IS NOT NULL THEN p_invited_date
                ELSE e.invited_date END,
            invited_dates = CASE WHEN p_status IN ('requested', 'rejected') THEN NULL ELSE e.invited_dates END,
            invited_at = CASE WHEN p_status IN ('requested', 'rejected') THEN NULL ELSE e.invited_at END,
            confirmed_at = CASE
                WHEN p_status = 'confirmed' THEN v_now
                WHEN p_status = 'completed' THEN COALESCE(e.confirmed_at, v_now)
                ELSE NULL END,
            completed_date = CASE
                WHEN p_status = 'completed' THEN
                    CASE
                        WHEN e.confirmed_date IS NOT NULL THEN COALESCE(tr.last_day, e.confirmed_date)
                        ELSE p_today
                    END
                ELSE NULL END,
            completed_at = CASE WHEN p_status = 'completed' THEN v_now ELSE NULL END,
            updated_at = v_now
        FROM target_rows tr
        WHERE e.id = tr.id
        RETURNING e.id, e.status, e.confirmed_date, e.confirmed_at, e.invited_date, e.invited_dates,
                  e.invited_at, e.completed_date, e.completed_at, e.updated_at
    )
    SELECT COALESCE(jsonb_agg(to_jsonb(changed)), '[]'::jsonb) INTO v_updated FROM changed;

    -- Completing removes the student's still-"requested" duplicates on the same course (PK index scan)
    IF p_status = 'completed' THEN
        WITH removed AS (
            DELETE FROM public.enrollments e
            WHERE e.id = ANY (v_related_ids)
              AND e.status = 'requested'
              AND NOT (e.id = ANY (v_ids))
            RETURNING e.*
        )
        SELECT COALESCE(jsonb_agg(to_jsonb(removed)), '[]'::jsonb) INTO v_removed FROM removed;
    END IF;

    RETURN jsonb_build_object('previous', v_previous, 'updated', v_updated, 'removed', v_removed);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.change_enrollment_status(UUID[], TEXT, DATE, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.change_enrollment_status(UUID[], TEXT, DATE, DATE, DATE) TO authenticated;

-- ------------------------------------------------------------
-- 3. Set-based RPC: get_outreach_contacts(p_list_id)
--    Replaces 3xN SECURITY DEFINER calls on outreach_contacts_view
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_outreach_contacts(p_list_id UUID)
RETURNS TABLE (
    id                 UUID,
    list_id            UUID,
    first_name         TEXT,
    last_name          TEXT,
    email              TEXT,
    phone              TEXT,
    external_ref       TEXT,
    notes              TEXT,
    status             TEXT,
    is_working         BOOLEAN,
    started_month      TEXT,
    field_of_work      TEXT,
    employment_type    TEXT,
    last_invited_at    TIMESTAMPTZ,
    last_responded_at  TIMESTAMPTZ,
    called_no_answer_at TIMESTAMPTZ,
    call_attempts      INT,
    created_at         TIMESTAMPTZ,
    in_crm             BOOLEAN,
    crm_outcome_status TEXT,
    crm_is_working     BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NOT public.can_manage_outreach() THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    WITH list_contacts AS (
        SELECT
            c.*,
            CASE
                WHEN c.email IS NOT NULL AND btrim(c.email) <> '' THEN lower(trim(c.email))
                ELSE NULL
            END AS email_norm
        FROM public.outreach_contacts c
        WHERE c.list_id = p_list_id
    ),
    distinct_emails AS (
        SELECT DISTINCT lc.email_norm
        FROM list_contacts lc
        WHERE lc.email_norm IS NOT NULL
    ),
    matched_students AS (
        SELECT s.id AS student_id, lower(trim(s.email)) AS email_norm
        FROM public.students s
        JOIN distinct_emails de ON lower(trim(s.email)) = de.email_norm
    ),
    crm_emails AS (
        SELECT DISTINCT ms.email_norm FROM matched_students ms
    ),
    crm_outcomes AS (
        SELECT DISTINCT ON (ms.email_norm)
            ms.email_norm,
            es.status AS crm_outcome_status
        FROM matched_students ms
        JOIN public.employment_status es ON es.student_id = ms.student_id
        ORDER BY
            ms.email_norm,
            (es.status = 'responded') DESC,
            es.last_responded_at DESC NULLS LAST,
            es.last_invited_at DESC NULLS LAST,
            es.id DESC
    ),
    crm_working AS (
        SELECT DISTINCT ON (ms.email_norm)
            ms.email_norm,
            es.is_working AS crm_is_working
        FROM matched_students ms
        JOIN public.employment_status es ON es.student_id = ms.student_id
        WHERE es.status = 'responded'
        ORDER BY
            ms.email_norm,
            es.last_responded_at DESC NULLS LAST,
            es.last_invited_at DESC NULLS LAST,
            es.id DESC
    )
    SELECT
        lc.id,
        lc.list_id,
        lc.first_name,
        lc.last_name,
        COALESCE(lc.email, '') AS email,
        lc.phone,
        lc.external_ref,
        lc.notes,
        lc.status,
        lc.is_working,
        lc.started_month,
        lc.field_of_work,
        lc.employment_type,
        lc.last_invited_at,
        lc.last_responded_at,
        lc.called_no_answer_at,
        COALESCE(lc.call_attempts, 0) AS call_attempts,
        lc.created_at,
        (ce.email_norm IS NOT NULL) AS in_crm,
        co.crm_outcome_status,
        cw.crm_is_working
    FROM list_contacts lc
    LEFT JOIN crm_emails ce ON ce.email_norm = lc.email_norm
    LEFT JOIN crm_outcomes co ON co.email_norm = lc.email_norm
    LEFT JOIN crm_working cw ON cw.email_norm = lc.email_norm
    ORDER BY lc.created_at DESC, lc.id ASC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_outreach_contacts(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_outreach_contacts(UUID) TO authenticated;

-- ------------------------------------------------------------
-- 4. get_outcome_graduates(): aggregate before join + deterministic ORDER BY
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_outcome_graduates();

CREATE FUNCTION public.get_outcome_graduates()
RETURNS TABLE (
    student_id             UUID,
    first_name             TEXT,
    last_name              TEXT,
    email                  TEXT,
    phone                  TEXT,
    courses                TEXT[],
    is_working             BOOLEAN,
    started_month          TEXT,
    field_of_work          TEXT,
    employment_type        TEXT,
    status_updated_at      TIMESTAMPTZ,
    tracking_status        TEXT,
    last_sent_at           TIMESTAMPTZ,
    called_no_answer_at    TIMESTAMPTZ,
    last_completed_date    DATE,
    course_completed_dates JSONB,
    call_attempts          INT,
    notes                  TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
    WITH per_course AS (
        SELECT
            e.student_id,
            COALESCE(c.name, 'Unknown') AS course_name,
            MAX(COALESCE(
                e.completed_date,
                e.confirmed_date,
                (e.completed_at AT TIME ZONE 'Europe/Dublin')::date,
                e.invited_date,
                (e.created_at AT TIME ZONE 'Europe/Dublin')::date
            )) AS completed_date
        FROM public.enrollments e
        LEFT JOIN public.courses c ON c.id = e.course_id
        WHERE e.status = 'completed'
        GROUP BY e.student_id, COALESCE(c.name, 'Unknown')
    ),
    per_student AS (
        SELECT
            pc.student_id,
            array_agg(pc.course_name ORDER BY pc.course_name) AS courses,
            MAX(pc.completed_date) AS last_completed_date,
            jsonb_object_agg(pc.course_name, pc.completed_date) AS course_completed_dates
        FROM per_course pc
        GROUP BY pc.student_id
    )
    SELECT
        s.id,
        COALESCE(s.first_name, ''),
        COALESCE(s.last_name, ''),
        COALESCE(s.email, ''),
        NULLIF(TRIM(s.phone), ''),
        ps.courses,
        es.is_working,
        es.started_month,
        es.field_of_work,
        es.employment_type,
        es.last_responded_at,
        CASE WHEN es.id IS NULL THEN 'not_contacted' ELSE es.status END,
        es.last_invited_at,
        es.called_no_answer_at,
        ps.last_completed_date,
        ps.course_completed_dates,
        COALESCE(es.call_attempts, 0),
        es.notes
    FROM per_student ps
    JOIN public.students s ON s.id = ps.student_id
    LEFT JOIN public.employment_status es ON es.student_id = s.id
    ORDER BY lower(COALESCE(s.last_name, '')) ASC, lower(COALESCE(s.first_name, '')) ASC, s.id ASC;
$$;

REVOKE EXECUTE ON FUNCTION public.get_outcome_graduates() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_outcome_graduates() TO authenticated;

-- ------------------------------------------------------------
-- 5. get_admin_students_page(): dynamic SQL + pg_trgm + B-tree streaming
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_admin_students_page(
    p_search        TEXT    DEFAULT '',
    p_course_id     UUID    DEFAULT NULL,
    p_status        TEXT    DEFAULT NULL,
    p_no_courses    BOOLEAN DEFAULT FALSE,
    p_sort_key      TEXT    DEFAULT 'created_at',
    p_sort_dir      TEXT    DEFAULT 'desc',
    p_limit         INT     DEFAULT 30,
    p_offset        INT     DEFAULT 0,
    p_missing_field TEXT    DEFAULT NULL,
    p_has_flags     BOOLEAN DEFAULT NULL
)
RETURNS TABLE (
    id          UUID,
    first_name  TEXT,
    last_name   TEXT,
    email       TEXT,
    phone       TEXT,
    address     TEXT,
    eircode     TEXT,
    dob         DATE,
    created_at  TIMESTAMPTZ,
    total_count BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clean_search  TEXT    := NULLIF(btrim(COALESCE(p_search, '')), '');
    v_status        TEXT    := NULLIF(NULLIF(lower(btrim(COALESCE(p_status, ''))), ''), 'all');
    v_no_courses    BOOLEAN := COALESCE(p_no_courses, FALSE);
    v_sort_key      TEXT    := lower(btrim(COALESCE(p_sort_key, 'created_at')));
    v_sort_dir      TEXT    := CASE WHEN lower(btrim(COALESCE(p_sort_dir, 'desc'))) = 'asc' THEN 'ASC' ELSE 'DESC' END;
    v_limit         INT     := LEAST(500, GREATEST(1, COALESCE(p_limit, 30)));
    v_offset        INT     := GREATEST(0, COALESCE(p_offset, 0));
    v_missing_field TEXT    := NULLIF(lower(btrim(COALESCE(p_missing_field, ''))), '');
    v_where_parts   TEXT[]  := ARRAY['TRUE'];
    v_where_sql     TEXT;
    v_order_sql     TEXT;
    v_total_count   BIGINT  := NULL;
    v_raw_term      TEXT;
    v_esc_term      TEXT;
    v_esc_eircode   TEXT;
    v_digits        TEXT;
    v_term_cond     TEXT;
    v_sql           TEXT;
BEGIN
    IF NOT public.is_app_admin() THEN
        RAISE EXCEPTION 'Only admins can list students' USING ERRCODE = '42501';
    END IF;

    -- Build indexable trigram predicates directly on students.search_text / phone_digits
    IF v_clean_search IS NOT NULL THEN
        FOR v_raw_term IN
            SELECT btrim(t)
            FROM regexp_split_to_table(v_clean_search, '\s+') AS t
            WHERE length(btrim(t)) > 0
        LOOP
            v_esc_term := replace(replace(replace(lower(v_raw_term), '\', '\\'), '%', '\%'), '_', '\_');
            v_esc_eircode := replace(replace(replace(lower(replace(v_raw_term, ' ', '')), '\', '\\'), '%', '\%'), '_', '\_');
            v_digits := regexp_replace(v_raw_term, '\D', '', 'g');

            v_term_cond := format('s.search_text LIKE %L ESCAPE ''\''', '%' || v_esc_term || '%');

            IF v_esc_eircode <> v_esc_term THEN
                v_term_cond := v_term_cond || format(' OR s.search_text LIKE %L ESCAPE ''\''', '%' || v_esc_eircode || '%');
            END IF;

            IF v_raw_term ~ '^[0-9+().-]+$' AND length(v_digits) >= 3 THEN
                v_term_cond := v_term_cond || format(' OR s.phone_digits LIKE %L', '%' || v_digits || '%');
                IF v_digits LIKE '0%' AND length(v_digits) >= 4 THEN
                    v_term_cond := v_term_cond || format(' OR s.phone_digits LIKE %L', '%' || substr(v_digits, 2) || '%');
                END IF;
            END IF;

            v_where_parts := array_append(v_where_parts, '(' || v_term_cond || ')');
        END LOOP;
    END IF;

    IF v_no_courses THEN
        v_where_parts := array_append(
            v_where_parts,
            'NOT EXISTS (SELECT 1 FROM public.enrollments e WHERE e.student_id = s.id)'
        );
    ELSIF p_course_id IS NOT NULL AND v_status IS NOT NULL THEN
        v_where_parts := array_append(
            v_where_parts,
            'EXISTS (SELECT 1 FROM public.enrollments e WHERE e.student_id = s.id AND e.course_id = $1 AND e.status = $2)'
        );
    ELSIF p_course_id IS NOT NULL THEN
        v_where_parts := array_append(
            v_where_parts,
            'EXISTS (SELECT 1 FROM public.enrollments e WHERE e.student_id = s.id AND e.course_id = $1)'
        );
    ELSIF v_status IS NOT NULL THEN
        v_where_parts := array_append(
            v_where_parts,
            'EXISTS (SELECT 1 FROM public.enrollments e WHERE e.student_id = s.id AND e.status = $2)'
        );
    END IF;

    IF v_missing_field = 'email' THEN
        v_where_parts := array_append(v_where_parts, 'NULLIF(btrim(COALESCE(s.email, '''')), '''') IS NULL');
    ELSIF v_missing_field = 'phone' THEN
        v_where_parts := array_append(v_where_parts, 'NULLIF(btrim(COALESCE(s.phone, '''')), '''') IS NULL');
    ELSIF v_missing_field = 'eircode' THEN
        v_where_parts := array_append(v_where_parts, 'NULLIF(btrim(COALESCE(s.eircode, '''')), '''') IS NULL');
    ELSIF v_missing_field = 'dob' THEN
        v_where_parts := array_append(v_where_parts, 's.dob IS NULL');
    END IF;

    IF p_has_flags IS TRUE THEN
        v_where_parts := array_append(v_where_parts, 'EXISTS (SELECT 1 FROM public.student_flags sf WHERE sf.student_id = s.id)');
    ELSIF p_has_flags IS FALSE THEN
        v_where_parts := array_append(v_where_parts, 'NOT EXISTS (SELECT 1 FROM public.student_flags sf WHERE sf.student_id = s.id)');
    END IF;

    v_where_sql := array_to_string(v_where_parts, ' AND ');

    -- Compute total_count once on page 0 (avoids full-result window buffering on subsequent infinite-scroll pages)
    IF v_offset = 0 THEN
        EXECUTE format('SELECT COUNT(*)::BIGINT FROM public.students s WHERE %s', v_where_sql)
            INTO v_total_count
            USING p_course_id, v_status;
    END IF;

    -- Direct ORDER BY unlocks B-tree streaming (idx_students_created_at_id) for the default sort
    IF v_sort_key = 'courses' THEN
        v_sql := format($q$
            WITH filtered AS (
                SELECT s.id, s.first_name, s.last_name, s.email, s.phone, s.address, s.eircode, s.dob, s.created_at
                FROM public.students s
                WHERE %s
            ),
            enrollment_counts AS (
                SELECT e.student_id, COUNT(*)::INT AS course_count
                FROM public.enrollments e
                WHERE e.student_id IN (SELECT f.id FROM filtered f)
                GROUP BY e.student_id
            )
            SELECT
                f.id, f.first_name, f.last_name, f.email, f.phone, f.address, f.eircode, f.dob, f.created_at,
                $3::BIGINT AS total_count
            FROM filtered f
            LEFT JOIN enrollment_counts ec ON ec.student_id = f.id
            ORDER BY COALESCE(ec.course_count, 0) %s NULLS LAST, f.created_at DESC NULLS LAST, f.id ASC
            LIMIT $4 OFFSET $5
        $q$, v_where_sql, v_sort_dir);
    ELSE
        IF v_sort_key = 'name' THEN
            v_order_sql := format(
                'lower(btrim(COALESCE(s.first_name, '''') || '' '' || COALESCE(s.last_name, ''''))) %s NULLS LAST, s.created_at DESC NULLS LAST, s.id ASC',
                v_sort_dir
            );
        ELSIF v_sort_key = 'phone' THEN
            v_order_sql := format(
                '(NULLIF(btrim(s.phone), '''') IS NULL) ASC, lower(NULLIF(btrim(s.phone), '''')) %s NULLS LAST, s.created_at DESC NULLS LAST, s.id ASC',
                v_sort_dir
            );
        ELSIF v_sort_key = 'eircode' THEN
            v_order_sql := format(
                '(NULLIF(btrim(s.eircode), '''') IS NULL) ASC, lower(NULLIF(btrim(s.eircode), '''')) %s NULLS LAST, s.created_at DESC NULLS LAST, s.id ASC',
                v_sort_dir
            );
        ELSIF v_sort_dir = 'ASC' THEN
            v_order_sql := 's.created_at ASC NULLS LAST, s.id ASC';
        ELSE
            v_order_sql := 's.created_at DESC NULLS LAST, s.id ASC';
        END IF;

        v_sql := format($q$
            SELECT
                s.id, s.first_name, s.last_name, s.email, s.phone, s.address, s.eircode, s.dob, s.created_at,
                $3::BIGINT AS total_count
            FROM public.students s
            WHERE %s
            ORDER BY %s
            LIMIT $4 OFFSET $5
        $q$, v_where_sql, v_order_sql);
    END IF;

    RETURN QUERY EXECUTE v_sql USING p_course_id, v_status, v_total_count, v_limit, v_offset;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_admin_students_page(TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, INT, INT, TEXT, BOOLEAN)
    FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_students_page(TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, INT, INT, TEXT, BOOLEAN)
    TO authenticated;

-- ------------------------------------------------------------
-- 6. get_course_enrollment_counts(): STABLE + COUNT(*) Index-Only Scan
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_course_enrollment_counts()
RETURNS TABLE (
    course_id UUID,
    total     BIGINT,
    requested BIGINT,
    invited   BIGINT,
    confirmed BIGINT,
    completed BIGINT,
    withdrawn BIGINT,
    rejected  BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF (SELECT auth.role()) != 'authenticated' THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;

    RETURN QUERY
    SELECT
        e.course_id,
        COUNT(*)::BIGINT AS total,
        COUNT(*) FILTER (WHERE e.status = 'requested')::BIGINT AS requested,
        COUNT(*) FILTER (WHERE e.status = 'invited')::BIGINT AS invited,
        COUNT(*) FILTER (WHERE e.status = 'confirmed')::BIGINT AS confirmed,
        COUNT(*) FILTER (WHERE e.status = 'completed')::BIGINT AS completed,
        COUNT(*) FILTER (WHERE e.status = 'withdrawn')::BIGINT AS withdrawn,
        COUNT(*) FILTER (WHERE e.status = 'rejected')::BIGINT AS rejected
    FROM public.enrollments e
    GROUP BY e.course_id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_course_enrollment_counts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_course_enrollment_counts() TO authenticated;

-- ------------------------------------------------------------
-- 7. Viewer RPCs: STABLE + single-pass & paginate-before-join
-- ------------------------------------------------------------

-- 7.1 get_viewer_courses()
CREATE OR REPLACE FUNCTION public.get_viewer_courses()
RETURNS TABLE (
    id                     UUID,
    name                   TEXT,
    created_at             TIMESTAMPTZ,
    archived_at            TIMESTAMPTZ,
    total_count            BIGINT,
    requested_count        BIGINT,
    invited_count          BIGINT,
    confirmed_count        BIGINT,
    completed_count        BIGINT,
    rejected_count         BIGINT,
    pending_approval_count BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF (SELECT auth.role()) != 'authenticated' THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;

    RETURN QUERY
    WITH counts AS (
        SELECT
            e.course_id,
            COUNT(*)::BIGINT AS total_count,
            COUNT(*) FILTER (WHERE e.status = 'requested')::BIGINT AS requested_count,
            COUNT(*) FILTER (WHERE e.status = 'invited')::BIGINT AS invited_count,
            COUNT(*) FILTER (WHERE e.status = 'confirmed')::BIGINT AS confirmed_count,
            COUNT(*) FILTER (WHERE e.status = 'completed')::BIGINT AS completed_count,
            COUNT(*) FILTER (WHERE e.status = 'rejected')::BIGINT AS rejected_count,
            COUNT(*) FILTER (WHERE e.completion_request_status = 'pending')::BIGINT AS pending_approval_count
        FROM public.enrollments e
        GROUP BY e.course_id
    )
    SELECT
        c.id,
        c.name,
        c.created_at,
        c.archived_at,
        COALESCE(ct.total_count, 0),
        COALESCE(ct.requested_count, 0),
        COALESCE(ct.invited_count, 0),
        COALESCE(ct.confirmed_count, 0),
        COALESCE(ct.completed_count, 0),
        COALESCE(ct.rejected_count, 0),
        COALESCE(ct.pending_approval_count, 0)
    FROM public.courses c
    LEFT JOIN counts ct ON ct.course_id = c.id
    ORDER BY (c.archived_at IS NOT NULL) ASC, c.name ASC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_viewer_courses() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_viewer_courses() TO authenticated;

-- 7.2 get_viewer_upcoming_courses(): single pass over future active rows
CREATE OR REPLACE FUNCTION public.get_viewer_upcoming_courses()
RETURNS TABLE (
    course_id          UUID,
    course_name        TEXT,
    course_date        DATE,
    confirmed_count    BIGINT,
    pending_count      BIGINT,
    completed_count    BIGINT,
    total_active_count BIGINT,
    max_capacity       INT,
    is_full            BOOLEAN,
    start_time         TEXT,
    end_time           TEXT,
    location           TEXT,
    days               JSONB
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF (SELECT auth.role()) != 'authenticated' THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;

    RETURN QUERY
    WITH qualifying AS (
        SELECT
            e.course_id,
            c.name AS course_name,
            c.max_capacity,
            e.status,
            e.invited_date,
            e.invited_dates,
            e.confirmed_date,
            e.completed_date
        FROM public.enrollments e
        JOIN public.courses c
          ON c.id = e.course_id
         AND c.archived_at IS NULL
        WHERE (
            e.status = 'confirmed'
            AND COALESCE(e.confirmed_date, e.invited_date) >= CURRENT_DATE
        ) OR (
            e.status = 'invited'
            AND (e.invited_at IS NULL OR e.invited_at + make_interval(days => COALESCE(e.response_days, 7)) >= now())
            AND (
                e.invited_date >= CURRENT_DATE
                OR (e.invited_dates IS NOT NULL AND EXISTS (
                    SELECT 1 FROM unnest(e.invited_dates) AS u(dt) WHERE u.dt >= CURRENT_DATE
                ))
            )
        ) OR (
            e.status = 'completed'
            AND (e.confirmed_date >= CURRENT_DATE OR e.completed_date >= CURRENT_DATE)
        )
    ),
    expanded AS (
        SELECT
            q.course_id,
            q.course_name,
            q.max_capacity,
            d.course_date,
            q.status,
            (q.status IN ('confirmed', 'completed') AND q.confirmed_date = d.course_date) AS is_booked
        FROM qualifying q
        CROSS JOIN LATERAL (
            SELECT DISTINCT dt AS course_date
            FROM (
                SELECT COALESCE(q.confirmed_date, q.invited_date) AS dt WHERE q.status = 'confirmed'
                UNION ALL
                SELECT q.invited_date AS dt WHERE q.status = 'invited' AND q.invited_date IS NOT NULL
                UNION ALL
                SELECT u.dt FROM unnest(q.invited_dates) AS u(dt) WHERE q.status = 'invited' AND q.invited_dates IS NOT NULL
                UNION ALL
                SELECT q.confirmed_date AS dt WHERE q.status = 'completed' AND q.confirmed_date IS NOT NULL
                UNION ALL
                SELECT q.completed_date AS dt WHERE q.status = 'completed' AND q.completed_date IS NOT NULL
            ) raw_dates
            WHERE dt >= CURRENT_DATE
        ) d
    ),
    counts AS (
        SELECT
            ex.course_id,
            ex.course_name,
            ex.max_capacity,
            ex.course_date,
            COUNT(*) FILTER (WHERE ex.status = 'confirmed')::BIGINT AS confirmed_count,
            COUNT(*) FILTER (WHERE ex.status = 'invited')::BIGINT AS pending_count,
            COUNT(*) FILTER (WHERE ex.status = 'completed')::BIGINT AS completed_count,
            COUNT(*) FILTER (WHERE ex.is_booked)::BIGINT AS booked_count
        FROM expanded ex
        GROUP BY ex.course_id, ex.course_name, ex.max_capacity, ex.course_date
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
      ON idt.course_id = ct.course_id
     AND idt.invite_date = ct.course_date
    ORDER BY ct.course_date ASC, ct.course_name ASC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_viewer_upcoming_courses() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_viewer_upcoming_courses() TO authenticated;

-- 7.3 get_viewer_course_roster(): STABLE + skip queue window when not needed + pg_trgm search_text
CREATE OR REPLACE FUNCTION public.get_viewer_course_roster(
    p_course_id UUID,
    p_status    TEXT DEFAULT NULL,
    p_search    TEXT DEFAULT NULL
)
RETURNS TABLE (
    enrollment_id               UUID,
    student_id                  UUID,
    first_name                  TEXT,
    last_name                   TEXT,
    email                       TEXT,
    phone                       TEXT,
    status                      TEXT,
    course_variant              TEXT,
    notes                       TEXT,
    is_priority                 BOOLEAN,
    queue_position              INTEGER,
    invited_date                DATE,
    invited_at                  TIMESTAMPTZ,
    confirmed_date              DATE,
    confirmed_at                TIMESTAMPTZ,
    completed_date              DATE,
    completed_at                TIMESTAMPTZ,
    pending_completion_date     DATE,
    completion_request_status   TEXT,
    completion_requested_at     TIMESTAMPTZ,
    completion_requested_by     TEXT,
    completion_rejection_reason TEXT,
    created_at                  TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_status         TEXT := NULLIF(NULLIF(lower(btrim(COALESCE(p_status, ''))), ''), 'all');
    v_escaped_search TEXT;
    v_need_queue     BOOLEAN;
BEGIN
    IF (SELECT auth.role()) != 'authenticated' THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;

    IF p_search IS NOT NULL AND btrim(p_search) <> '' THEN
        v_escaped_search := replace(replace(replace(lower(btrim(p_search)), '\', '\\'), '%', '\%'), '_', '\_');
    END IF;

    v_need_queue := (v_status IS NULL OR v_status = 'requested');

    RETURN QUERY
    WITH course_info AS (
        SELECT c.name AS course_name
        FROM public.courses c
        WHERE c.id = p_course_id
    ),
    queue_positions AS (
        SELECT
            q.id AS q_enrollment_id,
            ROW_NUMBER() OVER (
                PARTITION BY q.course_id, public.course_variant_key(ci.course_name, q.course_variant)
                ORDER BY COALESCE(q.is_priority, FALSE) DESC, q.created_at ASC, q.id ASC
            )::INTEGER AS q_pos
        FROM public.enrollments q
        LEFT JOIN course_info ci ON TRUE
        WHERE v_need_queue
          AND q.course_id = p_course_id
          AND q.status = 'requested'
    )
    SELECT
        e.id AS enrollment_id,
        s.id AS student_id,
        s.first_name,
        s.last_name,
        s.email,
        s.phone,
        e.status,
        e.course_variant,
        e.notes,
        e.is_priority,
        qp.q_pos AS queue_position,
        e.invited_date,
        e.invited_at,
        e.confirmed_date,
        e.confirmed_at,
        e.completed_date,
        e.completed_at,
        e.pending_completion_date,
        COALESCE(e.completion_request_status, 'none') AS completion_request_status,
        e.completion_requested_at,
        e.completion_requested_by,
        e.completion_rejection_reason,
        e.created_at
    FROM public.enrollments e
    JOIN public.students s ON s.id = e.student_id
    LEFT JOIN queue_positions qp ON qp.q_enrollment_id = e.id
    WHERE e.course_id = p_course_id
      AND (v_status IS NULL OR e.status = v_status)
      AND (v_escaped_search IS NULL OR s.search_text LIKE '%' || v_escaped_search || '%' ESCAPE '\')
    ORDER BY
        CASE
            WHEN e.completion_request_status = 'pending' THEN 0
            WHEN e.status = 'confirmed' THEN 1
            WHEN e.status = 'invited' THEN 2
            WHEN e.status = 'requested' THEN 3
            WHEN e.status = 'completed' THEN 4
            ELSE 5
        END,
        COALESCE(e.is_priority, FALSE) DESC,
        e.created_at ASC,
        s.last_name ASC,
        s.first_name ASC,
        e.id ASC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_viewer_course_roster(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_viewer_course_roster(UUID, TEXT, TEXT) TO authenticated;

-- 7.4 get_viewer_students_directory(): STABLE + pg_trgm + paginate before aggregation
CREATE OR REPLACE FUNCTION public.get_viewer_students_directory(
    p_search        TEXT    DEFAULT NULL,
    p_course_id     UUID    DEFAULT NULL,
    p_status        TEXT    DEFAULT NULL,
    p_priority_only BOOLEAN DEFAULT FALSE,
    p_sort_by       TEXT    DEFAULT 'date_desc',
    p_limit         INT     DEFAULT 50,
    p_offset        INT     DEFAULT 0
)
RETURNS TABLE (
    student_id             UUID,
    first_name             TEXT,
    last_name              TEXT,
    email                  TEXT,
    phone                  TEXT,
    address                TEXT,
    eircode                TEXT,
    dob                    DATE,
    created_at             TIMESTAMPTZ,
    primary_course_name    TEXT,
    primary_course_id      UUID,
    primary_status         TEXT,
    primary_course_variant TEXT,
    primary_queue_position INT,
    is_priority            BOOLEAN,
    total_enrollments      INT,
    notes_count            INT,
    total_count            BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clean_search TEXT    := NULLIF(btrim(COALESCE(p_search, '')), '');
    v_status       TEXT    := NULLIF(NULLIF(lower(btrim(COALESCE(p_status, ''))), ''), 'all');
    v_sort_by      TEXT    := lower(btrim(COALESCE(p_sort_by, 'date_desc')));
    v_limit        INT     := LEAST(200, GREATEST(1, COALESCE(p_limit, 50)));
    v_offset       INT     := GREATEST(0, COALESCE(p_offset, 0));
    v_where_parts  TEXT[]  := ARRAY['TRUE'];
    v_where_sql    TEXT;
    v_order_sql    TEXT;
    v_total_count  BIGINT;
    v_raw_term     TEXT;
    v_esc_term     TEXT;
    v_esc_eircode  TEXT;
    v_digits       TEXT;
    v_term_cond    TEXT;
    v_enr_parts    TEXT[];
    v_sql          TEXT;
BEGIN
    IF (SELECT auth.role()) != 'authenticated' THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;

    IF v_clean_search IS NOT NULL THEN
        FOR v_raw_term IN
            SELECT btrim(t)
            FROM regexp_split_to_table(v_clean_search, '\s+') AS t
            WHERE length(btrim(t)) > 0
        LOOP
            v_esc_term := replace(replace(replace(lower(v_raw_term), '\', '\\'), '%', '\%'), '_', '\_');
            v_esc_eircode := replace(replace(replace(lower(replace(v_raw_term, ' ', '')), '\', '\\'), '%', '\%'), '_', '\_');
            v_digits := regexp_replace(v_raw_term, '\D', '', 'g');

            v_term_cond := format('s.search_text LIKE %L ESCAPE ''\''', '%' || v_esc_term || '%');
            IF v_esc_eircode <> v_esc_term THEN
                v_term_cond := v_term_cond || format(' OR s.search_text LIKE %L ESCAPE ''\''', '%' || v_esc_eircode || '%');
            END IF;
            IF length(v_digits) >= 2 THEN
                v_term_cond := v_term_cond || format(' OR s.phone_digits LIKE %L', '%' || v_digits || '%');
                IF v_digits LIKE '0%' AND length(v_digits) >= 3 THEN
                    v_term_cond := v_term_cond || format(' OR s.phone_digits LIKE %L', '%' || substr(v_digits, 2) || '%');
                END IF;
            END IF;

            v_where_parts := array_append(v_where_parts, '(' || v_term_cond || ')');
        END LOOP;
    END IF;

    IF p_course_id IS NOT NULL OR v_status IS NOT NULL OR COALESCE(p_priority_only, FALSE) THEN
        v_enr_parts := ARRAY['fe.student_id = s.id'];
        IF p_course_id IS NOT NULL THEN
            v_enr_parts := array_append(v_enr_parts, 'fe.course_id = $1');
        END IF;
        IF v_status IS NOT NULL THEN
            v_enr_parts := array_append(v_enr_parts, 'fe.status = $2');
        END IF;
        IF COALESCE(p_priority_only, FALSE) THEN
            v_enr_parts := array_append(v_enr_parts, 'fe.is_priority = TRUE');
        END IF;
        v_where_parts := array_append(
            v_where_parts,
            'EXISTS (SELECT 1 FROM public.enrollments fe WHERE ' || array_to_string(v_enr_parts, ' AND ') || ')'
        );
    END IF;

    v_where_sql := array_to_string(v_where_parts, ' AND ');

    -- Fast path: paginate students BEFORE computing primary_enrollments / stats / queue positions
    IF v_sort_by <> 'queue' THEN
        EXECUTE format('SELECT COUNT(*)::BIGINT FROM public.students s WHERE %s', v_where_sql)
            INTO v_total_count
            USING p_course_id, v_status;

        IF v_sort_by = 'date_asc' THEN
            v_order_sql := 's.created_at ASC NULLS LAST, s.last_name ASC NULLS LAST, s.first_name ASC NULLS LAST, s.id ASC';
        ELSIF v_sort_by = 'name_asc' THEN
            v_order_sql := 'COALESCE(s.last_name, '''') ASC, COALESCE(s.first_name, '''') ASC, s.id ASC';
        ELSE
            v_order_sql := 's.created_at DESC NULLS LAST, s.last_name ASC NULLS LAST, s.first_name ASC NULLS LAST, s.id ASC';
        END IF;

        v_sql := format($q$
            WITH page_students AS (
                SELECT
                    s.id AS f_student_id,
                    s.first_name AS f_first_name,
                    s.last_name AS f_last_name,
                    s.email AS f_email,
                    s.phone AS f_phone,
                    s.address AS f_address,
                    s.eircode AS f_eircode,
                    s.dob AS f_dob,
                    s.created_at AS f_created_at,
                    ROW_NUMBER() OVER (ORDER BY %s) AS page_ord
                FROM public.students s
                WHERE %s
                ORDER BY %s
                LIMIT $4 OFFSET $5
            ),
            primary_enrollments AS (
                SELECT DISTINCT ON (e.student_id)
                    e.student_id AS pe_student_id,
                    e.id AS enrollment_id,
                    e.course_id,
                    c.name AS course_name,
                    e.status,
                    e.course_variant,
                    e.is_priority
                FROM public.enrollments e
                JOIN public.courses c ON c.id = e.course_id
                WHERE e.student_id IN (SELECT ps.f_student_id FROM page_students ps)
                ORDER BY
                    e.student_id,
                    CASE WHEN $1 IS NOT NULL AND e.course_id = $1 THEN 0 ELSE 1 END,
                    CASE WHEN $2 IS NOT NULL AND e.status = $2 THEN 0 ELSE 1 END,
                    CASE WHEN e.is_priority = TRUE THEN 0 ELSE 1 END,
                    CASE
                        WHEN e.completion_request_status = 'pending' THEN 0
                        WHEN e.status = 'confirmed' THEN 1
                        WHEN e.status = 'invited' THEN 2
                        WHEN e.status = 'requested' THEN 3
                        WHEN e.status = 'completed' THEN 4
                        ELSE 5
                    END,
                    e.created_at DESC,
                    e.id ASC
            ),
            needed_courses AS (
                SELECT DISTINCT pe.course_id, pe.course_name
                FROM primary_enrollments pe
                WHERE pe.status = 'requested'
            ),
            queue_positions AS (
                SELECT
                    q.id AS q_enrollment_id,
                    ROW_NUMBER() OVER (
                        PARTITION BY q.course_id, public.course_variant_key(nc.course_name, q.course_variant)
                        ORDER BY COALESCE(q.is_priority, FALSE) DESC, q.created_at ASC, q.id ASC
                    )::INT AS q_pos
                FROM public.enrollments q
                JOIN needed_courses nc ON nc.course_id = q.course_id
                WHERE q.status = 'requested'
            ),
            enrollment_stats AS (
                SELECT
                    e.student_id AS es_student_id,
                    COUNT(*)::INT AS total_enrollments,
                    COUNT(*) FILTER (WHERE e.notes IS NOT NULL AND btrim(e.notes) <> '')::INT AS enrollment_notes_count
                FROM public.enrollments e
                WHERE e.student_id IN (SELECT ps.f_student_id FROM page_students ps)
                GROUP BY e.student_id
            ),
            flag_stats AS (
                SELECT
                    sf.student_id AS fl_student_id,
                    COUNT(*)::INT AS flags_count
                FROM public.student_flags sf
                WHERE sf.student_id IN (SELECT ps.f_student_id FROM page_students ps)
                GROUP BY sf.student_id
            )
            SELECT
                ps.f_student_id AS student_id,
                ps.f_first_name AS first_name,
                ps.f_last_name AS last_name,
                ps.f_email AS email,
                ps.f_phone AS phone,
                ps.f_address AS address,
                ps.f_eircode AS eircode,
                ps.f_dob AS dob,
                ps.f_created_at AS created_at,
                pe.course_name AS primary_course_name,
                pe.course_id AS primary_course_id,
                pe.status AS primary_status,
                pe.course_variant AS primary_course_variant,
                CASE WHEN pe.status = 'requested' THEN qp.q_pos ELSE NULL END AS primary_queue_position,
                COALESCE(pe.is_priority, FALSE) AS is_priority,
                COALESCE(es.total_enrollments, 0) AS total_enrollments,
                (COALESCE(fls.flags_count, 0) + COALESCE(es.enrollment_notes_count, 0))::INT AS notes_count,
                $3::BIGINT AS total_count
            FROM page_students ps
            LEFT JOIN primary_enrollments pe ON pe.pe_student_id = ps.f_student_id
            LEFT JOIN queue_positions qp ON qp.q_enrollment_id = pe.enrollment_id
            LEFT JOIN enrollment_stats es ON es.es_student_id = ps.f_student_id
            LEFT JOIN flag_stats fls ON fls.fl_student_id = ps.f_student_id
            ORDER BY ps.page_ord ASC
        $q$, v_order_sql, v_where_sql, v_order_sql);

        RETURN QUERY EXECUTE v_sql USING p_course_id, v_status, v_total_count, v_limit, v_offset;
        RETURN;
    END IF;

    -- Queue sort path: compute queue order scoped only to matched courses, then enrich only the page
    v_sql := format($q$
        WITH filtered_students AS (
            SELECT
                s.id AS f_student_id,
                s.first_name AS f_first_name,
                s.last_name AS f_last_name,
                s.email AS f_email,
                s.phone AS f_phone,
                s.address AS f_address,
                s.eircode AS f_eircode,
                s.dob AS f_dob,
                s.created_at AS f_created_at
            FROM public.students s
            WHERE %s
        ),
        primary_enrollments AS (
            SELECT DISTINCT ON (e.student_id)
                e.student_id AS pe_student_id,
                e.id AS enrollment_id,
                e.course_id,
                c.name AS course_name,
                e.status,
                e.course_variant,
                e.is_priority
            FROM public.enrollments e
            JOIN public.courses c ON c.id = e.course_id
            WHERE e.student_id IN (SELECT fs_sub.f_student_id FROM filtered_students fs_sub)
            ORDER BY
                e.student_id,
                CASE WHEN $1 IS NOT NULL AND e.course_id = $1 THEN 0 ELSE 1 END,
                CASE WHEN $2 IS NOT NULL AND e.status = $2 THEN 0 ELSE 1 END,
                CASE WHEN e.is_priority = TRUE THEN 0 ELSE 1 END,
                CASE
                    WHEN e.completion_request_status = 'pending' THEN 0
                    WHEN e.status = 'confirmed' THEN 1
                    WHEN e.status = 'invited' THEN 2
                    WHEN e.status = 'requested' THEN 3
                    WHEN e.status = 'completed' THEN 4
                    ELSE 5
                END,
                e.created_at DESC,
                e.id ASC
        ),
        needed_courses AS (
            SELECT DISTINCT pe.course_id, pe.course_name
            FROM primary_enrollments pe
            WHERE pe.status = 'requested'
        ),
        queue_positions AS (
            SELECT
                q.id AS q_enrollment_id,
                ROW_NUMBER() OVER (
                    PARTITION BY q.course_id, public.course_variant_key(nc.course_name, q.course_variant)
                    ORDER BY COALESCE(q.is_priority, FALSE) DESC, q.created_at ASC, q.id ASC
                )::INT AS q_pos
            FROM public.enrollments q
            JOIN needed_courses nc ON nc.course_id = q.course_id
            WHERE q.status = 'requested'
        ),
        paged AS (
            SELECT
                fs.*,
                pe.course_name AS primary_course_name,
                pe.course_id AS primary_course_id,
                pe.status AS primary_status,
                pe.course_variant AS primary_course_variant,
                CASE WHEN pe.status = 'requested' THEN qp.q_pos ELSE NULL END AS primary_queue_position,
                COALESCE(pe.is_priority, FALSE) AS is_priority,
                COUNT(*) OVER()::BIGINT AS total_count,
                ROW_NUMBER() OVER (
                    ORDER BY
                        CASE WHEN COALESCE(pe.is_priority, FALSE) THEN 0 ELSE 1 END ASC,
                        CASE WHEN pe.status = 'requested' THEN 0 ELSE 1 END ASC,
                        CASE WHEN pe.status = 'requested' THEN qp.q_pos ELSE NULL END ASC NULLS LAST,
                        CASE
                            WHEN pe.status = 'confirmed' THEN 1
                            WHEN pe.status = 'invited' THEN 2
                            WHEN pe.status = 'completed' THEN 3
                            ELSE 4
                        END ASC,
                        fs.f_created_at ASC NULLS LAST,
                        fs.f_last_name ASC NULLS LAST,
                        fs.f_first_name ASC NULLS LAST,
                        fs.f_student_id ASC
                ) AS page_ord
            FROM filtered_students fs
            LEFT JOIN primary_enrollments pe ON pe.pe_student_id = fs.f_student_id
            LEFT JOIN queue_positions qp ON qp.q_enrollment_id = pe.enrollment_id
            ORDER BY page_ord ASC
            LIMIT $3 OFFSET $4
        ),
        enrollment_stats AS (
            SELECT
                e.student_id AS es_student_id,
                COUNT(*)::INT AS total_enrollments,
                COUNT(*) FILTER (WHERE e.notes IS NOT NULL AND btrim(e.notes) <> '')::INT AS enrollment_notes_count
            FROM public.enrollments e
            WHERE e.student_id IN (SELECT p.f_student_id FROM paged p)
            GROUP BY e.student_id
        ),
        flag_stats AS (
            SELECT
                sf.student_id AS fl_student_id,
                COUNT(*)::INT AS flags_count
            FROM public.student_flags sf
            WHERE sf.student_id IN (SELECT p.f_student_id FROM paged p)
            GROUP BY sf.student_id
        )
        SELECT
            p.f_student_id AS student_id,
            p.f_first_name AS first_name,
            p.f_last_name AS last_name,
            p.f_email AS email,
            p.f_phone AS phone,
            p.f_address AS address,
            p.f_eircode AS eircode,
            p.f_dob AS dob,
            p.f_created_at AS created_at,
            p.primary_course_name,
            p.primary_course_id,
            p.primary_status,
            p.primary_course_variant,
            p.primary_queue_position,
            p.is_priority,
            COALESCE(es.total_enrollments, 0) AS total_enrollments,
            (COALESCE(fls.flags_count, 0) + COALESCE(es.enrollment_notes_count, 0))::INT AS notes_count,
            p.total_count
        FROM paged p
        LEFT JOIN enrollment_stats es ON es.es_student_id = p.f_student_id
        LEFT JOIN flag_stats fls ON fls.fl_student_id = p.f_student_id
        ORDER BY p.page_ord ASC
    $q$, v_where_sql);

    RETURN QUERY EXECUTE v_sql USING p_course_id, v_status, v_limit, v_offset;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_viewer_students_directory(TEXT, UUID, TEXT, BOOLEAN, TEXT, INT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_viewer_students_directory(TEXT, UUID, TEXT, BOOLEAN, TEXT, INT, INT) TO authenticated;

-- 7.5 get_student_detail_restricted(): STABLE + single queue CTE only for requested rows
CREATE OR REPLACE FUNCTION public.get_student_detail_restricted(p_student_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_student_data     JSONB;
    v_enrollments_data JSONB;
    v_flags_data       JSONB;
BEGIN
    IF (SELECT auth.role()) != 'authenticated' THEN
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

    WITH student_enr AS (
        SELECT
            e.*,
            c.name AS course_name,
            c.archived_at AS course_archived_at
        FROM public.enrollments e
        JOIN public.courses c ON c.id = e.course_id
        WHERE e.student_id = p_student_id
    ),
    requested_courses AS (
        SELECT DISTINCT se.course_id, se.course_name
        FROM student_enr se
        WHERE se.status = 'requested'
    ),
    queue_positions AS (
        SELECT
            q.id AS enrollment_id,
            ROW_NUMBER() OVER (
                PARTITION BY q.course_id, public.course_variant_key(rc.course_name, q.course_variant)
                ORDER BY COALESCE(q.is_priority, FALSE) DESC, q.created_at ASC, q.id ASC
            )::INT AS q_pos
        FROM public.enrollments q
        JOIN requested_courses rc ON rc.course_id = q.course_id
        WHERE q.status = 'requested'
    )
    SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
            'id', se.id,
            'status', se.status,
            'course_variant', se.course_variant,
            'created_at', se.created_at,
            'invited_at', se.invited_at,
            'invited_date', se.invited_date,
            'invited_dates', se.invited_dates,
            'confirmed_at', se.confirmed_at,
            'confirmed_date', se.confirmed_date,
            'completed_at', se.completed_at,
            'completed_date', se.completed_date,
            'pending_completion_date', se.pending_completion_date,
            'completion_request_status', COALESCE(se.completion_request_status, 'none'),
            'completion_requested_at', se.completion_requested_at,
            'completion_requested_by', se.completion_requested_by,
            'completion_rejection_reason', se.completion_rejection_reason,
            'course_id', se.course_id,
            'course_name', se.course_name,
            'course_archived_at', se.course_archived_at,
            'notes', se.notes,
            'is_priority', se.is_priority,
            'queue_position', CASE WHEN se.status = 'requested' THEN qp.q_pos ELSE NULL END,
            'session_start_time', to_char(idt.start_time, 'HH24:MI'),
            'session_end_time', to_char(idt.end_time, 'HH24:MI'),
            'session_location', idt.location,
            'session_days', idt.days
        ) ORDER BY se.created_at DESC
    ), '[]'::jsonb) INTO v_enrollments_data
    FROM student_enr se
    LEFT JOIN queue_positions qp ON qp.enrollment_id = se.id
    LEFT JOIN public.invite_dates idt
      ON idt.course_id = se.course_id
     AND idt.invite_date = COALESCE(se.confirmed_date, se.invited_date);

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
$$;

REVOKE EXECUTE ON FUNCTION public.get_student_detail_restricted(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_detail_restricted(UUID) TO authenticated;

-- ------------------------------------------------------------
-- 8. New lightweight summary & push-claim RPCs
-- ------------------------------------------------------------

-- 8.1 Sidebar / header To-Do badge counts without downloading all admin_todos rows
CREATE OR REPLACE FUNCTION public.get_admin_todo_badge_counts(
    p_today DATE DEFAULT CURRENT_DATE
)
RETURNS TABLE (
    open_count        INT,
    in_progress_count INT,
    overdue_count     INT,
    due_today_count   INT,
    urgent_count      INT,
    pinned_count      INT,
    done_count        INT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NOT public.is_app_admin() THEN
        RAISE EXCEPTION 'Only admins can view todo stats' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT
        COUNT(*) FILTER (WHERE t.status <> 'done')::INT AS open_count,
        COUNT(*) FILTER (WHERE t.status = 'in_progress')::INT AS in_progress_count,
        COUNT(*) FILTER (WHERE t.status <> 'done' AND t.due_date IS NOT NULL AND t.due_date < p_today)::INT AS overdue_count,
        COUNT(*) FILTER (WHERE t.status <> 'done' AND t.due_date = p_today)::INT AS due_today_count,
        COUNT(*) FILTER (WHERE t.status <> 'done' AND t.priority = 'urgent')::INT AS urgent_count,
        COUNT(*) FILTER (WHERE t.status <> 'done' AND COALESCE(t.is_pinned, FALSE))::INT AS pinned_count,
        COUNT(*) FILTER (WHERE t.status = 'done')::INT AS done_count
    FROM public.admin_todos t;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_admin_todo_badge_counts(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_todo_badge_counts(DATE) TO authenticated;

-- 8.2 Lightweight cheque suppliers summary for Cmd+K (no full JSONB dump)
CREATE OR REPLACE FUNCTION public.get_cheque_suppliers_summary()
RETURNS TABLE (
    supplier_key      TEXT,
    name              TEXT,
    vat               TEXT,
    email             TEXT,
    phone             TEXT,
    req_count         INT,
    latest_created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NOT public.is_app_admin() THEN
        RAISE EXCEPTION 'Only admins can view cheque suppliers' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    WITH normalized AS (
        SELECT
            COALESCE(
                NULLIF(btrim(r.supplier_name), ''),
                NULLIF(btrim(r.form ->> 'payeeName'), ''),
                'Unknown supplier'
            ) AS display_name,
            NULLIF(btrim(COALESCE(r.meta ->> 'supplierVat', '')), '') AS vat_val,
            COALESCE(
                NULLIF(btrim(COALESCE(r.meta ->> 'supplierEmail', '')), ''),
                NULLIF(btrim(COALESCE(r.form ->> 'quoteEmail', '')), '')
            ) AS email_val,
            COALESCE(
                NULLIF(btrim(COALESCE(r.form ->> 'quotePhone', '')), ''),
                NULLIF(btrim(COALESCE(r.meta ->> 'supplierPhone', '')), '')
            ) AS phone_val,
            r.created_at
        FROM public.cheque_requisitions r
    ),
    grouped AS (
        SELECT
            lower(regexp_replace(n.display_name, '\s+', ' ', 'g')) AS grp_key,
            COUNT(*)::INT AS req_count,
            MAX(n.created_at) AS latest_created_at,
            (array_agg(n.display_name ORDER BY n.created_at DESC))[1] AS latest_name,
            (array_agg(n.vat_val ORDER BY n.created_at DESC) FILTER (WHERE n.vat_val IS NOT NULL))[1] AS latest_vat,
            (array_agg(n.email_val ORDER BY n.created_at DESC) FILTER (WHERE n.email_val IS NOT NULL))[1] AS latest_email,
            (array_agg(n.phone_val ORDER BY n.created_at DESC) FILTER (WHERE n.phone_val IS NOT NULL))[1] AS latest_phone
        FROM normalized n
        GROUP BY lower(regexp_replace(n.display_name, '\s+', ' ', 'g'))
    )
    SELECT
        g.grp_key AS supplier_key,
        g.latest_name AS name,
        COALESCE(g.latest_vat, '') AS vat,
        COALESCE(g.latest_email, '') AS email,
        COALESCE(g.latest_phone, '') AS phone,
        g.req_count,
        g.latest_created_at
    FROM grouped g
    ORDER BY g.latest_created_at DESC NULLS LAST, g.latest_name ASC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_cheque_suppliers_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_cheque_suppliers_summary() TO authenticated;

-- 8.3 Single-query External Lists summary for Analytics (replaces N+1 full scans)
CREATE OR REPLACE FUNCTION public.get_outreach_lists_summary()
RETURNS TABLE (
    list_id           UUID,
    list_name         TEXT,
    total             INT,
    not_contacted     INT,
    pending           INT,
    responded         INT,
    answered          INT,
    working           INT,
    not_working       INT,
    resent_not_working INT,
    in_crm_count      INT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NOT public.can_manage_outreach() THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    WITH crm_emails AS (
        SELECT DISTINCT lower(trim(s.email)) AS email_norm
        FROM public.students s
        WHERE s.email IS NOT NULL AND btrim(s.email) <> ''
    )
    SELECT
        l.id AS list_id,
        l.name AS list_name,
        COUNT(c.id)::INT AS total,
        COUNT(c.id) FILTER (WHERE c.status = 'not_contacted')::INT AS not_contacted,
        COUNT(c.id) FILTER (WHERE c.status = 'pending')::INT AS pending,
        COUNT(c.id) FILTER (WHERE c.status = 'responded')::INT AS responded,
        COUNT(c.id) FILTER (WHERE c.status <> 'not_contacted' AND c.is_working IS NOT NULL)::INT AS answered,
        COUNT(c.id) FILTER (WHERE c.status <> 'not_contacted' AND c.is_working IS TRUE)::INT AS working,
        COUNT(c.id) FILTER (WHERE c.status <> 'not_contacted' AND c.is_working IS FALSE)::INT AS not_working,
        COUNT(c.id) FILTER (WHERE c.status = 'pending' AND c.is_working IS FALSE)::INT AS resent_not_working,
        COUNT(c.id) FILTER (WHERE ce.email_norm IS NOT NULL)::INT AS in_crm_count
    FROM public.outreach_lists l
    LEFT JOIN public.outreach_contacts c ON c.list_id = l.id
    LEFT JOIN crm_emails ce
      ON c.email IS NOT NULL
     AND btrim(c.email) <> ''
     AND ce.email_norm = lower(trim(c.email))
    GROUP BY l.id, l.name
    ORDER BY l.name ASC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_outreach_lists_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_outreach_lists_summary() TO authenticated;

-- 8.4 Atomic 1-hop push claim + admin subscriptions for Edge Function send-push-notification
--     (replaces 3 sequential DB queries + M auth.admin.getUserById HTTP calls)
CREATE OR REPLACE FUNCTION public.claim_enrollment_confirmation_push(
    p_enrollment_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_enrollment RECORD;
    v_claimed_id UUID;
    v_subs       JSONB;
BEGIN
    SELECT
        e.id,
        e.status,
        e.confirmed_at,
        e.confirmed_push_sent_at,
        s.first_name,
        s.last_name,
        c.name AS course_name
    INTO v_enrollment
    FROM public.enrollments e
    LEFT JOIN public.students s ON s.id = e.student_id
    LEFT JOIN public.courses c ON c.id = e.course_id
    WHERE e.id = p_enrollment_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('outcome', 'not_found');
    END IF;

    IF v_enrollment.status <> 'confirmed'
       OR v_enrollment.confirmed_at IS NULL
       OR v_enrollment.confirmed_at < now() - interval '10 minutes' THEN
        RETURN jsonb_build_object('outcome', 'not_recent');
    END IF;

    IF v_enrollment.confirmed_push_sent_at IS NOT NULL THEN
        RETURN jsonb_build_object('outcome', 'already_sent');
    END IF;

    UPDATE public.enrollments
    SET confirmed_push_sent_at = now()
    WHERE id = p_enrollment_id
      AND confirmed_push_sent_at IS NULL
    RETURNING id INTO v_claimed_id;

    IF v_claimed_id IS NULL THEN
        RETURN jsonb_build_object('outcome', 'already_sent');
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', ups.id,
        'user_id', ups.user_id,
        'endpoint', ups.endpoint,
        'p256dh', ups.p256dh,
        'auth', ups.auth
    )), '[]'::jsonb)
    INTO v_subs
    FROM public.user_push_subscriptions ups
    JOIN auth.users u ON u.id = ups.user_id
    WHERE COALESCE(NULLIF(u.raw_app_meta_data ->> 'role', ''), 'admin') = 'admin';

    RETURN jsonb_build_object(
        'outcome', 'claimed',
        'enrollment_id', v_enrollment.id,
        'student_name', COALESCE(
            NULLIF(btrim(COALESCE(v_enrollment.first_name, '') || ' ' || COALESCE(v_enrollment.last_name, '')), ''),
            'A student'
        ),
        'course_name', COALESCE(NULLIF(btrim(COALESCE(v_enrollment.course_name, '')), ''), 'a course'),
        'subscriptions', v_subs
    );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_enrollment_confirmation_push(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_enrollment_confirmation_push(UUID) TO service_role;

NOTIFY pgrst, 'reload schema';
