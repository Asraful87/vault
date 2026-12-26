# Phase 4.2.3.9 — Dynamic Constraint Safety & Final Migration Review

**Status:** AUDIT COMPLETE — migration corrected, awaiting disposable validation
**Migration file:** supabase/migrations/20261226000000_cloud_reconciliation.sql

---

## 1. Critical Dynamic Constraint Review

### Problem Identified

The original migration used this predicate to find status constraints:

`sql
WHERE conrelid = 'public.cloud_vault_items'::regclass
  AND contype = 'c'
  AND (pg_get_constraintdef(oid) ILIKE '%status%'
       OR conname ILIKE '%status%'
       OR conname ILIKE '%check%')
`

**This is UNSAFE** because:
- pg_get_constraintdef(oid) ILIKE '%status%' matches ANY constraint whose definition contains the word "status" — including parent_not_self (which references parent_id, not status) if its definition happened to contain "status"
- conname ILIKE '%check%' matches ANY constraint name containing "check" — this is extremely broad and could match unrelated constraints
- PostgreSQL CHECK constraint definitions commonly contain the word "CHECK" (e.g., CHECK (parent_id IS NULL OR parent_id <> id))

### Fix Applied

Replaced with a precise predicate that checks whether the constraint's conkey array actually references the status column:

`sql
WHERE conrelid = 'public.cloud_vault_items'::regclass
  AND contype = 'c'
  AND EXISTS (
    SELECT 1
    FROM unnest(conkey) AS col_num
    JOIN pg_attribute a ON a.attrelid = conrelid AND a.attnum = col_num
    WHERE a.attname = 'status'
  )
`

This uses pg_constraint.conkey (array of column attribute numbers) joined with pg_attribute to find constraints that actually reference the status column. It will NOT match:
- parent_not_self (references parent_id and id, not status)
- Any constraint that happens to contain "status" in its name or definition but doesn't reference the status column

### Preflight 7 Added (Constraint Selection Report)

Before dropping anything, the migration now reports ALL status-referencing constraints:

`sql
-- Preflight 7: Report all status check constraints
DO 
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
END ;
`

### Constraint Inventory Verification

**Before migration:** The dynamic query will find and report all CHECK constraints that reference the status column. Expected: 1 constraint (the legacy status check).

**After migration:** Verification query confirms only the canonical constraints remain:
`sql
SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
WHERE conrelid = 'public.cloud_vault_items'::regclass AND contype = 'c';
-- Expected: cloud_vault_items_status_check, cloud_vault_items_kind_status_check, cloud_vault_items_parent_not_self
`

**Unrelated constraints preserved:** parent_not_self (references parent_id and id, not status) is NOT matched by the dynamic query and will NOT be dropped. It is explicitly re-added in Step 8 if missing.

---

## 2. Favorites Constraint Review

### PostgreSQL Syntax for Conditional PK Creation

`sql
DO 
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.cloud_vault_favorites'::regclass
      AND contype = 'p'
  ) THEN
    -- Check for duplicates
    IF EXISTS (
      SELECT owner_id, item_id
      FROM public.cloud_vault_favorites
      GROUP BY owner_id, item_id
      HAVING count(*) > 1
    ) THEN
      RAISE EXCEPTION 'PREFLIGHT FAIL: duplicate favorites rows exist';
    END IF;
    -- Check for NULL values (PK requires NOT NULL)
    IF EXISTS (
      SELECT 1 FROM public.cloud_vault_favorites
      WHERE owner_id IS NULL OR item_id IS NULL
    ) THEN
      RAISE EXCEPTION 'PREFLIGHT FAIL: NULL owner_id or item_id in favorites';
    END IF;
    -- Add PK
    ALTER TABLE public.cloud_vault_favorites
      ADD CONSTRAINT cloud_vault_favorites_pkey PRIMARY KEY (owner_id, item_id);
  END IF;
END ;
`

### Validation
- ✅ Checks for existing PK first (idempotent)
- ✅ Checks for duplicates before adding PK (fails safely)
- ✅ Checks for NULL values (PK requires NOT NULL)
- ✅ Uses contype = 'p' (primary key) — correct PostgreSQL syntax
- ✅ conrelid = 'public.cloud_vault_favorites'::regclass — correct table reference

---

## 3. Status Migration Validation

### Legacy Values (Production)
- uploading — upload in progress
- eady — upload complete (legacy name for complete)
- deleting — deletion in progress
- deleted — soft-deleted (legacy name for 	rashed)

### Canonical Values (Application Code)
- uploading — upload in progress
- complete — upload complete
- deleting — deletion in progress
- 	rashed — soft-deleted

### Mapping
| Legacy | Canonical | Rationale |
|---|---|---|
| eady | complete | Same semantic meaning (upload finished successfully) |
| deleted | 	rashed | Same semantic meaning (soft-deleted, recoverable) |

### Validation
- ✅ Legacy values are allowed during mapping (constraint dropped first)
- ✅ Mapping occurs without constraint violations (old constraint removed before UPDATE)
- ✅ Final canonical constraint permits only uploading/complete/deleting/trashed
- ✅ Existing data semantics preserved (ready=complete, deleted=trashed)
- ⚠️ Mapping is lossy (cannot distinguish originally-ready from originally-complete), but Production is reportedly empty

---

## 4. Timestamp Correction

### Original Timestamp
- 20261228000000 (December 28, 2026)

### Corrected Timestamp
- 20261226000000 (December 26, 2026)

### Rationale
- Last migration: 20261223000000 (December 23, 2026)
- Current date: December 26, 2026
- The corrected timestamp is after the last migration but not in the future
- Follows chronological ordering convention

### Migration Ordering
`
20261221173500_initial_vault_schema.sql
20261221221300_cloud_mvp.sql
20261222000000_cloud_delete_safety.sql
20261223000000_cloud_rename_move_favorites_trash.sql
20261226000000_cloud_reconciliation.sql  ← NEW (corrected timestamp)
`

---

## 5. folder_deletable (Unchanged)

The older_deletable function is left untouched (no-op in migration). It requires:
1. Full function body inspection (SELECT pg_get_functiondef('public.folder_deletable'::regprocedure))
2. Security review (SECURITY DEFINER is a concern)
3. Decision: drop or convert to SECURITY INVOKER

**Status:** PENDING OWNER REVIEW. No automatic changes.

---

## 6. Remaining Risks

| Risk | Severity | Mitigation |
|---|---|---|
| Dynamic constraint dropping could match unexpected constraints | LOW | Fixed — now uses pg_attribute join to only match status-referencing constraints |
| Status mapping is lossy (ready→complete) | LOW | Production is empty; no data to lose |
| folder_deletable SECURITY DEFINER | HIGH | Left untouched pending security review |
| Non-concurrent index creation | LOW | Acceptable for empty table |
| Transaction rollback only works on failure | MEDIUM | Status mapping is lossy; post-application rollback cannot revert status values |
| Migration not tested on disposable project | HIGH | Must test before Production application |

---

## 7. Final Migration File

**File:** supabase/migrations/20261226000000_cloud_reconciliation.sql
**Lines:** ~350
**Steps:** 9 (preflight + 8 migration steps + post-verification)
**Idempotent:** Yes (all operations use IF EXISTS / CREATE OR REPLACE)
**Transaction:** Wrapped in BEGIN/COMMIT
**Rollback:** Transaction rollback on failure; post-application rollback has limitations (status mapping is lossy)

### No Production Changes Made
No Git mutations, migrations, configuration changes, commits, pushes, or deployments. The migration file was corrected but NOT executed.

### Production Verdict: STRICT NO-GO
The migration has been corrected but NOT tested or applied. Must be validated on a disposable project first, then applied to Production only after explicit owner approval.

### Next Owner Actions (exact sequence)
1. **Investigate Production migration history** (Supabase Dashboard → Database → Migrations)
2. **Review older_deletable function body** (SQL: SELECT pg_get_functiondef('public.folder_deletable'::regprocedure))
3. **Verify Production row counts** (run the count query)
4. **Create disposable Supabase project** (free tier)
5. **Run disposable validation plan** (13 tests from docs/disposable-validation-plan.md)
6. **Report all results** (sanitized PASS/FAIL only)
7. **Await explicit approval** before applying reconciliation to Production
8. **Fix Supabase Auth Site URL** → https://asrf.me
9. **Verify domain (asrf.me) + HTTPS**
10. **Choose Preview exposure option**
11. **Create .env.production.local + authenticate Wrangler + run build**
12. **Await explicit approval** before any Git mutation or deployment

**STOP — Do not proceed with Production migration until disposable validation passes and owner explicitly approves.**