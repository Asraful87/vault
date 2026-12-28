-- Unlock compatibility migration for Development/Preview schemas.
--
-- Safe to run once on an existing database. It is intentionally idempotent and
-- only adds/normalizes the columns and lifecycle constraints used by the cloud
-- unlock/list endpoints. It does not delete vault rows.
--
-- Run in the Supabase SQL editor for the Development/Preview project before the
-- next Preview deploy/unlock. If the base cloud tables are missing, this aborts
-- instead of creating a partial schema.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.cloud_vault_items') IS NULL THEN
    RAISE EXCEPTION 'cloud_vault_items is missing; apply the base cloud migrations first';
  END IF;
  IF to_regclass('public.cloud_vault_config') IS NULL THEN
    RAISE EXCEPTION 'cloud_vault_config is missing; apply the base cloud migrations first';
  END IF;
END $$;

ALTER TABLE public.cloud_vault_items
  ADD COLUMN IF NOT EXISTS parent_id uuid,
  ADD COLUMN IF NOT EXISTS parent_indexed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz;

UPDATE public.cloud_vault_items
SET parent_indexed = false
WHERE parent_indexed IS NULL;

UPDATE public.cloud_vault_items
SET updated_at = created_at
WHERE updated_at IS NULL;

ALTER TABLE public.cloud_vault_items
  ALTER COLUMN parent_indexed SET DEFAULT false,
  ALTER COLUMN parent_indexed SET NOT NULL,
  ALTER COLUMN updated_at SET DEFAULT now(),
  ALTER COLUMN updated_at SET NOT NULL;

ALTER TABLE public.cloud_vault_config
  ADD COLUMN IF NOT EXISTS pending_kdf_salt text,
  ADD COLUMN IF NOT EXISTS pending_wrapped_vmk text,
  ADD COLUMN IF NOT EXISTS pending_wrap_iv text,
  ADD COLUMN IF NOT EXISTS pending_kdf_iterations integer;

-- Replace the canonical status CHECKs before writing legacy statuses that older
-- constraints may not accept. Other constraints (including parent-not-self) are kept.
ALTER TABLE public.cloud_vault_items
  DROP CONSTRAINT IF EXISTS cloud_vault_items_status_check,
  DROP CONSTRAINT IF EXISTS cloud_vault_items_kind_status_check;

UPDATE public.cloud_vault_items
SET status = 'complete'
WHERE status = 'ready';

UPDATE public.cloud_vault_items
SET status = 'trashed'
WHERE status = 'deleted';

ALTER TABLE public.cloud_vault_items
  ADD CONSTRAINT cloud_vault_items_status_check
    CHECK (status IN ('uploading', 'complete', 'deleting', 'trashed')),
  ADD CONSTRAINT cloud_vault_items_kind_status_check
    CHECK (
      (item_kind = 'folder' AND status IN ('complete', 'trashed') AND chunk_count = 0 AND data_length = 0)
      OR (item_kind = 'file' AND status IN ('uploading', 'complete', 'deleting', 'trashed') AND chunk_count > 0 AND chunk_size = 4194304)
    );

CREATE TABLE IF NOT EXISTS public.cloud_vault_favorites (
  owner_id uuid not null references auth.users(id) on delete cascade,
  item_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (owner_id, item_id),
  foreign key (item_id, owner_id)
    references public.cloud_vault_items(id, owner_id) on delete cascade
);

ALTER TABLE public.cloud_vault_favorites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cloud_vault_favorites FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "owner manages vault favorites" ON public.cloud_vault_favorites;
DROP POLICY IF EXISTS "owner reads vault favorites" ON public.cloud_vault_favorites;
DROP POLICY IF EXISTS "owner inserts vault favorites" ON public.cloud_vault_favorites;
DROP POLICY IF EXISTS "owner updates vault favorites" ON public.cloud_vault_favorites;
DROP POLICY IF EXISTS "owner deletes vault favorites" ON public.cloud_vault_favorites;

CREATE POLICY "owner reads vault favorites"
  ON public.cloud_vault_favorites FOR SELECT TO authenticated
  USING (owner_id = (select auth.uid()));

CREATE POLICY "owner inserts vault favorites"
  ON public.cloud_vault_favorites FOR INSERT TO authenticated
  WITH CHECK (owner_id = (select auth.uid()));

CREATE POLICY "owner updates vault favorites"
  ON public.cloud_vault_favorites FOR UPDATE TO authenticated
  USING (owner_id = (select auth.uid()))
  WITH CHECK (owner_id = (select auth.uid()));

CREATE POLICY "owner deletes vault favorites"
  ON public.cloud_vault_favorites FOR DELETE TO authenticated
  USING (owner_id = (select auth.uid()));

REVOKE ALL ON public.cloud_vault_favorites FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cloud_vault_favorites TO authenticated;

CREATE INDEX IF NOT EXISTS cloud_vault_items_parent_lookup
  ON public.cloud_vault_items (owner_id, parent_id)
  WHERE parent_indexed;

CREATE INDEX IF NOT EXISTS cloud_vault_items_trash_lookup
  ON public.cloud_vault_items (owner_id)
  WHERE status = 'trashed';

COMMIT;

-- Verification: both columns should be present, defaults should be set, and the
-- status constraints should be the canonical definitions.
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'cloud_vault_items'
  AND column_name IN ('parent_id', 'parent_indexed', 'updated_at')
ORDER BY column_name;

SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'public.cloud_vault_items'::regclass
  AND contype = 'c'
  AND conname IN ('cloud_vault_items_status_check', 'cloud_vault_items_kind_status_check')
ORDER BY conname;