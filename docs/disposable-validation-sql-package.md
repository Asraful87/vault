# Phase 4.2.7 — Corrected Disposable Validation SQL Package (Final)

**Target disposable project:** xuuunuwwfvancmbqmdot
**Production project:** zbqqrgfnerqrwesfxnnl (DO NOT TOUCH)
**Dev project:** yiwamyomwnejkwhpugcq (DO NOT TOUCH)

## Safety Confirmation

Before executing ANY SQL, verify:
1. You are logged into Supabase Dashboard
2. You selected project: xuuunuwwfvancmbqmdot
3. The project URL contains: xuuunuwwfvancmbqmdot
4. This is NOT zbqqrgfnerqrwesfxnnl or yiwamyomwnejkwhpugcq

---

## PART 0: Pre-Execution Baseline Verification

`sql
-- Verify project identity
SELECT current_database(), current_user;

-- Verify no cloud_vault tables exist yet (should return 0 rows)
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public' AND table_name LIKE 'cloud_vault_%';
`

**Expected:** 0 rows. If any rows exist, STOP.

---

## PART 1: Apply Base Migrations 1-2

### Step 1.1: Apply Migration 1
Run entire contents of: supabase/migrations/20261221173500_initial_vault_schema.sql
**Expected:** No errors. 8 local vault tables created.

### Step 1.2: Apply Migration 2
Run entire contents of: supabase/migrations/20261221221300_cloud_mvp.sql
**Expected:** No errors. 3 cloud tables, RLS, policies, grants.

### Step 1.3: Verify Baseline
`sql
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public' AND table_name LIKE 'cloud_vault_%'
ORDER BY table_name;
-- Expected: cloud_vault_config, cloud_vault_items, cloud_vault_chunks

SELECT schemaname, tablename, rowsecurity, forcerowsecurity
FROM pg_tables
WHERE schemaname = 'public' AND tablename LIKE 'cloud_vault_%';
-- Expected: 3 rows, all rowsecurity=true

SELECT tablename, policyname FROM pg_policies
WHERE schemaname = 'public' AND tablename LIKE 'cloud_vault_%';
-- Expected: 3 policies (owner manages vault config/items/chunks)
`

**STOP if any fail.**

---

## PART 2: Simulate Legacy Production Schema

### Step 2.1: Add parent columns
`sql
ALTER TABLE public.cloud_vault_items
  ADD COLUMN parent_id uuid,
  ADD COLUMN parent_indexed boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT cloud_vault_items_parent_not_self
    CHECK (parent_id IS NULL OR parent_id <> id);
`

### Step 2.2: Replace status constraint (ready/deleted)
`sql
-- Migration 2's inline CHECK creates a constraint named cloud_vault_items_status_check
-- (PostgreSQL auto-names column-level CHECK constraints as {table}_{column}_check)
ALTER TABLE public.cloud_vault_items
  DROP CONSTRAINT IF EXISTS cloud_vault_items_status_check;

ALTER TABLE public.cloud_vault_items
  ADD CONSTRAINT cloud_vault_items_status_check
    CHECK (status IN ('uploading', 'ready', 'deleting', 'deleted'));
`

### Step 2.3: Create legacy folder_deletable (SECURITY DEFINER)
`sql
CREATE OR REPLACE FUNCTION public.folder_deletable(item_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS 
BEGIN
  RETURN true;
END;
;
`

### Step 2.4: Create favorites table WITHOUT PK
`sql
CREATE TABLE IF NOT EXISTS public.cloud_vault_favorites (
  owner_id uuid NOT NULL,
  item_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
`

### Step 2.5: Verify legacy simulation
`sql
SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'public.cloud_vault_items'::regclass AND contype = 'c';
-- Expected: status_check (ready/deleted), parent_not_self, kind/status combined check

SELECT proname, prosecdef FROM pg_proc WHERE proname = 'folder_deletable';
-- Expected: folder_deletable, prosecdef=true

SELECT conname, contype FROM pg_constraint
WHERE conrelid = 'public.cloud_vault_favorites'::regclass;
-- Expected: no rows (no PK)
`

**STOP if any fail.**

---

## PART 3: Apply Reconciliation Migration

### Step 3.1: Run migration
Copy-paste and run ENTIRE contents of:
supabase/migrations/20261226000000_cloud_reconciliation.sql

**Expected:** No errors. Transaction commits. RAISE NOTICE messages may appear.

### Step 3.2: Verify migration applied
`sql
SELECT trigger_name, event_manipulation, action_timing
FROM information_schema.triggers
WHERE event_object_table = 'cloud_vault_items';
-- Expected: cloud_vault_validate_parent (INSERT/UPDATE, BEFORE), cloud_vault_sync_trash_subtree (UPDATE, BEFORE)

SELECT proname, prosecdef, provolatile FROM pg_proc
WHERE proname IN ('cloud_vault_validate_parent', 'cloud_vault_sync_trash_subtree');
-- Expected: both present, prosecdef=false, provolatile='v'

SELECT conname, contype FROM pg_constraint
WHERE conrelid = 'public.cloud_vault_favorites'::regclass;
-- Expected: cloud_vault_favorites_pkey (contype='p')
`

**STOP if any fail.**

---

## PART 4: 13 Verification Tests

### Test 1: Migration applies successfully
**Method:** Verified in Step 3.1 (no errors).
**Expected:** PASS

### Test 2: SQL syntax valid
**Method:** Verified in Step 3.1 (no parse errors).
**Expected:** PASS

### Test 3: Status constraints canonical
`sql
SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'public.cloud_vault_items'::regclass
  AND conname = 'cloud_vault_items_status_check';
`
**Expected:** CHECK (status = ANY (ARRAY['uploading'::text, 'complete'::text, 'deleting'::text, 'trashed'::text]))
**PASS if:** Output matches.

### Test 4: Legacy status mapping
`sql
SELECT status, count(*) FROM public.cloud_vault_items GROUP BY status;
`
**Expected:** No rows (empty table). If rows exist, only canonical values.
**PASS if:** No 'ready' or 'deleted' values.

### Test 5: Unexpected statuses fail safely
`sql
-- This will fail on FK constraint (owner_id doesn't exist in auth.users)
-- To test the status CHECK constraint specifically, we need a valid owner.
-- Use SET session_replication_role = replica to bypass FK temporarily:
SET session_replication_role = replica;
INSERT INTO public.cloud_vault_items (id, owner_id, item_kind, encrypted_metadata, metadata_iv, status)
VALUES (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'file', 'test', 'iv', 'invalid_status');
SET session_replication_role = default;
`
**Expected:** ERROR: new row violates check constraint "cloud_vault_items_status_check"
**PASS if:** Fails with status constraint violation (not FK or other error).
**Cleanup:** (none needed — INSERT failed)

### Test 6: Unrelated constraints preserved
`sql
SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'public.cloud_vault_items'::regclass AND contype = 'c';
`
**Expected:** cloud_vault_items_status_check, cloud_vault_items_kind_status_check, cloud_vault_items_parent_not_self
**PASS if:** All three present. No extra constraints dropped.

### Test 7: Parent validation rejects invalid
`sql
SET session_replication_role = replica;

-- Insert a folder
INSERT INTO public.cloud_vault_items (id, owner_id, item_kind, encrypted_metadata, metadata_iv, status, parent_indexed)
VALUES ('11111111-1111-1111-1111-111111111111', '00000000-0000-0000-0000-000000000000', 'folder', 'meta', 'iv', 'complete', true);

-- Try to create a file with invalid parent (should FAIL)
INSERT INTO public.cloud_vault_items (id, owner_id, item_kind, encrypted_metadata, metadata_iv, status, parent_id, parent_indexed, chunk_count, chunk_size, data_length)
VALUES ('22222222-2222-2222-2222-222222222222', '00000000-0000-0000-0000-000000000000', 'file', 'meta', 'iv', 'complete', '99999999-9999-9999-9999-999999999999', true, 1, 4194304, 100);

SET session_replication_role = default;
`
**Expected:** Second INSERT fails with "a vault parent reference must point to an existing folder"
**PASS if:** Operation fails with correct error message.
**Cleanup:**
`sql
SET session_replication_role = replica;
DELETE FROM public.cloud_vault_items WHERE owner_id = '00000000-0000-0000-0000-000000000000';
SET session_replication_role = default;
`

### Test 8: Cycle prevention
`sql
SET session_replication_role = replica;

-- Create folder A
INSERT INTO public.cloud_vault_items (id, owner_id, item_kind, encrypted_metadata, metadata_iv, status, parent_indexed)
VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '00000000-0000-0000-0000-000000000000', 'folder', 'meta', 'iv', 'complete', true);

-- Create folder B with parent A
INSERT INTO public.cloud_vault_items (id, owner_id, item_kind, encrypted_metadata, metadata_iv, status, parent_id, parent_indexed)
VALUES ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '00000000-0000-0000-0000-000000000000', 'folder', 'meta', 'iv', 'complete', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', true);

-- Try to make A's parent = B (cycle) — should FAIL
UPDATE public.cloud_vault_items SET parent_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', parent_indexed = true
WHERE id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

SET session_replication_role = default;
`
**Expected:** UPDATE fails with "vault folder relationships cannot contain cycles"
**PASS if:** Operation fails with correct error message.
**Cleanup:**
`sql
SET session_replication_role = replica;
DELETE FROM public.cloud_vault_items WHERE owner_id = '00000000-0000-0000-0000-000000000000';
SET session_replication_role = default;
`

### Test 9: Folder trash works (subtree sync)
`sql
SET session_replication_role = replica;

INSERT INTO public.cloud_vault_items (id, owner_id, item_kind, encrypted_metadata, metadata_iv, status, parent_indexed)
VALUES ('f0000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000000', 'folder', 'meta', 'iv', 'complete', true);

INSERT INTO public.cloud_vault_items (id, owner_id, item_kind, encrypted_metadata, metadata_iv, status, parent_id, parent_indexed, chunk_count, chunk_size, data_length)
VALUES ('f1111111-1111-1111-1111-111111111111', '00000000-0000-0000-0000-000000000000', 'file', 'meta', 'iv', 'complete', 'f0000000-0000-0000-0000-000000000000', true, 1, 4194304, 100);

INSERT INTO public.cloud_vault_items (id, owner_id, item_kind, encrypted_metadata, metadata_iv, status, parent_id, parent_indexed, chunk_count, chunk_size, data_length)
VALUES ('f2222222-2222-2222-2222-222222222222', '00000000-0000-0000-0000-000000000000', 'file', 'meta', 'iv', 'complete', 'f0000000-0000-0000-0000-000000000000', true, 1, 4194304, 100);

UPDATE public.cloud_vault_items SET status = 'trashed' WHERE id = 'f0000000-0000-0000-0000-000000000000';

SELECT id, status FROM public.cloud_vault_items WHERE id IN ('f0000000-0000-0000-0000-000000000000', 'f1111111-1111-1111-1111-111111111111', 'f2222222-2222-2222-2222-222222222222');

SET session_replication_role = default;
`
**Expected:** All three rows show status = 'trashed'
**PASS if:** Folder and both children are trashed.

### Test 10: Folder restore works
`sql
SET session_replication_role = replica;

UPDATE public.cloud_vault_items SET status = 'complete' WHERE id = 'f0000000-0000-0000-0000-000000000000';

SELECT id, status FROM public.cloud_vault_items WHERE id IN ('f0000000-0000-0000-0000-000000000000', 'f1111111-1111-1111-1111-111111111111', 'f2222222-2222-2222-2222-222222222222');

SET session_replication_role = default;
`
**Expected:** All three rows show status = 'complete'
**PASS if:** Folder and both children are restored.

**Cleanup:**
`sql
SET session_replication_role = replica;
DELETE FROM public.cloud_vault_items WHERE owner_id = '00000000-0000-0000-0000-000000000000';
SET session_replication_role = default;
`

### Test 11: Independently trashed descendant
`sql
SET session_replication_role = replica;

INSERT INTO public.cloud_vault_items (id, owner_id, item_kind, encrypted_metadata, metadata_iv, status, parent_indexed)
VALUES ('p0000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000000', 'folder', 'meta', 'iv', 'complete', true);

INSERT INTO public.cloud_vault_items (id, owner_id, item_kind, encrypted_metadata, metadata_iv, status, parent_id, parent_indexed, chunk_count, chunk_size, data_length)
VALUES ('p1111111-1111-1111-1111-111111111111', '00000000-0000-0000-0000-000000000000', 'file', 'meta', 'iv', 'complete', 'p0000000-0000-0000-0000-000000000000', true, 1, 4194304, 100);

INSERT INTO public.cloud_vault_items (id, owner_id, item_kind, encrypted_metadata, metadata_iv, status, parent_id, parent_indexed, chunk_count, chunk_size, data_length)
VALUES ('p2222222-2222-2222-2222-222222222222', '00000000-0000-0000-0000-000000000000', 'file', 'meta', 'iv', 'complete', 'p0000000-0000-0000-0000-000000000000', true, 1, 4194304, 100);

-- Independently trash child p1
UPDATE public.cloud_vault_items SET status = 'trashed' WHERE id = 'p1111111-1111-1111-1111-111111111111';

-- Trash parent
UPDATE public.cloud_vault_items SET status = 'trashed' WHERE id = 'p0000000-0000-0000-0000-000000000000';

-- Verify all trashed
SELECT id, status FROM public.cloud_vault_items WHERE id IN ('p0000000-0000-0000-0000-000000000000', 'p1111111-1111-1111-1111-111111111111', 'p2222222-2222-2222-2222-222222222222');

-- Restore parent (trigger restores ALL descendants to complete)
UPDATE public.cloud_vault_items SET status = 'complete' WHERE id = 'p0000000-0000-0000-0000-000000000000';

-- Verify all become complete (including p1)
SELECT id, status FROM public.cloud_vault_items WHERE id IN ('p0000000-0000-0000-0000-000000000000', 'p1111111-1111-1111-1111-111111111111', 'p2222222-2222-2222-2222-222222222222');

SET session_replication_role = default;
`
**Expected:** After restore, ALL three are 'complete' (including p1 which was independently trashed).
**PASS if:** All three become 'complete' — this documents the known DB-level limitation.
**NOTE:** Worker code (line 957) blocks restore if any descendant is not 'trashed', so this scenario is handled at the application level.

**Cleanup:**
`sql
SET session_replication_role = replica;
DELETE FROM public.cloud_vault_items WHERE owner_id = '00000000-0000-0000-0000-000000000000';
SET session_replication_role = default;
`

### Test 12: Favorites uniqueness
`sql
SET session_replication_role = replica;

-- Insert a favorite
INSERT INTO public.cloud_vault_favorites (owner_id, item_id)
VALUES ('00000000-0000-0000-0000-000000000000', '11111111-1111-1111-1111-111111111111');

-- Try to insert duplicate (should FAIL)
INSERT INTO public.cloud_vault_favorites (owner_id, item_id)
VALUES ('00000000-0000-0000-0000-000000000000', '11111111-1111-1111-1111-111111111111');

SET session_replication_role = default;
`
**Expected:** Second INSERT fails with unique violation (primary key constraint)
**PASS if:** Operation fails with PK violation.

**Cleanup:**
`sql
SET session_replication_role = replica;
DELETE FROM public.cloud_vault_favorites WHERE owner_id = '00000000-0000-0000-0000-000000000000';
SET session_replication_role = default;
`

### Test 13: RLS/owner isolation
`sql
-- Verify RLS is enabled and forced on all cloud tables
SELECT n.nspname AS schemaname, c.relname AS tablename,
       c.relrowsecurity AS rowsecurity, c.relforcerowsecurity AS forcerowsecurity
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relname LIKE 'cloud_vault_%' AND c.relkind = 'r';

-- Verify policies exist and are owner-scoped
SELECT tablename, policyname, cmd, roles, qual
FROM pg_policies
WHERE schemaname = 'public' AND tablename LIKE 'cloud_vault_%';
`
**Expected:** All tables have rowsecurity=true and forcerowsecurity=true; policies use owner_id = auth.uid()
**PASS if:** RLS enabled+forced on all tables; policies reference auth.uid().

**LIMITATION:** This verifies RLS configuration, not runtime enforcement. True owner-isolation requires authenticated SDK sessions.

---

### Test 14: Favorites RLS policies (Step 6b verification)

**Step A — Verify 4 separate policies exist:**
```sql
SELECT policyname, cmd, roles, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'cloud_vault_favorites'
ORDER BY policyname;
```
**Expected:** 4 rows:
- `owner deletes vault favorites` (DELETE, authenticated)
- `owner inserts vault favorites` (INSERT, authenticated)
- `owner reads vault favorites` (SELECT, authenticated)
- `owner updates vault favorites` (UPDATE, authenticated)

**PASS if:** All 4 policies exist with correct cmd and roles.

**Step B — Verify RLS enabled and forced:**
```sql
SELECT c.relname AS tablename, c.relrowsecurity AS rowsecurity, c.relforcerowsecurity AS forcerowsecurity
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relname = 'cloud_vault_favorites';
```
**Expected:** rowsecurity=true, forcerowsecurity=true
**PASS if:** Both true.

**Step C — Verify anon revoked, authenticated granted:**
```sql
SELECT grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND table_name = 'cloud_vault_favorites'
ORDER BY grantee, privilege_type;
```
**Expected:** authenticated has SELECT, INSERT, UPDATE, DELETE. anon has no grants.
**PASS if:** authenticated has all 4 privileges; anon has none.

---

### Test 15: Two-User Authenticated RLS Isolation (Runtime Proof)

**IMPORTANT:** This test CANNOT be performed in the SQL Editor as postgres. It requires real authenticated sessions via the Supabase client SDK (or the application itself).

**Setup:**
1. Create two test users in Supabase Auth (e.g., `test-a@example.com` and `test-b@example.com`)
2. Sign in as User A, create a favorite (via the app or SDK)
3. Sign in as User B, create a favorite (via the app or SDK)

**Verification (via SDK or app):**

| Scenario | User A Session | User B Session | Expected |
|---|---|---|---|
| Read favorites | SELECT → sees only A's | SELECT → sees only B's | Isolation |
| Insert favorite for B's item | INSERT with B's owner_id → 403/RLS deny | — | Blocked |
| Update B's favorite | UPDATE B's row → 0 rows affected | — | Blocked |
| Delete B's favorite | DELETE B's row → 0 rows affected | — | Blocked |

**PASS if:** User A cannot read/modify User B's favorites and vice versa.

**LIMITATION:** This requires authenticated SDK sessions, not SQL Editor. The SQL Editor runs as postgres superuser which bypasses RLS.

---

## PART 5: Post-Migration Verification (9 Queries)

Run these 9 queries after all tests to confirm final state:

`sql
-- 1. Status constraint
SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
WHERE conrelid = 'public.cloud_vault_items'::regclass AND conname = 'cloud_vault_items_status_check';
-- Expected: CHECK (status = ANY (ARRAY['uploading'::text, 'complete'::text, 'deleting'::text, 'trashed'::text]))

-- 2. Triggers
SELECT trigger_name, event_manipulation, action_timing FROM information_schema.triggers
WHERE event_object_table = 'cloud_vault_items';
-- Expected: cloud_vault_validate_parent (INSERT/UPDATE, BEFORE), cloud_vault_sync_trash_subtree (UPDATE, BEFORE)

-- 3. Functions
SELECT proname, prosecdef, provolatile, proconfig FROM pg_proc
WHERE proname IN ('cloud_vault_validate_parent', 'cloud_vault_sync_trash_subtree');
-- Expected: prosecdef=false, provolatile='v', proconfig contains search_path=public, pg_temp

-- 4. Favorites PK
SELECT conname, contype FROM pg_constraint WHERE conrelid = 'public.cloud_vault_favorites'::regclass;
-- Expected: cloud_vault_favorites_pkey (contype='p')

-- 5. Indexes
SELECT indexname FROM pg_indexes WHERE tablename = 'cloud_vault_items';
-- Expected: cloud_vault_items_parent_lookup, cloud_vault_items_trash_lookup, cloud_vault_items_parent_lookup_all

-- 6. Status values
SELECT status, count(*) FROM public.cloud_vault_items GROUP BY status;
-- Expected: no rows OR only 'complete'/'trashed'/'uploading'/'deleting'

-- 7. folder_deletable (if still present)
SELECT proname, prosecdef, provolatile, proconfig FROM pg_proc WHERE proname = 'folder_deletable';
-- Expected: either not present (dropped) or prosecdef=false (converted to INVOKER)

-- 8. Unrelated constraints preserved
SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
WHERE conrelid = 'public.cloud_vault_items'::regclass AND contype = 'c';
-- Expected: cloud_vault_items_status_check, cloud_vault_items_kind_status_check, cloud_vault_items_parent_not_self

-- 9. Favorites RLS policies (Step 6b)
SELECT policyname, cmd, roles FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'cloud_vault_favorites'
ORDER BY policyname;
-- Expected: 4 rows (owner reads/inserts/updates/deletes vault favorites), all authenticated
`

---

## Cleanup (After All Tests)

`sql
SET session_replication_role = replica;
DELETE FROM public.cloud_vault_items WHERE owner_id = '00000000-0000-0000-0000-000000000000';
DELETE FROM public.cloud_vault_favorites WHERE owner_id = '00000000-0000-0000-0000-000000000000';
SET session_replication_role = default;

SELECT 'cloud_vault_items' AS tbl, count(*) FROM public.cloud_vault_items
UNION ALL
SELECT 'cloud_vault_favorites', count(*) FROM public.cloud_vault_favorites;
-- Expected: both 0
`

---

## Known Limitations

1. **RLS test:** Verifies configuration, not runtime enforcement. True owner-isolation requires authenticated SDK sessions.
2. **Independently trashed descendant:** DB trigger restores all descendants on parent restore. Worker blocks this at application level (line 957).
3. **Status mapping is lossy:** ready→complete, deleted→trashed cannot be reversed. Production is reportedly empty.
4. **folder_deletable:** Not reviewed or modified. Requires owner action.
5. **Non-concurrent index creation:** Acceptable for empty/small tables.
6. **FK bypass via session_replication_role:** Tests use SET session_replication_role = replica to bypass FK constraints. This is a testing technique only, not a production pattern.

---

## What to Report Back

For each of the 13 tests + 8 verification queries: **PASS** or **FAIL** (with error message if FAIL).

For Test 11: Report whether all descendants became 'complete' after parent restore.

**Do NOT share:** Passwords, connection strings, or any credentials.