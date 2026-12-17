-- ============================================================
-- Migration 116: Mark people who aren't ours (working, studying)
--
--   Some people who register live in Cork City but aren't the
--   people the free courses are for: full-time students (often
--   from abroad) or people in full-time work. This migration lets
--   the CRM mark them, next to the Cork City mark of migration 115.
--   Nobody is turned away automatically: the CRM only marks and
--   hints, and the coordinator decides.
--
--   1. students columns:
--        situation               what the person said on the course
--                                confirmation page: 'unemployed' |
--                                'part_time' | 'full_time' | 'student' |
--                                'home' | 'retired' | 'other'
--        situation_at            when they said it
--        heard_about             "How did you hear about us?" from the
--                                registration form (Apps Script)
--        not_eligible            set by hand: 'working' | 'student' | 'other'
--        eligibility_hint        'working' | 'student': what the data
--                                suggests (never acted on by itself)
--        eligibility_hint_source 'situation' | 'outcome' | 'email' | 'address'
--        eligibility_ok          true = checked by hand, they're fine
--                                (hides the hint until a new one comes)
--        eligibility             generated: what the app shows
--                                ('not_eligible' | 'maybe' | NULL)
--   2. Hints, from what we already know:
--        - the answer on the confirmation page (full-time work, student)
--        - the graduate outcome survey (works full-time)
--        - a college or university email (umail.ucc.ie, mymtu.ie, .edu...)
--        - an address in student accommodation (campus, residence...)
--      Kept up to date by triggers on students and employment_status.
--   3. public_save_situation(): the confirmation page stores the
--      answer to "Your current situation" (anon, checked against the
--      email and an invitation to the course).
--   4. record_students_heard_about(): Apps Script stores the answer to
--      "How did you hear about us?" (service_role).
--   5. get_admin_students_page() returns the marks (and the answers,
--      for the export) and p_area also
--      takes 'not_eligible' | 'maybe' | 'hide_not_ours'.
--
-- Safe to run more than once (idempotent). Needs migration 115.
-- ============================================================

-- ------------------------------------------------------------
-- 1. students columns
-- ------------------------------------------------------------
ALTER TABLE public.students
    ADD COLUMN IF NOT EXISTS situation               TEXT,
    ADD COLUMN IF NOT EXISTS situation_at            TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS heard_about             TEXT,
    ADD COLUMN IF NOT EXISTS not_eligible            TEXT,
    ADD COLUMN IF NOT EXISTS eligibility_hint        TEXT,
    ADD COLUMN IF NOT EXISTS eligibility_hint_source TEXT,
    ADD COLUMN IF NOT EXISTS eligibility_ok          BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'students_situation_valid' AND conrelid = 'public.students'::regclass) THEN
        ALTER TABLE public.students
            ADD CONSTRAINT students_situation_valid
            CHECK (situation IS NULL OR situation IN ('unemployed', 'part_time', 'full_time', 'student', 'home', 'retired', 'other'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'students_heard_about_length' AND conrelid = 'public.students'::regclass) THEN
        ALTER TABLE public.students
            ADD CONSTRAINT students_heard_about_length
            CHECK (heard_about IS NULL OR char_length(heard_about) <= 200);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'students_not_eligible_valid' AND conrelid = 'public.students'::regclass) THEN
        ALTER TABLE public.students
            ADD CONSTRAINT students_not_eligible_valid
            CHECK (not_eligible IS NULL OR not_eligible IN ('working', 'student', 'other'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'students_eligibility_hint_valid' AND conrelid = 'public.students'::regclass) THEN
        ALTER TABLE public.students
            ADD CONSTRAINT students_eligibility_hint_valid
            CHECK (eligibility_hint IS NULL OR eligibility_hint IN ('working', 'student'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'students_eligibility_hint_source_valid' AND conrelid = 'public.students'::regclass) THEN
        ALTER TABLE public.students
            ADD CONSTRAINT students_eligibility_hint_source_valid
            CHECK (eligibility_hint_source IS NULL OR eligibility_hint_source IN ('situation', 'outcome', 'email', 'address'));
    END IF;
END $$;

-- What the app shows: a mark set by hand wins; a hint shows until it is checked
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'public.students'::regclass AND attname = 'eligibility' AND NOT attisdropped
    ) THEN
        ALTER TABLE public.students
            ADD COLUMN eligibility TEXT GENERATED ALWAYS AS (
                CASE
                    WHEN not_eligible IS NOT NULL THEN 'not_eligible'
                    WHEN eligibility_hint IS NOT NULL AND NOT eligibility_ok THEN 'maybe'
                END
            ) STORED;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_students_eligibility
    ON public.students (eligibility)
    WHERE eligibility IS NOT NULL;

-- ------------------------------------------------------------
-- 2. Hints
-- ------------------------------------------------------------

-- A college or university email: student mail at Irish colleges, or any
-- .edu / .ac.xx address, or a domain that says "student"
CREATE OR REPLACE FUNCTION public.is_college_email(p_email TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
    SELECT COALESCE(
        CASE WHEN position('@' IN COALESCE(p_email, '')) > 0 THEN
            split_part(lower(btrim(p_email)), '@', 2) ~ '(^|\.)(edu|edu\.[a-z]{2}|ac\.[a-z]{2})$'
            OR split_part(lower(btrim(p_email)), '@', 2) ~ '(^|\.)(ucc|mtu|mymtu|cit|mycit|tcd|ucd|ucdconnect|dcu|ul|mu|mumail|universityofgalway|nuigalway|tudublin|mytudublin|setu|atu|tus|dkit|griffith|ncirl|dbs|mydbs|cct|rcsi|icd)\.ie$'
            OR split_part(lower(btrim(p_email)), '@', 2) ~ '(^|[.-])(students?|alunos?|alumnos?|estudantes?|etudiants?)([.-]|$)'
        END,
        false
    );
$$;

-- An address in student accommodation: campus, residence, or a well-known
-- student complex in Cork
CREATE OR REPLACE FUNCTION public.is_student_address(p_address TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
    SELECT COALESCE(
        lower(p_address) ~ '(\mstudents?\M|\mcampus\M|\mhalls? of residence|\mresidences?\M|victoria mills|kingsley village|brookfield village|castlewhite)',
        false
    );
$$;

-- What the data suggests about a student, strongest first:
--   1. their own answer on the confirmation page (full-time work or study)
--   2. the graduate outcome survey says they work full-time (unless they
--      answered the confirmation page since)
--   3. a college or university email
--   4. an address in student accommodation
CREATE OR REPLACE FUNCTION public.student_eligibility_hint(
    p_student_id   UUID,
    p_email        TEXT,
    p_address      TEXT,
    p_situation    TEXT,
    p_situation_at TIMESTAMPTZ,
    OUT hint       TEXT,
    OUT source     TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF p_situation = 'full_time' THEN
        hint := 'working'; source := 'situation'; RETURN;
    ELSIF p_situation = 'student' THEN
        hint := 'student'; source := 'situation'; RETURN;
    END IF;

    IF p_student_id IS NOT NULL AND EXISTS (
        SELECT 1
        FROM public.employment_status es
        WHERE es.student_id = p_student_id
          AND es.is_working IS TRUE
          AND es.employment_type = 'full_time'
          AND (p_situation_at IS NULL OR es.last_responded_at > p_situation_at)
    ) THEN
        hint := 'working'; source := 'outcome'; RETURN;
    END IF;

    IF public.is_college_email(p_email) THEN
        hint := 'student'; source := 'email'; RETURN;
    END IF;

    IF public.is_student_address(p_address) THEN
        hint := 'student'; source := 'address'; RETURN;
    END IF;
END;
$$;

-- The hint reads the outcome survey, so only the triggers below (and the
-- service role) may ask for it
REVOKE EXECUTE ON FUNCTION public.is_college_email(TEXT) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.is_student_address(TEXT) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.student_eligibility_hint(UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_college_email(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_student_address(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.student_eligibility_hint(UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ) TO service_role;

-- A new email, address or answer: work the hint out again. A new hint
-- (or the same hint from a new source) shows again even if an older one
-- was checked and found fine.
CREATE OR REPLACE FUNCTION public.trg_students_eligibility_fn()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_hint   TEXT;
    v_source TEXT;
BEGIN
    SELECT h.hint, h.source
    INTO v_hint, v_source
    FROM public.student_eligibility_hint(NEW.id, NEW.email, NEW.address, NEW.situation, NEW.situation_at) h;

    IF TG_OP = 'UPDATE'
       AND v_hint IS NOT NULL
       AND (v_hint, v_source) IS DISTINCT FROM (OLD.eligibility_hint, OLD.eligibility_hint_source) THEN
        NEW.eligibility_ok := false;
    END IF;
    NEW.eligibility_hint        := v_hint;
    NEW.eligibility_hint_source := v_source;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_students_eligibility ON public.students;
CREATE TRIGGER trg_students_eligibility
    BEFORE INSERT OR UPDATE OF email, address, situation, situation_at ON public.students
    FOR EACH ROW EXECUTE FUNCTION public.trg_students_eligibility_fn();

-- The outcome survey changed: work the student's hint out again
CREATE OR REPLACE FUNCTION public.refresh_student_eligibility_hint(p_student_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    UPDATE public.students s
    SET eligibility_hint        = h.hint,
        eligibility_hint_source = h.source,
        eligibility_ok          = CASE WHEN h.hint IS NOT NULL THEN false ELSE s.eligibility_ok END
    FROM public.students cur
    CROSS JOIN LATERAL public.student_eligibility_hint(cur.id, cur.email, cur.address, cur.situation, cur.situation_at) h
    WHERE cur.id = p_student_id
      AND s.id = cur.id
      AND (h.hint, h.source) IS DISTINCT FROM (s.eligibility_hint, s.eligibility_hint_source);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.refresh_student_eligibility_hint(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.trg_employment_eligibility_fn()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM public.refresh_student_eligibility_hint(NEW.student_id);
    ELSIF TG_OP = 'DELETE' THEN
        PERFORM public.refresh_student_eligibility_hint(OLD.student_id);
    ELSE
        PERFORM public.refresh_student_eligibility_hint(NEW.student_id);
        IF NEW.student_id IS DISTINCT FROM OLD.student_id THEN
            PERFORM public.refresh_student_eligibility_hint(OLD.student_id);
        END IF;
    END IF;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_employment_eligibility ON public.employment_status;
CREATE TRIGGER trg_employment_eligibility
    AFTER INSERT OR DELETE OR UPDATE OF student_id, is_working, employment_type, last_responded_at ON public.employment_status
    FOR EACH ROW EXECUTE FUNCTION public.trg_employment_eligibility_fn();

-- Backfill: hints for everyone registered so far
UPDATE public.students s
SET eligibility_hint        = h.hint,
    eligibility_hint_source = h.source
FROM public.students cur
CROSS JOIN LATERAL public.student_eligibility_hint(cur.id, cur.email, cur.address, cur.situation, cur.situation_at) h
WHERE s.id = cur.id
  AND (h.hint, h.source) IS DISTINCT FROM (s.eligibility_hint, s.eligibility_hint_source);

-- ------------------------------------------------------------
-- 3. The confirmation page: "Your current situation"
-- ------------------------------------------------------------

-- Stores the answer of the person who just confirmed (or checked) their place.
-- Only for a student with this email who was invited to this course (invited,
-- confirmed or completed there). With no student id, only when exactly one
-- person with this email was invited to the course.
CREATE OR REPLACE FUNCTION public.public_save_situation(
    p_email      TEXT,
    p_course_id  UUID,
    p_student_id UUID DEFAULT NULL,
    p_situation  TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_email      TEXT := lower(btrim(COALESCE(p_email, '')));
    v_situation  TEXT := lower(btrim(COALESCE(p_situation, '')));
    v_ids        UUID[];
BEGIN
    IF v_email = '' OR p_course_id IS NULL
       OR v_situation NOT IN ('unemployed', 'part_time', 'full_time', 'student', 'home', 'retired', 'other') THEN
        RETURN jsonb_build_object('success', false);
    END IF;

    SELECT array_agg(DISTINCT s.id)
    INTO v_ids
    FROM public.students s
    JOIN public.enrollments e ON e.student_id = s.id
    WHERE lower(btrim(s.email)) = v_email
      AND e.course_id = p_course_id
      AND e.status IN ('invited', 'confirmed', 'completed')
      AND (p_student_id IS NULL OR s.id = p_student_id);

    IF v_ids IS NULL OR cardinality(v_ids) <> 1 THEN
        RETURN jsonb_build_object('success', false);
    END IF;

    UPDATE public.students
    SET situation    = v_situation,
        situation_at = now()
    WHERE id = v_ids[1];

    RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.public_save_situation(TEXT, UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_save_situation(TEXT, UUID, UUID, TEXT) TO anon, authenticated;

-- ------------------------------------------------------------
-- 4. Google Apps Script (service_role): "How did you hear about us?"
-- ------------------------------------------------------------

-- p_rows: JSON array of {id, heard_about}. Keeps the first answer a person
-- gave; later registrations don't overwrite it. Returns how many were stored.
CREATE OR REPLACE FUNCTION public.record_students_heard_about(p_rows JSONB)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_count INT;
BEGIN
    IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'p_rows must be a JSON array';
    END IF;
    IF jsonb_array_length(p_rows) > 500 THEN
        RAISE EXCEPTION 'At most 500 rows at a time';
    END IF;

    UPDATE public.students s
    SET heard_about = r.heard_about
    FROM (
        SELECT DISTINCT ON ((e.value->>'id')::UUID)
               (e.value->>'id')::UUID AS id,
               left(NULLIF(btrim(e.value->>'heard_about'), ''), 200) AS heard_about
        FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e(value, ord)
        WHERE (e.value->>'id') ~* '^[0-9a-f-]{36}$'
          AND NULLIF(btrim(e.value->>'heard_about'), '') IS NOT NULL
        ORDER BY (e.value->>'id')::UUID, e.ord
    ) r
    WHERE s.id = r.id
      AND r.heard_about IS NOT NULL
      AND NULLIF(btrim(COALESCE(s.heard_about, '')), '') IS NULL;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.record_students_heard_about(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_students_heard_about(JSONB) TO service_role;

-- ------------------------------------------------------------
-- 5. get_admin_students_page(): returns the marks, p_area takes them too
--    (migration 115 plus eligibility; everything else unchanged)
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_admin_students_page(TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, INT, INT, TEXT, BOOLEAN, TEXT, TEXT);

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
    p_iris_status   TEXT    DEFAULT NULL,
    p_area          TEXT    DEFAULT NULL
)
RETURNS TABLE (
    id               UUID,
    first_name       TEXT,
    last_name        TEXT,
    email            TEXT,
    phone            TEXT,
    address          TEXT,
    eircode          TEXT,
    dob              DATE,
    iris_id          TEXT,
    iris_url         TEXT,
    area             TEXT,
    eligibility      TEXT,
    not_eligible     TEXT,
    eligibility_hint TEXT,
    eligibility_ok   BOOLEAN,
    situation        TEXT,
    heard_about      TEXT,
    created_at       TIMESTAMPTZ,
    total_count      BIGINT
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
    v_area          TEXT    := NULLIF(lower(btrim(COALESCE(p_area, ''))), '');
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

    -- Cork City (migration 115) and eligibility (migration 116) marks:
    -- 'outside' = red Cork City marks; 'hide_outside' = everyone but them;
    -- 'not_eligible' = marked by hand; 'maybe' = hints to check;
    -- 'hide_not_ours' = everyone but those outside or marked not eligible
    IF v_area = 'outside' THEN
        v_where_parts := array_append(v_where_parts, 's.area = ''outside''');
    ELSIF v_area = 'hide_outside' THEN
        v_where_parts := array_append(v_where_parts, 's.area IS DISTINCT FROM ''outside''');
    ELSIF v_area = 'unknown' THEN
        v_where_parts := array_append(v_where_parts, 's.area = ''unknown''');
    ELSIF v_area = 'not_eligible' THEN
        v_where_parts := array_append(v_where_parts, 's.eligibility = ''not_eligible''');
    ELSIF v_area = 'maybe' THEN
        v_where_parts := array_append(v_where_parts, 's.eligibility = ''maybe''');
    ELSIF v_area = 'hide_not_ours' THEN
        v_where_parts := array_append(v_where_parts, 's.area IS DISTINCT FROM ''outside'' AND s.eligibility IS DISTINCT FROM ''not_eligible''');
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
                SELECT s.id, s.first_name, s.last_name, s.email, s.phone, s.address, s.eircode, s.dob, s.iris_id, s.iris_url, s.area,
                       s.eligibility, s.not_eligible, s.eligibility_hint, s.eligibility_ok, s.situation, s.heard_about, s.created_at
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
                f.id, f.first_name, f.last_name, f.email, f.phone, f.address, f.eircode, f.dob, f.iris_id, f.iris_url, f.area,
                f.eligibility, f.not_eligible, f.eligibility_hint, f.eligibility_ok, f.situation, f.heard_about, f.created_at,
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
                s.id, s.first_name, s.last_name, s.email, s.phone, s.address, s.eircode, s.dob, s.iris_id, s.iris_url, s.area,
                s.eligibility, s.not_eligible, s.eligibility_hint, s.eligibility_ok, s.situation, s.heard_about, s.created_at,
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

REVOKE EXECUTE ON FUNCTION public.get_admin_students_page(TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, INT, INT, TEXT, BOOLEAN, TEXT, TEXT)
    FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_students_page(TEXT, UUID, TEXT, BOOLEAN, TEXT, TEXT, INT, INT, TEXT, BOOLEAN, TEXT, TEXT)
    TO authenticated;

NOTIFY pgrst, 'reload schema';
