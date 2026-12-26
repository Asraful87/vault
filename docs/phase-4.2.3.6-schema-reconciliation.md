# Phase 4.2.3.6 — Production Schema Origin Investigation & Reconciliation Design

**Status:** READ-ONLY investigation — no Production changes made
**Target:** https://asrf.me
**Production project ref:** zbqqrgfnerqrwesfxnnl

---

## 1. Root Cause with Evidence

### Evidence Summary

The Production database schema does NOT match the repository migrations or the application code. The Production schema appears to be from an **older or alternative version** of the application that predates migrations 3 and 4.

**Key evidence:**

1. **Status constraint mismatch:** Production uses uploading/ready/deleting/deleted; application code expects uploading/complete/deleting/trashed. The Worker code references 'complete' (15+ locations) and 'trashed' (8+ locations). Production's eady/deleted values will cause all item listing, trash, and restore operations to fail.

2. **Missing triggers:** Production has evision + updated_at triggers; application expects cloud_vault_validate_parent (BEFORE INSERT OR UPDATE) and cloud_vault_sync_trash_subtree (BEFORE UPDATE). Without these, parent validation, cycle detection, and subtree sync are not enforced at the database level.

3. **Missing functions:** Production has older_deletable (SECURITY DEFINER); application expects cloud_vault_validate_parent (INVOKER, advisory lock) and cloud_vault_sync_trash_subtree (INVOKER). The older_deletable function is not referenced anywhere in the current application code.

4. **Missing favorites unique constraint:** Production has no unique constraint on (owner_id, item_id) in cloud_vault_favorites. Migration 4 defines PRIMARY KEY (owner_id, item_id). Without this, duplicate favorites can be inserted.

5. **SECURITY DEFINER function:** older_deletable runs with elevated privileges (function owner's permissions, not caller's), bypassing RLS. This is a security concern.

### Schema Origin Assessment

**Most likely origin:** Production was created from an earlier version of the application (before migrations 3 and 4 were written). The schema evolution appears to be:

1. **Migration 1** (local vault) — applied ✅
2. **Migration 2** (cloud MVP) — applied ✅ (base tables, RLS, policies)
3. **An alternative or older "delete safety" migration** — applied instead of migration 3. This created parent_id, parent_indexed (NOT NULL) but used eady/deleted status values and older_deletable function instead of the migration 3 objects.
4. **Migration 4** — NOT applied. Production lacks 	rashed status, cloud_vault_favorites PK, move-friendly parent trigger, and subtree sync trigger. (Wait — user said favorites table exists. So migration 4 was partially applied? Or an alternative version was used.)

**Uncertainty:** The exact origin cannot be determined without examining migration history (Supabase Dashboard → Database → Migrations) or Git history of earlier schema versions. The Production schema may have been created manually or from a different migration set that was later replaced by migrations 3 and 4.

---

## 2. Actual Schema Inventory (from owner-reported inspection)

### Tables
| Table | Present? | Notes |
|---|---|---|
| cloud_vault_config | ✅ | |
| cloud_vault_items | ✅ | Has parent_id, parent_indexed (NOT NULL) |
| cloud_vault_chunks | ✅ | |
| cloud_vault_favorites | ✅ | Missing unique constraint on (owner_id, item_id) |

### Columns (cloud_vault_items)
| Column | Type | Nullability | Default | Match? |
|---|---|---|---|---|
| id | uuid | NOT NULL | | ✅ |
| owner_id | uuid | NOT NULL | | ✅ |
| item_kind | text | NOT NULL | | ✅ |
| encrypted_metadata | text | NOT NULL | | ✅ |
| metadata_iv | text | NOT NULL | | ✅ |
| status | text | NOT NULL | | ❌ Constraint uses ready/deleted instead of complete/trashed |
| chunk_count | integer | NOT NULL | 0 | ✅ |
| chunk_size | integer | NOT NULL | 0 | ✅ |
| data_length | bigint | NOT NULL | 0 | ✅ |
| parent_id | uuid | NULL | | ✅ |
| parent_indexed | boolean | NOT NULL | false | ✅ |
| created_at | timestamptz | NOT NULL | now() | ✅ |
| updated_at | timestamptz | NOT NULL | now() | ✅ |

### Constraints
| Constraint | Expected (M3/M4) | Production Actual | Match? |
|---|---|---|---|
| status check | uploading/complete/deleting/trashed | uploading/ready/deleting/deleted | ❌ |
| kind_status check | folder: complete/trashed; file: uploading/complete/deleting/trashed | Unknown (needs verification) | ⚠️ |
| parent_not_self | parent_id IS NULL OR parent_id <> id | Unknown (needs verification) | ⚠️ |

### Triggers
| Trigger | Expected (M3/M4) | Production Actual | Match? |
|---|---|---|---|
| cloud_vault_validate_parent | BEFORE INSERT OR UPDATE | ❌ Missing (has evision + updated_at) | ❌ |
| cloud_vault_sync_trash_subtree | BEFORE UPDATE | ❌ Missing | ❌ |

### Functions
| Function | Expected (M3/M4) | Production Actual | Match? |
|---|---|---|---|
| cloud_vault_validate_parent() | INVOKER, advisory lock, cycle detection | ❌ Missing | ❌ |
| cloud_vault_sync_trash_subtree() | INVOKER, subtree sync | ❌ Missing | ❌ |
| folder_deletable | Not in migrations | SECURITY DEFINER | ⚠️ Unexpected |

### RLS & Policies
| Item | Expected | Production Actual | Match? |
|---|---|---|---|
| RLS enabled | ✅ | ✅ | ✅ |
| FORCE RLS | ✅ | ✅ | ✅ |
| Owner-only policies (5) | ✅ | ✅ (5 policies) | ✅ |
| Favorites unique constraint | PK (owner_id, item_id) | ❌ Missing | ❌ |

### Indexes
| Index | Expected (M3/M4) | Production Actual | Match? |
|---|---|---|---|
| cloud_vault_items_parent_lookup | WHERE parent_indexed | Unknown (needs verification) | ⚠️ |
| cloud_vault_items_trash_lookup | WHERE status='trashed' | Unknown (needs verification) | ⚠️ |
| cloud_vault_items_parent_lookup_all | (owner_id, parent_id) | Unknown (needs verification) | ⚠️ |

---

## 3. Application Compatibility Matrix

### Worker Status Value References

| Worker Code Location | Status Value Used | Production Allows? | Impact if Mismatch |
|---|---|---|---|
| Line 33: type definition | 'uploading' \| 'complete' \| 'deleting' \| 'trashed' | ❌ (eady/deleted) | TypeScript type mismatch (compile-time, not runtime) |
| Line 115: assertParentFolder | parent.status !== 'complete' | ❌ | Parent folder check always fails |
| Line 387: removeItem (folder) | item.status !== 'complete' | ❌ | Folder deletion blocked |
| Line 421-422: removeItem (file) | status=eq.complete filter | ❌ | File deletion query returns 0 rows |
| Line 589: items GET | status === 'complete' \|\| 'deleting' | ❌ | No items listed (all filtered out) |
| Line 629: upload complete | current.status === 'complete' | ❌ | Upload completion check fails |
| Line 644: upload complete | status: 'complete' | ❌ | INSERT fails (constraint violation) |
| Line 725: move (indexed) | item.status !== 'complete' | ❌ | Move blocked |
| Line 767-768: rename | status=eq.complete filter | ❌ | Rename blocked |
| Line 848: download chunk | item.status !== 'complete' | ❌ | Download blocked |
| Line 878: favorites list | status=eq.complete filter | ❌ | Favorites list returns 0 items |
| Line 886: favorite toggle | status !== 'complete' | ❌ | Favorite toggle blocked |
| Line 924: trash | status !== 'complete' | ❌ | Trash blocked |
| Line 930: trash (subtree) | ow.status !== 'complete' | ❌ | Trash blocked |
| Line 936: trash (subtree) | status: 'trashed' | ❌ | INSERT fails (constraint violation) |
| Line 950: restore | status !== 'trashed' | ❌ | Restore blocked |
| Line 957: restore (subtree) | ow.status !== 'trashed' | ❌ | Restore blocked |
| Line 969: restore (subtree) | status: 'complete' | ❌ | INSERT fails (constraint violation) |

**Summary:** EVERY Cloud Vault operation that checks or sets status will fail against Production's schema.

### Trigger Dependencies

| Worker Operation | Expected Trigger | Production Has? | Impact |
|---|---|---|---|
| Move item (indexed) | cloud_vault_validate_parent (cycle check, parent validation) | ❌ No | Moves may create cycles or attach to invalid parents |
| Move item (unindexed → indexed) | cloud_vault_validate_parent (unindexed rejection) | ❌ No | Unindexed items may get parent references |
| Trash folder | cloud_vault_sync_trash_subtree (descendant sync) | ❌ No | Descendants won't be trashed at DB level (Worker does explicit PATCH, so may still work) |
| Restore folder | cloud_vault_sync_trash_subtree (descendant sync) | ❌ No | Descendants won't be restored at DB level (Worker does explicit PATCH, so may still work) |

**Note:** The Worker does explicit subtree updates via PATCH (not relying solely on the trigger). So trash/restore may still work at the application level even without the trigger. But the trigger is a safety net for partial failures.

### Favorites Uniqueness

| Operation | Expected Constraint | Production Has? | Impact |
|---|---|---|---|
| Toggle favorite (POST) | PK (owner_id, item_id) prevents duplicates | ❌ Missing | Duplicate favorite rows possible |
| Remove favorite (DELETE) | PK allows targeted delete | ❌ Missing | Delete may affect multiple rows |

---

## 4. Security Findings

### older_deletable SECURITY DEFINER

| Attribute | Expected (migration) | Production Actual | Risk |
|---|---|---|---|
| Function name | cloud_vault_validate_parent | older_deletable | Different function, different purpose |
| Security | INVOKER (respects RLS) | DEFINER (bypasses RLS) | 🔴 CRITICAL — runs with owner's privileges |
| search_path | public, pg_temp | Unknown (needs verification) | If not set, vulnerable to search_path injection |
| Advisory lock | pg_advisory_xact_lock | Unknown (needs verification) | May not serialize concurrent moves |
| Cycle detection | Recursive CTE | Unknown (needs verification) | May not prevent cycles |
| Folder validation | Checks parent is folder | Unknown (needs verification) | May allow non-folder parents |

**Assessment:** older_deletable is NOT referenced anywhere in the current application code. It appears to be a leftover from an earlier schema version. Its SECURITY DEFINER attribute is a security concern because:
1. It bypasses RLS (runs as function owner, not caller)
2. If it accesses cloud_vault_items, it could return data for any owner
3. Its exact behavior is unknown (function body not reviewed)

**Recommendation:** This function should be investigated and likely dropped if not needed. If it IS needed, it should be converted to SECURITY INVOKER with proper search_path.

### Status Value Security

The eady/deleted status values (instead of complete/	rashed) are not inherently a security issue, but they cause the application to fail. The Worker's status checks would either:
- Return 0 items (no complete status exists)
- Fail with constraint violations (trying to set 	rashed when only deleted is allowed)

---

## 5. Production Data State Verification

**Owner reported:** Production Vault is currently empty.

**Verification needed:** Run read-only row counts:
`sql
SELECT 'cloud_vault_config' AS table_name, count(*) FROM cloud_vault_config
UNION ALL
SELECT 'cloud_vault_items', count(*) FROM cloud_vault_items
UNION ALL
SELECT 'cloud_vault_chunks', count(*) FROM cloud_vault_chunks
UNION ALL
SELECT 'cloud_vault_favorites', count(*) FROM cloud_vault_favorites;
`

**If empty:** No data migration needed. Schema reconciliation is simpler.
**If not empty:** Data migration may be required (status value mapping, etc.).

---

## 6. Reconciliation Design

### Option A: New Reconciliation Migration (RECOMMENDED)

A forward-only migration that reconciles Production's schema with the application's expectations.

#### Step 1: Status constraint migration
`sql
-- Add 'complete' and 'trashed' to the allowed status values
-- (If 'ready' and 'deleted' are used by existing data, map them first)
ALTER TABLE public.cloud_vault_items
  DROP CONSTRAINT IF EXISTS cloud_vault_items_status_check,
  ADD CONSTRAINT cloud_vault_items_status_check
    CHECK (status IN ('uploading', 'complete', 'deleting', 'trashed'));

-- If 'ready' exists in data, update to 'complete':
-- UPDATE public.cloud_vault_items SET status = 'complete' WHERE status = 'ready';
-- If 'deleted' exists in data, update to 'trashed':
-- UPDATE public.cloud_vault_items SET status = 'trashed' WHERE status = 'deleted';
`

#### Step 2: Kind-status constraint (if missing or different)
`sql
-- Add or replace the kind_status_check constraint
ALTER TABLE public.cloud_vault_items
  DROP CONSTRAINT IF EXISTS cloud_vault_items_kind_status_check,
  ADD CONSTRAINT cloud_vault_items_kind_status_check
    CHECK (
      (item_kind = 'folder' AND status IN ('complete', 'trashed') AND chunk_count = 0 AND data_length = 0)
      OR (item_kind = 'file' AND status IN ('uploading', 'complete', 'deleting', 'trashed') AND chunk_count > 0 AND chunk_size = 4194304)
    );
`

#### Step 3: Parent validation trigger (replace or install)
`sql
-- Create the validation function (migration 4 version)
CREATE OR REPLACE FUNCTION public.cloud_vault_validate_parent()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS  ... ; -- (full body from migration 4)

-- Create the trigger
DROP TRIGGER IF EXISTS cloud_vault_validate_parent ON public.cloud_vault_items;
CREATE TRIGGER cloud_vault_validate_parent
  BEFORE INSERT OR UPDATE ON public.cloud_vault_items
  FOR EACH ROW EXECUTE FUNCTION public.cloud_vault_validate_parent();
`

#### Step 4: Subtree sync trigger (install)
`sql
-- Create the subtree sync function (migration 4 version)
CREATE OR REPLACE FUNCTION public.cloud_vault_sync_trash_subtree()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS  ... ; -- (full body from migration 4)

-- Create the trigger
DROP TRIGGER IF EXISTS cloud_vault_sync_trash_subtree ON public.cloud_vault_items;
CREATE TRIGGER cloud_vault_sync_trash_subtree
  BEFORE UPDATE ON public.cloud_vault_items
  FOR EACH ROW EXECUTE FUNCTION public.cloud_vault_sync_trash_subtree();
`

#### Step 5: Favorites unique constraint
`sql
-- Add primary key if not exists
DO 
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.cloud_vault_favorites'::regclass
      AND contype = 'p'
  ) THEN
    ALTER TABLE public.cloud_vault_favorites
      ADD CONSTRAINT cloud_vault_favorites_pkey PRIMARY KEY (owner_id, item_id);
  END IF;
END ;
`

#### Step 6: Remove or fix folder_deletable (SECURITY DEFINER)
`sql
-- Investigate first, then drop if not needed:
-- DROP FUNCTION IF EXISTS public.folder_deletable(...);
-- Or convert to SECURITY INVOKER if needed
`

#### Step 7: Indexes (if missing)
`sql
CREATE INDEX IF NOT EXISTS cloud_vault_items_parent_lookup
  ON public.cloud_vault_items (owner_id, parent_id) WHERE parent_indexed;

CREATE INDEX IF NOT EXISTS cloud_vault_items_trash_lookup
  ON public.cloud_vault_items (owner_id) WHERE status = 'trashed';

CREATE INDEX IF NOT EXISTS cloud_vault_items_parent_lookup_all
  ON public.cloud_vault_items (owner_id, parent_id);
`

#### Transaction Strategy
- Wrap ALL steps in BEGIN/COMMIT
- Use CREATE OR REPLACE for functions (idempotent)
- Use DROP TRIGGER IF EXISTS + CREATE TRIGGER for triggers (idempotent)
- Use ADD CONSTRAINT IF NOT EXISTS where possible (PostgreSQL 16+)
- If any step fails, the entire transaction rolls back

#### Rollback Strategy
- If the migration fails mid-way, ROLLBACK reverts all changes
- If applied but causes issues, a separate rollback migration can revert:
  - Drop new triggers and functions
  - Restore old status constraint (if old values were used)
  - Drop new indexes

#### Locking & Downtime
- ALTER TABLE ... ADD CONSTRAINT may lock the table briefly
- Since Production is empty, lock duration is negligible
- CREATE OR REPLACE FUNCTION does not lock tables
- DROP TRIGGER + CREATE TRIGGER is fast (metadata-only)

#### Disposable-Project Test Plan
1. Create a disposable Supabase project (free tier)
2. Apply migrations 1-2 (base schema)
3. Manually apply the "Production schema" (ready/deleted, folder_deletable, revision trigger) to simulate Production
4. Apply the reconciliation migration
5. Verify all objects match expected state
6. Test application functionality (unlock, list, upload, trash, restore, move, favorite)
7. Delete disposable project after verification

### Option B: Compatibility Design (NOT RECOMMENDED)

Modify the application code to work with Production's schema:
- Change complete → eady, 	rashed → deleted throughout Worker and frontend
- Remove references to cloud_vault_validate_parent and cloud_vault_sync_trash_subtree triggers
- Replace older_deletable with proper validation in Worker code

**Why NOT recommended:**
- Diverges from repository migrations
- Creates a maintenance burden (two code paths)
- older_deletable (SECURITY DEFINER) is a security concern
- No subtree sync at DB level (Worker must handle all descendants explicitly)
- Harder to reconcile with future migration updates

---

## 7. Remaining Risks and Owner Decisions

### Risks
| Risk | Severity | Mitigation |
|---|---|---|
| Production schema origin unknown | HIGH | Investigate migration history in Supabase Dashboard |
| older_deletable SECURITY DEFINER | HIGH | Review function body before deciding to drop/keep |
| Status value mapping (ready→complete, deleted→trashed) | MEDIUM | Production is empty, so no data mapping needed |
| Missing favorites PK | MEDIUM | Can be added without data loss (empty table) |
| Reconciliation migration complexity | MEDIUM | Test on disposable project first |
| Downtime during ALTER TABLE | LOW | Production is empty, locks are brief |

### Owner Decisions Required

1. **Which reconciliation option?** (A: new migration, B: code compatibility, or investigate further)
2. **Should older_deletable be dropped or investigated?** (SECURITY DEFINER is a concern)
3. **Should the old status values (eady/deleted) be retained as aliases?** (Not recommended — creates confusion)
4. **Approve testing on disposable project?** (Recommended before Production application)
5. **Approve applying reconciliation migration to Production?** (After disposable test passes)

### No Production Changes Made
No Git mutations, migrations, configuration changes, commits, pushes, or deployments.

### Production Verdict: STRICT NO-GO
The schema discrepancy is a CRITICAL blocker. The application cannot function against the current Production schema. Reconciliation is required before any deployment.

### Next Owner Actions (exact sequence)

1. **Investigate Production migration history** (Supabase Dashboard → Database → Migrations) — determine schema origin
2. **Review older_deletable function body** — determine if it's needed or can be dropped
3. **Verify Production row counts** — confirm empty (run the count query above)
4. **Decide on reconciliation option** (A recommended)
5. **Prepare reconciliation migration** (based on Option A design above)
6. **Test on disposable project** (apply reconciliation migration to a simulated Production schema)
7. **Await explicit approval** before applying to Production
8. **Fix Supabase Auth Site URL** → https://asrf.me
9. **Verify domain (asrf.me) + HTTPS**
10. **Choose Preview exposure option**
11. **Create .env.production.local + authenticate Wrangler + run build**
12. **Report all results**
13. **Await explicit approval** before any Git mutation or deployment