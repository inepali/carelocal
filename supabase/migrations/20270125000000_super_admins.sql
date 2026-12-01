-- Multiple super admins, managed in the app (Super Admin → Super Admins).
--
-- * super_admins is the roster (profile details). The actual permission stays in
--   auth.users.raw_app_meta_data.is_super_admin, which every existing check already uses.
-- * Adding someone sends an invite; they become a super admin only after accepting it.
-- * Editing another super admin's details, or removing them, is a change request the affected
--   admin must accept. Edits they can decline; a removal they cannot block: it applies on
--   acceptance, or automatically once auto_apply_at passes (7 days) — the same goes for
--   unanswered edits.
-- All writes go through server actions using the service role; RLS lets super admins read.

CREATE TABLE IF NOT EXISTS public.super_admins (
  user_id     uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name   text,
  email       text NOT NULL,
  phone       text,
  added_by    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.super_admin_invites (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email        text NOT NULL,
  full_name    text,
  phone        text,
  token_hash   text NOT NULL UNIQUE,          -- sha256 of the emailed token; the token itself is never stored
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked')),
  invited_by   uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  accepted_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  expires_at   timestamptz NOT NULL DEFAULT now() + interval '7 days',
  created_at   timestamptz NOT NULL DEFAULT now(),
  decided_at   timestamptz
);

-- One open invite per email
CREATE UNIQUE INDEX IF NOT EXISTS super_admin_invites_one_open
  ON public.super_admin_invites (lower(email)) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS public.super_admin_change_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_user_id  uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('edit', 'remove')),
  changes         jsonb,                      -- edit: { full_name?, email?, phone? }
  reason          text,
  requested_by    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  status          text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled', 'auto_applied', 'failed')),
  objection       text,                       -- remove: the target's objection (does not stop it)
  auto_apply_at   timestamptz NOT NULL DEFAULT now() + interval '7 days',
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz,
  decided_by      uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  error           text
);

-- One open request of each kind per admin
CREATE UNIQUE INDEX IF NOT EXISTS super_admin_change_requests_one_open
  ON public.super_admin_change_requests (target_user_id, kind) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS super_admin_change_requests_due
  ON public.super_admin_change_requests (auto_apply_at) WHERE status = 'pending';

ALTER TABLE public.super_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.super_admin_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.super_admin_change_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS super_admins_select ON public.super_admins;
CREATE POLICY super_admins_select ON public.super_admins FOR SELECT TO authenticated USING (public.is_super_admin());

DROP POLICY IF EXISTS super_admin_change_requests_select ON public.super_admin_change_requests;
CREATE POLICY super_admin_change_requests_select ON public.super_admin_change_requests FOR SELECT TO authenticated USING (public.is_super_admin());

-- Invites hold token hashes: no client access at all (service role only)
REVOKE ALL ON public.super_admin_invites FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.super_admins FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.super_admin_change_requests FROM anon, authenticated;

-- Backfill the roster with today's super admins
INSERT INTO public.super_admins (user_id, full_name, email, phone)
SELECT u.id,
       NULLIF(COALESCE(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'), ''),
       u.email,
       NULLIF(u.phone, '')
FROM auth.users u
WHERE COALESCE((u.raw_app_meta_data ->> 'is_super_admin')::boolean, false)
ON CONFLICT (user_id) DO NOTHING;

-- Sign a user out everywhere (used when a super admin is removed). Service role only.
CREATE OR REPLACE FUNCTION public.revoke_user_sessions(p_user_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = auth, public
AS $$
  DELETE FROM auth.sessions WHERE user_id = p_user_id;
$$;

REVOKE ALL ON FUNCTION public.revoke_user_sessions(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_user_sessions(uuid) TO service_role;
