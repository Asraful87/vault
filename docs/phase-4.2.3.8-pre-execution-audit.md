# Phase 4.2.3.8 — Reconciliation Migration Pre-Execution Safety Audit

**Status:** AUDIT COMPLETE — migration corrected, awaiting disposable validation
**Migration file:** supabase/migrations/20261228000000_cloud_reconciliation.sql

---

## 1. Critical Defect Found & Fixed

### DEFECT: Status mapping before constraint drop (CRITICAL)

**Original migration order:**
1. UPDATE status = 'complete' WHERE status = 'ready'  ← FAILS: 'complete' not in old constraint
2. DROP CONSTRAINT + ADD new constraint

**Problem:** Step 1 would fail because the legacy constraint only allows 'uploading/ready/deleting/deleted'. Setting status to 'complete' violates the constraint before it's dropped.

**Fix applied:** Reordered steps:
1. Drop ALL existing check constraints (dynamic, handles unknown constraint names)
2. Perform status value mapping (ready→complete, deleted→trashed)
3. Add new constraints (status_check, kind_status_check)

### DEFECT: Unknown constraint names (POTENTIAL)

**Problem:** The original migration used DROP CONSTRAINT IF EXISTS cloud_vault_items_check, cloud_vault_items_status_check, cloud_vault_items_kind_status_check. If Production's constraints have different names, the DROP would be a no-op and the ADD would fail.

**Fix applied:** Replaced with a DO block that dynamically finds and drops ALL check constraints whose definition or name contains 'status' or 'check'. This handles any constraint name.

### DEFECT: Preflight 6 missing (POTENTIAL)

**Problem:** No validation that status values are within the expected set before migration.

**Fix applied:** Added Preflight 6 — checks for unexpected status values (anything not in uploading/ready/deleting/deleted/complete/trashed).

---

## 2. Line-by-Line Review Findings

### Preflight Assertions (Lines 1-60)
| Preflight | Check | Status |
|---|---|---|
| 1 | cloud_vault_items exists | ✅ Correct |
| 2 | parent_indexed column exists | ✅ Correct |
| 3 | parent_id column exists | ✅ Correct |
| 4 | cloud_vault_favorites table exists | ✅ Correct |
| 5 | RLS enabled | ✅ Correct |
| 6 | No unexpected status values | ✅ Added (new) |

### Step 1: Drop constraints (Lines 62-78)
- Uses dynamic SQL to find and drop all check constraints
- Handles unknown constraint names
- ✅ Correct after fix

### Step 2: Status mapping (Lines 80-95)
- Maps ready→complete, deleted→trashed
- Only updates rows with legacy values
- ✅ Correct (after Step 1 fix)

### Step 3: Add constraints (Lines 97-115)
- Drops old constraints first (already done in Step 1, but IF EXISTS makes it safe)
- Adds status_check and kind_status_check
- ✅ Correct

### Step 4: Parent validation trigger (Lines 117-175)
- CREATE OR REPLACE FUNCTION (idempotent)
- DROP TRIGGER IF EXISTS + CREATE TRIGGER
- Full migration 4 function body
- ✅ Correct
- ⚠️ Does NOT drop the legacy 'revision' trigger (preserved intentionally)

### Step 5: Subtree sync trigger (Lines 177-215)
- CREATE OR REPLACE FUNCTION (idempotent)
- DROP TRIGGER IF EXISTS + CREATE TRIGGER
- Full migration 4 function body
- ✅ Correct

### Step 6: Favorites PK (Lines 217-240)
- Checks for existing PK first
- Checks for duplicates before adding
- Fails safely if duplicates exist
- ✅ Correct

### Step 7: Indexes (Lines 242-255)
- CREATE INDEX IF NOT EXISTS (idempotent)
- Uses non-concurrent creation (acceptable for empty/small tables)
- ⚠️ For large tables, should use CONCURRENTLY (not possible inside transaction)
- ✅ Acceptable for Production (reportedly empty)

### Step 8: Parent-not-self constraint (Lines 257-270)
- Checks if constraint exists first
- Adds if missing
- ✅ Correct

### Step 9: folder_deletable (Lines 272-285)
- Intentionally left as no-op
- Owner must decide after security review
- ✅ Correct (safe default)

---

## 3. Rollback Assessment

### Reversible Operations
| Operation | Reversible? | How |
|---|---|---|
| Status value mapping (ready→complete) | ❌ NO | Cannot distinguish originally-ready from originally-complete |
| Status value mapping (deleted→trashed) | ❌ NO | Cannot distinguish originally-deleted from originally-trashed |
| Constraint drop + add | ✅ YES | Re-add old constraint, drop new |
| Trigger drop + create | ✅ YES | Drop new trigger, recreate old (if known) |
| Function CREATE OR REPLACE | ✅ YES | Recreate old function |
| Favorites PK add | ✅ YES | DROP CONSTRAINT |
| Index creation | ✅ YES | DROP INDEX |
| Parent-not-self constraint | ✅ YES | DROP CONSTRAINT |

### Irreversible Operations
1. **Status value mapping** — Once 'ready' becomes 'complete', the original value is lost. However, since Production is reportedly empty, this is not a concern.
2. **folder_deletable** — If dropped, cannot be recovered without a backup of the function definition.

### Rollback Strategy
- **Transaction rollback:** If the migration fails mid-way, BEGIN/COMMIT ensures all changes are reverted. This is the primary safety mechanism.
- **Post-application rollback:** If the migration succeeds but causes issues, a separate rollback migration would need to:
  - Drop new triggers and functions
  - Restore old status constraint (with ready/deleted values)
  - Drop new indexes
  - Remove favorites PK
  - Note: Status values cannot be reverted (ready→complete is lossy)

### Rollback Limitations
- Transaction rollback only works if the migration fails. If it succeeds but causes runtime issues, a separate rollback migration is needed.
- Status value mapping is lossy (cannot revert complete→ready).
- The older_deletable function is not touched (left as no-op), so it can be addressed separately.

---

## 4. Locking & Operational Safety

| Operation | Lock Level | Duration | Risk |
|---|---|---|---|
| ALTER TABLE DROP CONSTRAINT | ACCESS EXCLUSIVE | Brief (metadata-only) | Low |
| UPDATE (status mapping) | ROW EXCLUSIVE | Proportional to row count | Low (empty table) |
| ALTER TABLE ADD CONSTRAINT | ACCESS EXCLUSIVE | Brief (metadata-only for empty table) | Low |
| CREATE OR REPLACE FUNCTION | None (metadata) | Brief | None |
| DROP TRIGGER + CREATE TRIGGER | ACCESS EXCLUSIVE | Brief (metadata-only) | Low |
| CREATE INDEX (non-concurrent) | SHARE (blocks writes) | Proportional to table size | Low (empty table) |
| ALTER TABLE ADD CONSTRAINT (favorites PK) | ACCESS EXCLUSIVE | Brief (metadata-only for empty table) | Low |

**Assessment:** Since Production is reportedly empty, all operations are fast and low-risk. For a non-empty table, the UPDATE and CREATE INDEX would need more careful handling (batch updates, CONCURRENTLY).

---

## 5. Migration Timestamp Review

- **Current:** 20261228000000
- **Last migration:** 20261223000000
- **Current date:** December 26, 2026

**Assessment:** The timestamp 20261228000000 (Dec 28, 2026) is after the last migration (20261223000000, Dec 23, 2026) and after the current date. This is appropriate — it ensures the migration runs after all existing migrations.

**Recommendation:** Keep 20261228000000 as the timestamp. It is safe and follows the chronological ordering convention.

---

## 6. Corrected Migration Summary

### Changes from original version:
1. **Added Preflight 6** — validates no unexpected status values exist
2. **Reordered steps** — constraints are now dropped BEFORE status value mapping
3. **Dynamic constraint dropping** — uses a DO block to find and drop ALL check constraints, handling unknown constraint names
4. **Added verification queries** for folder_deletable security attributes
5. **Added rollback documentation** in comments
6. **Added locking/operational safety notes** in comments

### What was NOT changed:
- Function bodies (identical to migration 4)
- Trigger definitions (identical to migration 4)
- Index definitions (identical to migration 4)
- Favorites PK logic (same, with duplicate check)
- Parent-not-self constraint (same)
- folder_deletable (still no-op, pending security review)

---

## 7. Revised Disposable Validation Sequence

The disposable validation plan (docs/disposable-validation-plan.md) remains valid. Key additions:

1. **Test the dynamic constraint dropping** — verify it works when constraint names are unknown
2. **Test the status mapping** — verify ready→complete and deleted→trashed work correctly
3. **Test the Preflight 6** — verify it catches unexpected status values
4. **Test rollback** — verify the migration can be rolled back (with noted limitations)

---

## 8. Pre-Execution Checklist

Before running the reconciliation migration on ANY database:

- [ ] Production schema verified via read-only SQL inspection
- [ ] Production row counts confirmed (empty or known)
- [ ] folder_deletable function body reviewed
- [ ] Migration tested on disposable project (all 13 tests pass)
- [ ] Rollback test performed on disposable project
- [ ] Owner explicitly approves Production application
- [ ] Backup taken (even if empty, schema backup recommended)
- [ ] No active connections to Production database during migration

---

## 9. Final Assessment

| Aspect | Status |
|---|---|
| Migration correctness | ✅ Fixed (critical ordering bug resolved) |
| Idempotency | ✅ Yes (all operations use IF EXISTS / CREATE OR REPLACE) |
| Rollback safety | ⚠️ Partial (status mapping is lossy, but Production is empty) |
| Locking safety | ✅ Low risk (empty table) |
| Security | ⚠️ folder_deletable still pending review |
| Disposable validation | NOT RUN (requires owner to create disposable project) |
| Production application | NOT AUTHORIZED (requires owner approval) |

### Production Verdict: STRICT NO-GO
The migration has been corrected but NOT tested or applied. Must be validated on a disposable project first, then applied to Production only after explicit owner approval.

### No Production Changes Made
No Git mutations, migrations, configuration changes, commits, pushes, or deployments.