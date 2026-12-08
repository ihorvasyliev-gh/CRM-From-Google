-- ============================================================
-- Migration 112: Student IRIS Individual ID & Direct Link
--
--   1. Add nullable iris_id and iris_url columns to public.students
--      with length and https://*.dynamics.com URL CHECK constraints.
--   2. Add partial B-tree index idx_students_iris_id for IRIS ID
--      filtering and sorting, and extend students.search_text (+ GIN
--      trigram index) to include iris_id for instant search.
--   3. Extend get_admin_students_page() to return iris_id and
--      iris_url, support p_iris_status ('in_iris' | 'not_in_iris'),
--      and support p_sort_key = 'iris_id'.
--   4. Extend merge_students_unchecked() and
--      merge_students_with_changes() so iris_id and iris_url are
--      preserved and editable when merging duplicate students.
--
-- Safe to run more than once (idempotent).
-- This file creates no tables: if the RLS warning appears,
-- choose "Run without RLS".
-- ============================================================

-- ------------------------------------------------------------
-- 1. Columns, constraints & partial index on public.students
-- ------------------------------------------------------------
ALTER TABLE public.students
    ADD COLUMN IF NOT EXISTS iris_id TEXT,
    ADD COLUMN IF NOT EXISTS iris_url TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'students_iris_id_length'
          AND conrelid = 'public.students'::regclass
    ) THEN
        ALTER TABLE public.students
            ADD CONSTRAINT students_iris_id_length
            CHECK (iris_id IS NULL OR char_length(btrim(iris_id)) <= 100);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'students_iris_url_valid'
          AND conrelid = 'public.students'::regclass
    ) THEN
        ALTER TABLE public.students
            ADD CONSTRAINT students_iris_url_valid
            CHECK (
                iris_url IS NULL
                OR (
                    char_length(iris_url) <= 500
                    AND iris_url ~ '^https://[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.dynamics\.com(/|$)'
                )
            );
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_students_iris_id
    ON public.students (lower(btrim(iris_id)))
    WHERE iris_id IS NOT NULL AND btrim(iris_id) <> '';

-- ------------------------------------------------------------
-- 2. Extend students.search_text generated column with iris_id
--    and restore idx_students_search_text_trgm
-- ------------------------------------------------------------
DO $$
DECLARE
    v_expr        TEXT;
    v_trgm_schema TEXT;
BEGIN
    SELECT pg_get_expr(adbin, adrelid) INTO v_expr
    FROM pg_attrdef
    WHERE adrelid = 'public.students'::regclass
      AND adnum = (
          SELECT attnum
          FROM pg_attribute
          WHERE attrelid = 'public.students'::regclass
            AND attname = 'search_text'
            AND NOT attisdropped
      );

    IF v_expr IS NULL OR v_expr NOT LIKE '%iris_id%' THEN
        DROP INDEX IF EXISTS public.idx_students_search_text_trgm;
        ALTER TABLE public.students DROP COLUMN IF EXISTS search_text;
        ALTER TABLE public.students
            ADD COLUMN search_text TEXT GENERATED ALWAYS AS (
                lower(
                    COALESCE(first_name, '') || ' ' ||
                    COALESCE(last_name, '') || ' ' ||
                    COALESCE(email, '') || ' ' ||
                    COALESCE(address, '') || ' ' ||
                    COALESCE(eircode, '') || ' ' ||
                    replace(COALESCE(eircode, ''), ' ', '') || ' ' ||
                    COALESCE(phone, '') || ' ' ||
                    regexp_replace(COALESCE(phone, ''), '\D', '', 'g') || ' ' ||
                    COALESCE(iris_id, '')
                )
            ) STORED;
    END IF;

    SELECT n.nspname INTO v_trgm_schema
    FROM pg_opclass oc
    JOIN pg_namespace n ON n.oid = oc.opcnamespace
    WHERE oc.opcname = 'gin_trgm_ops'
    ORDER BY (n.nspname = 'extensions') DESC, (n.nspname = 'public') DESC
    LIMIT 1;

    IF v_trgm_schema IS NOT NULL THEN
        EXECUTE format(
            'CREATE INDEX IF NOT EXISTS idx_students_search_text_trgm ON public.students USING gin (search_text %I.gin_trgm_ops)',
            v_trgm_schema
        );
    END IF;
END $$;

-- ------------------------------------------------------------
-- 3. Extend get_admin_students_page() with iris_id, iris_url,
--    p_iris_status filter, and iris_id sort
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_admin_students_page(TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, INT, INT, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.get_admin_students_page(TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, INT, INT, TEXT, BOOLEAN, TEXT);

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
    p_has_flags     BOOLEAN DEFAULT NULL,
    p_iris_status   TEXT    DEFAULT NULL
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
    iris_id     TEXT,
    iris_url    TEXT,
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
    v_iris_status   TEXT    := NULLIF(lower(btrim(COALESCE(p_iris_status, ''))), '');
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
    ELSIF v_missing_field = 'iris_id' THEN
        v_where_parts := array_append(v_where_parts, 'NULLIF(btrim(COALESCE(s.iris_id, '''')), '''') IS NULL');
    END IF;

    IF p_has_flags IS TRUE THEN
        v_where_parts := array_append(v_where_parts, 'EXISTS (SELECT 1 FROM public.student_flags sf WHERE sf.student_id = s.id)');
    ELSIF p_has_flags IS FALSE THEN
        v_where_parts := array_append(v_where_parts, 'NOT EXISTS (SELECT 1 FROM public.student_flags sf WHERE sf.student_id = s.id)');
    END IF;

    IF v_iris_status = 'in_iris' THEN
        v_where_parts := array_append(v_where_parts, 'NULLIF(btrim(COALESCE(s.iris_id, '''')), '''') IS NOT NULL');
    ELSIF v_iris_status = 'not_in_iris' THEN
        v_where_parts := array_append(v_where_parts, 'NULLIF(btrim(COALESCE(s.iris_id, '''')), '''') IS NULL');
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
                SELECT s.id, s.first_name, s.last_name, s.email, s.phone, s.address, s.eircode, s.dob, s.iris_id, s.iris_url, s.created_at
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
                f.id, f.first_name, f.last_name, f.email, f.phone, f.address, f.eircode, f.dob, f.iris_id, f.iris_url, f.created_at,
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
        ELSIF v_sort_key = 'iris_id' THEN
            v_order_sql := format(
                '(NULLIF(btrim(s.iris_id), '''') IS NULL) ASC, lower(NULLIF(btrim(s.iris_id), '''')) %s NULLS LAST, s.created_at DESC NULLS LAST, s.id ASC',
                v_sort_dir
            );
        ELSIF v_sort_dir = 'ASC' THEN
            v_order_sql := 's.created_at ASC NULLS LAST, s.id ASC';
        ELSE
            v_order_sql := 's.created_at DESC NULLS LAST, s.id ASC';
        END IF;

        v_sql := format($q$
            SELECT
                s.id, s.first_name, s.last_name, s.email, s.phone, s.address, s.eircode, s.dob, s.iris_id, s.iris_url, s.created_at,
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

REVOKE EXECUTE ON FUNCTION public.get_admin_students_page(TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, INT, INT, TEXT, BOOLEAN, TEXT)
    FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_students_page(TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, INT, INT, TEXT, BOOLEAN, TEXT)
    TO authenticated;

-- ------------------------------------------------------------
-- 4. Preserve & edit iris_id / iris_url when merging students
--    (builds on migration 111's merge_students_unchecked and
--     migration 100's audit-logged merge_students_with_changes)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.merge_students_unchecked(p_primary_id UUID, p_duplicate_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_primary students%ROWTYPE;
    v_duplicate students%ROWTYPE;

    v_enrollment RECORD;
    v_dup_variant_key TEXT;
    v_existing_id UUID;
    v_existing_status TEXT;
    v_dup_rank INT;
    v_existing_rank INT;

    v_flag RECORD;
    v_existing_flag_id UUID;
    v_existing_flag_comment TEXT;

    v_prim_emp_id UUID;
    v_prim_emp_status TEXT;
    v_prim_working BOOLEAN;
    v_prim_started TEXT;
    v_prim_field TEXT;
    v_prim_type TEXT;
    v_prim_invited TIMESTAMPTZ;
    v_prim_responded TIMESTAMPTZ;
    v_prim_called_no_answer TIMESTAMPTZ;

    v_dup_emp_id UUID;
    v_dup_emp_status TEXT;
    v_dup_working BOOLEAN;
    v_dup_started TEXT;
    v_dup_field TEXT;
    v_dup_type TEXT;
    v_dup_invited TIMESTAMPTZ;
    v_dup_responded TIMESTAMPTZ;
    v_dup_called_no_answer TIMESTAMPTZ;
BEGIN
    IF p_primary_id = p_duplicate_id THEN
        RAISE EXCEPTION 'Cannot merge a student into themselves.';
    END IF;

    -- Lock both student rows in deterministic order to prevent deadlocks
    IF p_primary_id < p_duplicate_id THEN
        PERFORM id FROM public.students WHERE id = p_primary_id FOR UPDATE;
        PERFORM id FROM public.students WHERE id = p_duplicate_id FOR UPDATE;
    ELSE
        PERFORM id FROM public.students WHERE id = p_duplicate_id FOR UPDATE;
        PERFORM id FROM public.students WHERE id = p_primary_id FOR UPDATE;
    END IF;

    -- 1. Fetch details of both students
    SELECT * INTO v_primary FROM public.students WHERE id = p_primary_id;
    SELECT * INTO v_duplicate FROM public.students WHERE id = p_duplicate_id;

    IF v_primary.id IS NULL THEN
        RAISE EXCEPTION 'Primary student with ID % not found.', p_primary_id;
    END IF;
    IF v_duplicate.id IS NULL THEN
        RAISE EXCEPTION 'Duplicate student with ID % not found.', p_duplicate_id;
    END IF;

    -- 2. Consolidate Enrollments (LEFT JOIN courses removes N+1 course name lookup)
    FOR v_enrollment IN
        SELECT e.*, c.name AS course_name
        FROM public.enrollments e
        LEFT JOIN public.courses c ON c.id = e.course_id
        WHERE e.student_id = p_duplicate_id
        ORDER BY
            CASE e.status
                WHEN 'completed' THEN 1
                WHEN 'confirmed' THEN 2
                WHEN 'invited'   THEN 3
                WHEN 'requested' THEN 4
                ELSE 5
            END,
            e.created_at ASC
    LOOP
        v_dup_variant_key := public.course_variant_key(v_enrollment.course_name, v_enrollment.course_variant);
        v_existing_id := NULL;
        v_existing_status := NULL;

        SELECT id, status INTO v_existing_id, v_existing_status
        FROM public.enrollments
        WHERE student_id = p_primary_id
          AND course_id = v_enrollment.course_id
          AND (
              v_enrollment.status IS DISTINCT FROM 'requested'
              OR status NOT IN ('requested', 'withdrawn', 'rejected')
              OR public.course_variant_key(v_enrollment.course_name, course_variant) = v_dup_variant_key
              OR COALESCE(course_variant, '') = COALESCE(v_enrollment.course_variant, '')
          )
        ORDER BY
            (CASE WHEN public.course_variant_key(v_enrollment.course_name, course_variant) = v_dup_variant_key THEN 0 ELSE 1 END),
            (CASE status
                WHEN 'completed' THEN 1
                WHEN 'confirmed' THEN 2
                WHEN 'invited'   THEN 3
                WHEN 'requested' THEN 4
                ELSE 5
            END),
            created_at ASC
        LIMIT 1;

        IF v_existing_id IS NOT NULL THEN
            v_dup_rank := CASE v_enrollment.status
                WHEN 'completed' THEN 1
                WHEN 'confirmed' THEN 2
                WHEN 'invited'   THEN 3
                WHEN 'requested' THEN 4
                ELSE 5
            END;
            v_existing_rank := CASE v_existing_status
                WHEN 'completed' THEN 1
                WHEN 'confirmed' THEN 2
                WHEN 'invited'   THEN 3
                WHEN 'requested' THEN 4
                ELSE 5
            END;

            UPDATE public.enrollments
            SET
                status = CASE
                    WHEN v_dup_rank < v_existing_rank THEN v_enrollment.status
                    ELSE status
                END,
                created_at = LEAST(created_at, v_enrollment.created_at),
                is_priority = (COALESCE(is_priority, false) OR COALESCE(v_enrollment.is_priority, false)),
                exclude_from_reports = (COALESCE(exclude_from_reports, false) OR COALESCE(v_enrollment.exclude_from_reports, false)),
                invited_date = COALESCE(invited_date, v_enrollment.invited_date),
                invited_dates = CASE
                    WHEN invited_dates IS NOT NULL AND v_enrollment.invited_dates IS NOT NULL THEN
                        (SELECT array_agg(DISTINCT d ORDER BY d) FROM unnest(invited_dates || v_enrollment.invited_dates) AS d)
                    ELSE COALESCE(invited_dates, v_enrollment.invited_dates)
                END,
                confirmed_date = COALESCE(confirmed_date, v_enrollment.confirmed_date),
                completed_date = COALESCE(completed_date, v_enrollment.completed_date),
                invited_at = COALESCE(invited_at, v_enrollment.invited_at),
                confirmed_at = COALESCE(confirmed_at, v_enrollment.confirmed_at),
                completed_at = COALESCE(completed_at, v_enrollment.completed_at),
                confirmed_push_sent_at = COALESCE(confirmed_push_sent_at, v_enrollment.confirmed_push_sent_at),
                response_days = COALESCE(response_days, v_enrollment.response_days),
                course_variant = CASE
                    WHEN v_dup_rank < v_existing_rank AND NULLIF(TRIM(v_enrollment.course_variant), '') IS NOT NULL
                        THEN v_enrollment.course_variant
                    ELSE COALESCE(NULLIF(TRIM(course_variant), ''), v_enrollment.course_variant)
                END,
                notes = CASE
                    WHEN notes IS NOT NULL AND v_enrollment.notes IS NOT NULL AND TRIM(notes) <> '' AND TRIM(v_enrollment.notes) <> '' AND notes <> v_enrollment.notes
                        THEN TRIM(notes || ' | ' || v_enrollment.notes)
                    ELSE COALESCE(NULLIF(TRIM(notes), ''), v_enrollment.notes)
                END,
                updated_at = now()
            WHERE id = v_existing_id;

            DELETE FROM public.enrollments WHERE id = v_enrollment.id;
        ELSE
            UPDATE public.enrollments
            SET student_id = p_primary_id,
                updated_at = now()
            WHERE id = v_enrollment.id;
        END IF;
    END LOOP;

    -- 3. Consolidate Student Flags
    FOR v_flag IN SELECT * FROM public.student_flags WHERE student_id = p_duplicate_id LOOP
        v_existing_flag_id := NULL;
        v_existing_flag_comment := NULL;

        SELECT id, comment INTO v_existing_flag_id, v_existing_flag_comment
        FROM public.student_flags
        WHERE student_id = p_primary_id AND course_id = v_flag.course_id
        LIMIT 1;

        IF v_existing_flag_id IS NOT NULL THEN
            UPDATE public.student_flags
            SET comment = CASE
                WHEN v_flag.comment IS NOT NULL AND v_existing_flag_comment IS NOT NULL AND v_flag.comment <> v_existing_flag_comment
                    THEN v_existing_flag_comment || '; ' || v_flag.comment
                ELSE COALESCE(v_existing_flag_comment, v_flag.comment)
            END
            WHERE id = v_existing_flag_id;

            DELETE FROM public.student_flags WHERE id = v_flag.id;
        ELSE
            UPDATE public.student_flags SET student_id = p_primary_id WHERE id = v_flag.id;
        END IF;
    END LOOP;

    -- 4. Consolidate Employment Status (preserving called_no_answer_at)
    SELECT id, status, is_working, started_month, field_of_work, employment_type, last_invited_at, last_responded_at, called_no_answer_at
    INTO v_prim_emp_id, v_prim_emp_status, v_prim_working, v_prim_started, v_prim_field, v_prim_type, v_prim_invited, v_prim_responded, v_prim_called_no_answer
    FROM public.employment_status
    WHERE student_id = p_primary_id;

    SELECT id, status, is_working, started_month, field_of_work, employment_type, last_invited_at, last_responded_at, called_no_answer_at
    INTO v_dup_emp_id, v_dup_emp_status, v_dup_working, v_dup_started, v_dup_field, v_dup_type, v_dup_invited, v_dup_responded, v_dup_called_no_answer
    FROM public.employment_status
    WHERE student_id = p_duplicate_id;

    IF v_prim_emp_id IS NOT NULL AND v_dup_emp_id IS NOT NULL THEN
        IF v_dup_emp_status = 'responded' AND v_prim_emp_status <> 'responded' THEN
            UPDATE public.employment_status
            SET is_working = v_dup_working,
                started_month = v_dup_started,
                field_of_work = v_dup_field,
                employment_type = v_dup_type,
                status = 'responded',
                last_invited_at = COALESCE(last_invited_at, v_dup_invited),
                last_responded_at = v_dup_responded,
                called_no_answer_at = GREATEST(called_no_answer_at, v_dup_called_no_answer)
            WHERE id = v_prim_emp_id;
        ELSE
            UPDATE public.employment_status
            SET last_invited_at = COALESCE(last_invited_at, v_dup_invited),
                last_responded_at = COALESCE(last_responded_at, v_dup_responded),
                called_no_answer_at = GREATEST(called_no_answer_at, v_dup_called_no_answer)
            WHERE id = v_prim_emp_id;
        END IF;

        DELETE FROM public.employment_status WHERE id = v_dup_emp_id;
    ELSIF v_dup_emp_id IS NOT NULL THEN
        UPDATE public.employment_status SET student_id = p_primary_id WHERE id = v_dup_emp_id;
    END IF;

    -- 5. Reassign Admin To-Do links before deleting duplicate student
    IF to_regclass('public.admin_todos') IS NOT NULL THEN
        UPDATE public.admin_todos
        SET student_id = p_primary_id
        WHERE student_id = p_duplicate_id;
    END IF;

    -- 6. Delete Duplicate Student Profile (cascades student_non_duplicates via ON DELETE CASCADE)
    DELETE FROM public.students WHERE id = p_duplicate_id;

    -- 7. Enrich Primary Student Info (ONLY fill missing / NULL fields; NEVER overwrite chosen values)
    UPDATE public.students
    SET
        first_name = COALESCE(NULLIF(TRIM(first_name), ''), v_duplicate.first_name),
        last_name  = COALESCE(NULLIF(TRIM(last_name), ''), v_duplicate.last_name),
        email      = COALESCE(NULLIF(TRIM(email), ''), v_duplicate.email),
        phone      = COALESCE(NULLIF(TRIM(phone), ''), v_duplicate.phone),
        address    = COALESCE(NULLIF(TRIM(address), ''), v_duplicate.address),
        eircode    = COALESCE(NULLIF(TRIM(eircode), ''), v_duplicate.eircode),
        dob        = COALESCE(dob, v_duplicate.dob),
        iris_id    = COALESCE(NULLIF(TRIM(iris_id), ''), v_duplicate.iris_id),
        iris_url   = CASE
            WHEN NULLIF(TRIM(iris_id), '') IS NULL THEN COALESCE(NULLIF(TRIM(iris_url), ''), v_duplicate.iris_url)
            WHEN NULLIF(TRIM(v_duplicate.iris_id), '') = NULLIF(TRIM(iris_id), '') THEN COALESCE(NULLIF(TRIM(iris_url), ''), v_duplicate.iris_url)
            ELSE iris_url
        END,
        created_at = LEAST(created_at, v_duplicate.created_at)
    WHERE id = p_primary_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.merge_students_unchecked(UUID, UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.merge_students_with_changes(
    p_primary_id   UUID,
    p_duplicate_id UUID,
    p_changes      JSONB DEFAULT '{}'::jsonb
)
RETURNS VOID AS $$
DECLARE
    v_changes       JSONB := COALESCE(p_changes, '{}'::jsonb);
    v_primary_name  TEXT;
    v_primary_email TEXT;
    v_dup_name      TEXT;
    v_dup_email     TEXT;
BEGIN
    IF NOT public.is_app_admin() THEN
        RAISE EXCEPTION 'Only admins can merge students' USING ERRCODE = '42501';
    END IF;

    IF p_primary_id IS NULL OR p_duplicate_id IS NULL THEN
        RAISE EXCEPTION 'Both students are needed to merge.';
    END IF;
    IF p_primary_id = p_duplicate_id THEN
        RAISE EXCEPTION 'Cannot merge a student into themselves.';
    END IF;
    IF jsonb_typeof(v_changes) <> 'object' THEN
        RAISE EXCEPTION 'Changes must be a JSON object.';
    END IF;

    IF p_primary_id < p_duplicate_id THEN
        PERFORM id FROM public.students WHERE id = p_primary_id FOR UPDATE;
        PERFORM id FROM public.students WHERE id = p_duplicate_id FOR UPDATE;
    ELSE
        PERFORM id FROM public.students WHERE id = p_duplicate_id FOR UPDATE;
        PERFORM id FROM public.students WHERE id = p_primary_id FOR UPDATE;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.students WHERE id = p_primary_id) THEN
        RAISE EXCEPTION 'The student to keep no longer exists.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.students WHERE id = p_duplicate_id) THEN
        RAISE EXCEPTION 'The duplicate student no longer exists.';
    END IF;

    SELECT
        NULLIF(btrim(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')), ''),
        email
    INTO v_dup_name, v_dup_email
    FROM public.students
    WHERE id = p_duplicate_id;

    IF v_changes <> '{}'::jsonb THEN
        UPDATE public.students SET email = NULL WHERE id = p_duplicate_id;

        UPDATE public.students SET
            first_name = CASE WHEN v_changes ? 'first_name' THEN v_changes->>'first_name' ELSE first_name END,
            last_name  = CASE WHEN v_changes ? 'last_name'  THEN v_changes->>'last_name'  ELSE last_name  END,
            email      = CASE WHEN v_changes ? 'email'      THEN NULLIF(TRIM(v_changes->>'email'), '') ELSE email END,
            phone      = CASE WHEN v_changes ? 'phone'      THEN v_changes->>'phone'      ELSE phone      END,
            address    = CASE WHEN v_changes ? 'address'    THEN v_changes->>'address'    ELSE address    END,
            eircode    = CASE WHEN v_changes ? 'eircode'    THEN v_changes->>'eircode'    ELSE eircode    END,
            dob        = CASE WHEN v_changes ? 'dob'        THEN NULLIF(v_changes->>'dob', '')::date ELSE dob END,
            iris_id    = CASE WHEN v_changes ? 'iris_id'    THEN NULLIF(TRIM(v_changes->>'iris_id'), '') ELSE iris_id END,
            iris_url   = CASE WHEN v_changes ? 'iris_url'   THEN NULLIF(TRIM(v_changes->>'iris_url'), '') ELSE iris_url END
        WHERE id = p_primary_id;
    END IF;

    -- Suppress trg_audit_student_delete while merge_students_unchecked deletes the duplicate
    PERFORM set_config('crm.merging_students', 'on', true);
    PERFORM public.merge_students_unchecked(p_primary_id, p_duplicate_id);
    PERFORM set_config('crm.merging_students', 'off', true);

    SELECT
        NULLIF(btrim(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')), ''),
        email
    INTO v_primary_name, v_primary_email
    FROM public.students
    WHERE id = p_primary_id;

    IF to_regprocedure('public.write_audit_log(text,text,text,text,jsonb)') IS NOT NULL THEN
        PERFORM public.write_audit_log(
            'student.merge',
            'student',
            p_primary_id::TEXT,
            format(
                'Merged student %s into %s',
                COALESCE(v_dup_name, p_duplicate_id::TEXT),
                COALESCE(v_primary_name, p_primary_id::TEXT)
            ),
            jsonb_build_object(
                'primary_id',      p_primary_id,
                'primary_name',    v_primary_name,
                'primary_email',   v_primary_email,
                'duplicate_id',    p_duplicate_id,
                'duplicate_name',  v_dup_name,
                'duplicate_email', v_dup_email,
                'changes',         v_changes
            )
        );
    END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.merge_students_with_changes(UUID, UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.merge_students_with_changes(UUID, UUID, JSONB) TO authenticated;
