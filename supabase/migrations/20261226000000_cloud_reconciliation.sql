-- ============================================================
-- Reconciliation migration: align Production schema with
-- repository migrations 3 and 4.
--
-- Filename: 20261226000000_cloud_reconciliation.sql
-- Target: Production (zbqqrgfnerqrwesfxnnl) only.
-- Do NOT run on Dev (already has correct schema).
-- Do NOT run on any database without verifying the baseline first.
--
-- Prerequisites:
--   1. Production schema verified via read-only SQL inspection.
--   2. Production row counts confirmed (expected: empty or known).
--   3. folder_deletable function body reviewed.
--   4. Migration tested on a disposable project first.
--   5. Owner approval obtained.
--
-- This migration is forward-only. It does not edit historical
-- migrations 1-4. It reconciles differences between Production's
-- actual schema and the expected schema from migrations 3-4.
-- ============================================================

-- ============================================================
-- PREFLIGHT ASSERTIONS
-- Abort if assumptions are not met.
-- ============================================================

-- Preflight 1: cloud_vault_items table must exist
DO $$
BEGIN
  IF to_regclass('public.cloud_vault_items') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT FAIL: cloud_vault_items table does not exist';
  END IF;
END $$;

-- Preflight 2: parent_indexed column must exist
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'cloud_vault_items'
      AND column_name = 'parent_indexed'
  ) THEN
    RAISE EXCEPTION 'PREFLIGHT FAIL: parent_indexed column is missing';
  END IF;
END $$;

-- Preflight 3: parent_id column must exist
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'cloud_vault_items'
      AND column_name = 'parent_id'
  ) THEN
    RAISE EXCEPTION 'PREFLIGHT FAIL: parent_id column is missing';
  END IF;
END $$;

-- Preflight 4: cloud_vault_favorites table must exist
DO $$
BEGIN
  IF to_regclass('public.cloud_vault_favorites') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT FAIL: cloud_vault_favorites table does not exist';
  END IF;
END $$;

-- Preflight 5: RLS must be enabled on cloud_vault_items
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'cloud_vault_items'
      AND c.relrowsecurity = true
  ) THEN
    RAISE EXCEPTION 'PREFLIGHT FAIL: RLS is not enabled on cloud_vault_items';
  END IF;
END $$;

-- Preflight 6: Check for unexpected status values
DO $$
DECLARE
  unexpected_count integer;
BEGIN
  SELECT count(*) INTO unexpected_count
  FROM public.cloud_vault_items
  WHERE status NOT IN ('uploading', 'ready', 'deleting', 'deleted', 'complete', 'trashed');
  IF unexpected_count > 0 THEN
    RAISE EXCEPTION 'PREFLIGHT FAIL: % rows have unexpected status values', unexpected_count;
  END IF;
END $$;

-- Preflight 7: Report all status check constraints that reference the status column
-- This is informational — it lists every constraint that will be evaluated.
DO $$
DECLARE
  r record;
  constraint_list text := '';
BEGIN
  FOR r IN
    SELECT conname, pg_get_constraintdef(oid) AS definition
    FROM pg_constraint
    WHERE conrelid = 'public.cloud_vault_items'::regclass
      AND contype = 'c'
      AND EXISTS (
        SELECT 1
        FROM unnest(conkey) AS col_num
        JOIN pg_attribute a ON a.attrelid = conrelid AND a.attnum = col_num
        WHERE a.attname = 'status'
      )
  LOOP
    constraint_list := constraint_list || E'\n  - ' || r.conname || ': ' || r.definition;
  END LOOP;
  IF constraint_list = '' THEN
    RAISE NOTICE 'No status-referencing CHECK constraints found.';
  ELSE
    RAISE NOTICE 'Status-referencing CHECK constraints to be dropped:%', constraint_list;
  END IF;
END $$;

BEGIN;

-- ============================================================
-- STEP 1: Drop ONLY check constraints that reference the status column
--
-- SAFETY: This uses pg_constraint joined with pg_attribute to find
-- constraints whose conkey array includes the 'status' column's
-- attnum. This is precise — it will NOT match constraints that
-- happen to contain the word "status" or "check" in their name
-- or definition but don't actually reference the status column.
--
-- Unrelated constraints (parent_not_self, kind_status_check if it
-- doesn't reference status, etc.) are preserved.
-- ============================================================

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.cloud_vault_items'::regclass
      AND contype = 'c'
      AND EXISTS (
        SELECT 1
        FROM unnest(conkey) AS col_num
        JOIN pg_attribute a ON a.attrelid = conrelid AND a.attnum = col_num
        WHERE a.attname = 'status'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.cloud_vault_items DROP CONSTRAINT IF EXISTS %I', r.conname);
    RAISE NOTICE 'Dropped status-referencing constraint: %', r.conname;
  END LOOP;
END $$;

-- ============================================================
-- STEP 2: Status value migration
-- Map legacy status values to canonical values:
--   'ready'   -> 'complete'
--   'deleted' -> 'trashed'
-- Only update rows that have legacy values. If no legacy values
-- exist, this is a no-op.
-- ============================================================

UPDATE public.cloud_vault_items
  SET status = 'complete',
      updated_at = now()
  WHERE status = 'ready';

UPDATE public.cloud_vault_items
  SET status = 'trashed',
      updated_at = now()
  WHERE status = 'deleted';

-- ============================================================
-- STEP 3: Status constraint replacement
-- Add the canonical status constraint from migration 4.
-- ============================================================

ALTER TABLE public.cloud_vault_items
  ADD CONSTRAINT cloud_vault_items_status_check
    CHECK (status IN ('uploading', 'complete', 'deleting', 'trashed'));

-- Add canonical kind_status constraint
-- (Drop first in case it exists with a different definition)
ALTER TABLE public.cloud_vault_items
  DROP CONSTRAINT IF EXISTS cloud_vault_items_kind_status_check;

ALTER TABLE public.cloud_vault_items
  ADD CONSTRAINT cloud_vault_items_kind_status_check
    CHECK (
      (item_kind = 'folder' and status in ('complete', 'trashed') and chunk_count = 0 and data_length = 0)
      or (item_kind = 'file' and status in ('uploading', 'complete', 'deleting', 'trashed') and chunk_count > 0 and chunk_size = 4194304)
    );

-- ============================================================
-- STEP 4: Parent validation trigger (migration 4 version)
-- Replaces any existing validation trigger. Uses CREATE OR REPLACE
-- for the function and DROP/CREATE for the trigger.
-- ============================================================

CREATE OR REPLACE FUNCTION public.cloud_vault_validate_parent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
declare
  parent_kind text;
  creates_cycle boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended('cloud_vault_items parent validation', 0));
  if not new.parent_indexed then
    if new.parent_id is not null then
      raise exception 'unindexed vault items cannot set a parent reference';
    end if;
    return new;
  end if;

  if new.parent_id is null then
    return new;
  end if;

  if new.parent_id = new.id then
    raise exception 'a vault item cannot be its own parent';
  end if;

  select item_kind
    into parent_kind
    from public.cloud_vault_items
   where id = new.parent_id
     and owner_id = new.owner_id;

  if parent_kind is distinct from 'folder' then
    raise exception 'a vault parent reference must point to an existing folder';
  end if;

  with recursive ancestry(id, parent_id) as (
    select id, parent_id
      from public.cloud_vault_items
     where id = new.parent_id
       and owner_id = new.owner_id
    union all
    select parent.id, parent.parent_id
      from public.cloud_vault_items parent
      join ancestry on parent.id = ancestry.parent_id
     where parent.owner_id = new.owner_id
       and parent.parent_id is not null
  )
  select exists (select 1 from ancestry where id = new.id)
    into creates_cycle;

  if creates_cycle then
    raise exception 'vault folder relationships cannot contain cycles';
  end if;

  return new;
end; $$;


DROP TRIGGER IF EXISTS cloud_vault_validate_parent ON public.cloud_vault_items;

CREATE TRIGGER cloud_vault_validate_parent
  BEFORE INSERT OR UPDATE ON public.cloud_vault_items
  FOR EACH ROW EXECUTE FUNCTION public.cloud_vault_validate_parent();

-- ============================================================
-- STEP 5: Subtree sync trigger (migration 4 version)
-- Installs the missing subtree synchronization trigger.
-- ============================================================

CREATE OR REPLACE FUNCTION public.cloud_vault_sync_trash_subtree()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
declare
  root_id uuid;
  root_owner uuid;
  target_status text;
begin
  if tg_op = 'UPDATE' then
    root_id := coalesce(new.id, old.id);
    root_owner := coalesce(new.owner_id, old.owner_id);
    if (new.status = 'trashed' and old.status <> 'trashed')
       or (new.status = 'complete' and old.status = 'trashed') then
      target_status := new.status;
      update public.cloud_vault_items
         set status = target_status,
             updated_at = now()
       where owner_id = root_owner
         and id in (
           with recursive subtree(id) as (
             select id
               from public.cloud_vault_items
              where parent_id = root_id
                and owner_id = root_owner
             union
             select child.id
               from public.cloud_vault_items child
               join subtree on child.parent_id = subtree.id
           )
           select id from subtree
         )
         and status <> target_status;
    end if;
  end if;
  return new;
end; $$;


DROP TRIGGER IF EXISTS cloud_vault_sync_trash_subtree ON public.cloud_vault_items;

CREATE TRIGGER cloud_vault_sync_trash_subtree
  BEFORE UPDATE ON public.cloud_vault_items
  FOR EACH ROW EXECUTE FUNCTION public.cloud_vault_sync_trash_subtree();

-- ============================================================
-- STEP 6: Favorites unique constraint
-- Add primary key if not exists. If duplicate rows exist,
-- this will fail — which is the desired safe behavior.
-- ============================================================

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.cloud_vault_favorites'::regclass
      AND contype = 'p'
  ) THEN
    -- Check for duplicates before adding PK
    IF EXISTS (
      SELECT owner_id, item_id
      FROM public.cloud_vault_favorites
      GROUP BY owner_id, item_id
      HAVING count(*) > 1
    ) THEN
      RAISE EXCEPTION 'PREFLIGHT FAIL: duplicate favorites rows exist; cannot add primary key';
    END IF;
    -- Check for NULL values (PK requires NOT NULL)
    IF EXISTS (
      SELECT 1 FROM public.cloud_vault_favorites
      WHERE owner_id IS NULL OR item_id IS NULL
    ) THEN
      RAISE EXCEPTION 'PREFLIGHT FAIL: NULL owner_id or item_id in favorites; cannot add primary key';
    END IF;
    ALTER TABLE public.cloud_vault_favorites
      ADD CONSTRAINT cloud_vault_favorites_pkey PRIMARY KEY (owner_id, item_id);
  END IF;
END $$;

-- ============================================================
-- STEP 6b: Favorites RLS enforcement
-- Ensure RLS is enabled and forced on cloud_vault_favorites.
-- Create separate owner-only policies for each operation type.
-- This guards against Production missing RLS on this table.
-- ============================================================

ALTER TABLE public.cloud_vault_favorites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cloud_vault_favorites FORCE ROW LEVEL SECURITY;

-- Drop any existing policies to avoid duplicates
DROP POLICY IF EXISTS "owner manages vault favorites" ON public.cloud_vault_favorites;
DROP POLICY IF EXISTS "owner reads vault favorites" ON public.cloud_vault_favorites;
DROP POLICY IF EXISTS "owner inserts vault favorites" ON public.cloud_vault_favorites;
DROP POLICY IF EXISTS "owner updates vault favorites" ON public.cloud_vault_favorites;
DROP POLICY IF EXISTS "owner deletes vault favorites" ON public.cloud_vault_favorites;

-- Create separate owner-only policies for each operation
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

-- Revoke anon, grant authenticated
REVOKE ALL ON public.cloud_vault_favorites FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cloud_vault_favorites TO authenticated;

-- ============================================================
-- STEP 7: Missing indexes (idempotent)
-- Uses CREATE INDEX (not CONCURRENTLY) — acceptable for empty/small tables.
-- For large tables, use CREATE INDEX CONCURRENTLY outside a transaction.
-- ============================================================

CREATE INDEX IF NOT EXISTS cloud_vault_items_parent_lookup
  ON public.cloud_vault_items (owner_id, parent_id)
  WHERE parent_indexed;

CREATE INDEX IF NOT EXISTS cloud_vault_items_trash_lookup
  ON public.cloud_vault_items (owner_id)
  WHERE status = 'trashed';

CREATE INDEX IF NOT EXISTS cloud_vault_items_parent_lookup_all
  ON public.cloud_vault_items (owner_id, parent_id);

-- ============================================================
-- STEP 8: Parent-not-self constraint (if missing)
-- ============================================================

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.cloud_vault_items'::regclass
      AND conname = 'cloud_vault_items_parent_not_self'
  ) THEN
    ALTER TABLE public.cloud_vault_items
      ADD CONSTRAINT cloud_vault_items_parent_not_self
        CHECK (parent_id is null or parent_id <> id);
  END IF;
END $$;

-- ============================================================
-- STEP 9: folder_deletable security remediation
-- DO NOT drop automatically. Review function body first.
-- If the function is not needed, drop it:
--   DROP FUNCTION IF EXISTS public.folder_deletable(...);
-- If it is needed, convert to SECURITY INVOKER:
--   ALTER FUNCTION public.folder_deletable(...) SECURITY INVOKER;
--   ALTER FUNCTION public.folder_deletable(...) SET search_path = public, pg_temp;
-- ============================================================

-- (Intentionally left as a no-op. Owner must decide after reviewing the function body.)

COMMIT;

-- ============================================================
-- POST-MIGRATION VERIFICATION QUERIES
-- Run these after the migration to confirm success.
-- ============================================================

-- 1. Status constraint
-- SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
-- WHERE conrelid = 'public.cloud_vault_items'::regclass AND conname = 'cloud_vault_items_status_check';
-- Expected: CHECK (status = ANY (ARRAY['uploading'::text, 'complete'::text, 'deleting'::text, 'trashed'::text]))

-- 2. Triggers
-- SELECT trigger_name, event_manipulation, action_timing FROM information_schema.triggers
-- WHERE event_object_table = 'cloud_vault_items';
-- Expected: cloud_vault_validate_parent (INSERT/UPDATE, BEFORE), cloud_vault_sync_trash_subtree (UPDATE, BEFORE)

-- 3. Functions
-- SELECT proname, prosecdef, provolatile, proconfig FROM pg_proc
-- WHERE proname IN ('cloud_vault_validate_parent', 'cloud_vault_sync_trash_subtree');
-- Expected: prosecdef=false, provolatile='v', proconfig contains search_path=public, pg_temp

-- 4. Favorites PK
-- SELECT conname, contype FROM pg_constraint WHERE conrelid = 'public.cloud_vault_favorites'::regclass;
-- Expected: cloud_vault_favorites_pkey (contype='p')

-- 5. Indexes
-- SELECT indexname FROM pg_indexes WHERE tablename = 'cloud_vault_items';
-- Expected: cloud_vault_items_parent_lookup, cloud_vault_items_trash_lookup, cloud_vault_items_parent_lookup_all

-- 6. Status values (should be empty if Production was empty)
-- SELECT status, count(*) FROM public.cloud_vault_items GROUP BY status;
-- Expected: no rows (empty table) or only 'complete'/'trashed' values

-- 7. folder_deletable (if still present)
-- SELECT proname, prosecdef, provolatile, proconfig FROM pg_proc WHERE proname = 'folder_deletable';
-- Expected: either not present (dropped) or prosecdef=false (converted to INVOKER)

-- 8. Unrelated constraints preserved
-- SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
-- WHERE conrelid = 'public.cloud_vault_items'::regclass AND contype = 'c';
-- Expected: cloud_vault_items_status_check, cloud_vault_items_kind_status_check, cloud_vault_items_parent_not_self
-- (No other check constraints should have been dropped)
