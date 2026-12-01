-- Account approval: every new sign-up starts as "pending" and a super admin approves it case by case.
--
-- * Existing accounts have no row in account_approvals and are treated as approved (grandfathered),
--   so current users and the existing test accounts are untouched.
-- * The status is mirrored into auth.users.raw_app_meta_data.approval_status (not user-editable)
--   so the proxy can gate /center, /staff and /mobile without an extra query.
-- * Super admins can ask the applicant for supporting documents (ID, license, business registration...);
--   the applicant uploads them from the /pending-approval page.

-- ─── Tables ──────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.account_approvals (
  user_id          uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  email            text,
  signup_type      text,                        -- 'center' | 'staff' (from sign-up metadata; informational only)
  is_test          boolean NOT NULL DEFAULT false,
  admin_note       text,                        -- internal, super admins only
  decision_reason  text,                        -- shown to the applicant when rejected
  reviewed_by      uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS account_approvals_status_idx ON public.account_approvals (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.account_verification_documents (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES public.account_approvals(user_id) ON DELETE CASCADE,
  title          text NOT NULL,                 -- e.g. "Driver's license (front)"
  message        text,                          -- note from the super admin
  status         text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'submitted', 'accepted', 'rejected')),
  file_bucket    text,
  file_key       text,
  file_name      text,
  file_type      text,
  review_note    text,
  requested_by   uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  requested_at   timestamptz NOT NULL DEFAULT now(),
  submitted_at   timestamptz,
  reviewed_at    timestamptz,
  -- Uploaded files must live under this user's own folder
  CONSTRAINT account_verification_documents_key_owner
    CHECK (file_key IS NULL OR file_key LIKE 'account_verification/' || user_id::text || '/%')
);

CREATE INDEX IF NOT EXISTS account_verification_documents_user_idx ON public.account_verification_documents (user_id, requested_at DESC);

-- ─── RLS ─────────────────────────────────────────────────────────────────────
-- Applicants read their own rows; super admins read everything. All writes go through
-- server actions with the service role, so there are no INSERT/UPDATE/DELETE policies.

ALTER TABLE public.account_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_verification_documents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS account_approvals_select ON public.account_approvals;
CREATE POLICY account_approvals_select ON public.account_approvals
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_super_admin());

DROP POLICY IF EXISTS account_verification_documents_select ON public.account_verification_documents;
CREATE POLICY account_verification_documents_select ON public.account_verification_documents
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_super_admin());

-- admin_note is internal: hide that column from applicants
REVOKE ALL ON public.account_approvals FROM anon, authenticated;
GRANT SELECT (user_id, status, email, signup_type, decision_reason, reviewed_at, created_at, updated_at)
  ON public.account_approvals TO authenticated;
REVOKE ALL ON public.account_verification_documents FROM anon, authenticated;
GRANT SELECT (id, user_id, title, message, status, file_name, file_type, review_note, requested_at, submitted_at, reviewed_at)
  ON public.account_verification_documents TO authenticated;

-- ─── New sign-ups start pending ──────────────────────────────────────────────
-- BEFORE INSERT so the very first session token already carries approval_status = 'pending'.
-- Applies to every new auth user (sign-up metadata is client-controlled, so it is never used to skip review).

CREATE OR REPLACE FUNCTION public.mark_new_user_pending()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF COALESCE((NEW.raw_app_meta_data ->> 'is_super_admin')::boolean, false) THEN
    RETURN NEW;
  END IF;
  NEW.raw_app_meta_data := COALESCE(NEW.raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('approval_status', 'pending');
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_account_approval_row()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF (NEW.raw_app_meta_data ->> 'approval_status') = 'pending' THEN
    INSERT INTO public.account_approvals (user_id, status, email, signup_type)
    VALUES (NEW.id, 'pending', NEW.email, NULLIF(NEW.raw_user_meta_data ->> 'signup_type', ''))
    ON CONFLICT (user_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_new_user_pending() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_account_approval_row() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_mark_pending ON auth.users;
CREATE TRIGGER on_auth_user_mark_pending
  BEFORE INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.mark_new_user_pending();

DROP TRIGGER IF EXISTS on_auth_user_create_approval ON auth.users;
CREATE TRIGGER on_auth_user_create_approval
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.create_account_approval_row();

-- ─── Helper: is the signed-in account approved? ──────────────────────────────
-- Reads the table (not the JWT) so an approval takes effect immediately, without waiting for a token refresh.
-- No row = an account created before this feature = approved.

CREATE OR REPLACE FUNCTION public.is_account_approved()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.account_approvals
    WHERE user_id = auth.uid() AND status <> 'approved'
  );
$$;

GRANT EXECUTE ON FUNCTION public.is_account_approved() TO authenticated;

-- ─── Database-level backstop ────────────────────────────────────────────────
-- The proxy keeps pending accounts out of the portals; these RESTRICTIVE policies make sure a pending
-- account also cannot post shifts, claim shifts, post jobs or apply to jobs straight through the API.
-- Sign-up itself (staff_profiles, centers, center_admins, center_staff) is deliberately not gated.

DO $$
DECLARE
  t text;
  cmd text;
BEGIN
  FOREACH t IN ARRAY ARRAY['shifts', 'shift_claims', 'job_postings', 'job_applications'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    FOREACH cmd IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE'] LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_approved_only_' || lower(cmd), t);
      IF cmd = 'INSERT' THEN
        EXECUTE format(
          'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (public.is_account_approved())',
          t || '_approved_only_insert', t);
      ELSE
        EXECUTE format(
          'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR %s TO authenticated USING (public.is_account_approved())',
          t || '_approved_only_' || lower(cmd), t, cmd);
      END IF;
    END LOOP;
  END LOOP;
END $$;
