# Disposable Project Validation Plan

**Purpose:** Test the reconciliation migration on a disposable Supabase project before applying to Production.
**Status:** PLAN — not executed
**Target:** Disposable Supabase project (free tier)

---

## Setup

1. Create a new Supabase project (free tier) — name: ault-recon-test
2. Note the project ref and connection string
3. Create a new R2 bucket: ault-recon-test (optional, for R2 testing)

## Test Sequence

### Test 1: Base migrations (1-2)
- Apply 20261221173500_initial_vault_schema.sql (local vault)
- Apply 20261221221300_cloud_mvp.sql (cloud MVP)
- Verify: 4 cloud tables exist, RLS enabled, policies present

### Test 2: Simulate legacy Production schema
Apply these SQL statements to simulate Production's current state:
`sql
-- Add parent columns (as migration 3 does)
ALTER TABLE public.cloud_vault_items
  ADD COLUMN parent_id uuid,
  ADD COLUMN parent_indexed boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT cloud_vault_items_parent_not_self
    CHECK (parent_id IS NULL OR parent_id <> id);

-- Create legacy status constraint (ready/deleted instead of complete/trashed)
ALTER TABLE public.cloud_vault_items
  DROP CONSTRAINT IF EXISTS cloud_vault_items_status_check;
ALTER TABLE public.cloud_vault_items
  ADD CONSTRAINT cloud_vault_items_status_check
    CHECK (status IN ('uploading', 'ready', 'deleting', 'deleted'));

-- Create legacy folder_deletable function (SECURITY DEFINER)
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

-- Create legacy triggers
CREATE TRIGGER revision
  BEFORE UPDATE ON public.cloud_vault_items
  FOR EACH ROW EXECUTE FUNCTION public.cloud_vault_sync_updated_at(); -- or similar

-- Create favorites table WITHOUT unique constraint
CREATE TABLE IF NOT EXISTS public.cloud_vault_favorites (
  owner_id uuid NOT NULL,
  item_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- (No PK constraint)
`

### Test 3: Apply reconciliation migration
- Run 20261228000000_cloud_reconciliation.sql
- Verify: no errors, transaction commits

### Test 4: Verify schema state
Run all 9 verification queries from Phase 4.2.3.3:
- Tables: 4 present
- Columns: parent_id, parent_indexed present
- Constraints: status allows uploading/complete/deleting/trashed
- Triggers: cloud_vault_validate_parent, cloud_vault_sync_trash_subtree
- Functions: cloud_vault_validate_parent (INVOKER), cloud_vault_sync_trash_subtree (INVOKER)
- RLS: enabled + forced
- Policies: 5 owner-only
- Indexes: 3 present
- Security attributes: prosecdef=false, provolatile='v'

### Test 5: Status transitions
`sql
-- Insert a test item with 'ready' status (should be migrated to 'complete')
-- Insert a test item with 'deleted' status (should be migrated to 'trashed')
-- Verify: SELECT status FROM cloud_vault_items WHERE ... returns 'complete'/'trashed'
`

### Test 6: Parent validation
- Insert a folder (status='complete', item_kind='folder')
- Insert a file (status='complete', item_kind='file') with parent_id = folder.id, parent_indexed=true
- Verify: trigger allows this (folder is valid parent)
- Try: insert a file with parent_id = itself → should fail (self-parent)
- Try: create a cycle (A→B→A) → should fail (cycle detection)

### Test 7: Cycle prevention (negative test)
`sql
-- Create folder A
-- Create folder B with parent_id = A
-- Try to update A's parent_id to B → should fail (cycle)
`

### Test 8: Folder trash and restore
- Create a folder with 2 child files
- Trash the folder
- Verify: folder status = 'trashed', both children = 'trashed'
- Restore the folder
- Verify: folder status = 'complete', both children = 'complete'

### Test 9: Favorites uniqueness
- Insert a favorite row
- Try to insert the same (owner_id, item_id) again → should fail (PK constraint)
- Delete the favorite → should succeed

### Test 10: RLS and authorization
- Create two test users (owner + non-owner)
- As owner: verify can read/write own items
- As non-owner: verify cannot read/write owner's items
- Verify FORCE RLS prevents bypass

### Test 11: Function security attributes
- Verify cloud_vault_validate_parent: prosecdef=false, provolatile='v', search_path=public,pg_temp
- Verify cloud_vault_sync_trash_subtree: same
- Verify folder_deletable: if still present, document its security attributes

### Test 12: Existing trigger behavior
- Verify revision trigger still fires (if retained)
- Verify updated_at trigger still fires
- Verify cloud_vault_validate_parent fires on INSERT and UPDATE
- Verify cloud_vault_sync_trash_subtree fires on UPDATE

### Test 13: Application compatibility
- Point the app at the disposable project (update .env)
- Login and unlock
- List items (should work, no 502)
- Upload a file
- Download the file
- Rename the file
- Create a folder, move file into it
- Favorite the file
- Trash the file, verify subtree
- Restore the file
- Logout and re-login

### Cleanup
1. Delete the disposable Supabase project
2. Delete the disposable R2 bucket
3. Remove temporary .env files
4. Report all test results

## Expected Results

| Test | Expected |
|---|---|
| 1. Base migrations | PASS |
| 2. Simulate legacy schema | PASS |
| 3. Reconciliation migration | PASS (no errors) |
| 4. Schema verification | All objects present and correct |
| 5. Status transitions | ready→complete, deleted→trashed |
| 6. Parent validation | Valid parents accepted, invalid rejected |
| 7. Cycle prevention | Cycles rejected |
| 8. Folder trash/restore | Descendants synced |
| 9. Favorites uniqueness | Duplicates rejected |
| 10. RLS/authorization | Owner-only access enforced |
| 11. Function security | INVOKER, VOLATILE, correct search_path |
| 12. Existing triggers | Still functional |
| 13. Application compatibility | All operations work |

## Rollback Test
- After reconciliation, apply a rollback migration
- Verify: triggers dropped, functions dropped, status constraint restored to legacy values
- Verify: application fails as expected (no complete/trashed status)
- This confirms the reconciliation migration is reversible

## Notes
- Do NOT use Production credentials or link CLI to Production
- Do NOT use real user data
- Use clearly identifiable disposable test files
- Document all results for the final report