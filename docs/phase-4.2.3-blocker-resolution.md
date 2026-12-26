# Phase 4.2.3 — Production Blocker Resolution & Recovery Readiness

**Status:** DRAFT — awaiting owner action and verification
**Target:** https://asrf.me
**Date:** Phase 4.2.3

---

## 1. Auth URL Remediation Plan

### Current State
- **Supabase Auth Site URL:** still set to https://vault-cg6.pages.dev (owner-confirmed)
- **Password reset redirect:** uses window.location.origin (dynamic — will use whatever domain the app runs on)
- **App code:** equestOwnerPasswordReset() passes window.location.origin as edirectTo

### Required Supabase Auth Configuration

| Setting | Current | Required | Location |
|---|---|---|---|
| Site URL | https://vault-cg6.pages.dev | https://asrf.me | Supabase Dashboard → Auth → URL Configuration |
| Redirect allowlist | Unknown | Must include https://asrf.me and https://asrf.me/** | Same page |
| Password reset redirect | Uses window.location.origin | Will automatically use https://asrf.me once deployed there | App code (no change needed) |

### Exact Dashboard Steps (owner to perform)

1. Open Supabase Dashboard → project zbqqrgfnerqrwesfxnnl
2. Navigate to: Authentication → URL Configuration
3. Set **Site URL** to: https://asrf.me
4. In **Redirect URLs**, add:
   - https://asrf.me
   - https://asrf.me/**
5. If a safe transition is needed, temporarily retain:
   - https://vault-cg6.pages.dev
   - https://vault-cg6.pages.dev/**
   (Remove these after confirming srf.me works)
6. Click **Save**

### Callback Path Handling
The app uses window.location.origin (no explicit callback path). Supabase will redirect to the Site URL after password reset. No trailing-slash or callback-path issues are expected because the origin is used directly.

### Verification
- After changing Site URL, test password reset from https://asrf.me
- Confirm the reset email link redirects to https://asrf.me
- Confirm no redirect to ault-cg6.pages.dev unless intentionally retained

**Status:** NOT VERIFIED — requires owner Dashboard action

---

## 2. Backup and Recovery Plan

### Problem
- Supabase Free plan: no automated backups
- Cloudflare R2: encrypted chunks only, no versioning by default
- A database dump alone is NOT a complete Vault backup (R2 objects must also be backed up)
- Recovery requires BOTH database metadata AND R2 encrypted chunks

### Recommended Strategy: Manual Consistent Backup

#### Step 1: Database Export (read-only)
`ash
# Run from a machine with psql and the Production connection string
# Use the Supabase connection pooler URL (port 6543) or direct (port 5432)
pg_dump --dbname="postgresql://postgres:[PASSWORD]@db.zbqqrgfnerqrwesfxnnl.supabase.co:5432/postgres" \
  --format=custom \
  --file=vault-db-backup-.dump \
  --schema=public \
  --no-owner \
  --no-privileges
`
- **Read-only**: pg_dump does not modify the database
- **Consistent**: single transaction snapshot
- **Contains:** schema + data (encrypted metadata, item records, config, chunks references)
- **Does NOT contain:** R2 encrypted objects (separate step)

#### Step 2: R2 Encrypted-Object Backup
`ash
# List all objects in the Production R2 bucket
npx wrangler r2 object list ashraful-vault-prod --prefix="" > r2-manifest.txt

# Download all objects (encrypted chunks) to a local directory
# Use rclone or wrangler r2 object get for each object
mkdir -p r2-backup-
# For each object key in r2-manifest.txt:
#   npx wrangler r2 object get ashraful-vault-prod <key> --file=r2-backup-<date>/<key>
`

#### Step 3: Consistency Check
- Database dump and R2 backup should be taken at approximately the same time
- Verify: every object_key in cloud_vault_chunks table exists in the R2 backup
- Verify: every R2 object in the backup corresponds to a cloud_vault_chunks row

#### Step 4: Secure Storage
- Store both backups in an encrypted location (e.g., encrypted external drive, encrypted cloud storage)
- **Never store in the repository**
- **Never store alongside encryption keys or recovery material**
- Keep database dump and R2 backup together (they are a matched set)

#### Step 5: Integrity Verification
- Verify pg_dump file is not corrupt: pg_restore --list vault-db-backup-*.dump
- Verify R2 backup file count matches manifest
- Verify SHA-256 of each R2 chunk matches ciphertext_sha256 in the database

#### Step 6: Retention
- Keep at least 3 recent backups (rotating)
- Test restore quarterly (on a disposable database, never Production)
- Document the restore procedure

#### Step 7: Restore Procedure (for disaster recovery only)
1. Create a new Supabase project (or restore to existing)
2. Restore database: pg_restore --dbname=... vault-db-backup-*.dump
3. Restore R2 objects: upload all files from R2 backup to the new bucket
4. Update environment variables to point to new project/bucket
5. Verify: unlock, list items, download a file

#### Limitations
- **Manual process** — requires owner to run commands periodically
- **No point-in-time recovery** — Free plan has no WAL archiving
- **Consistency window** — database and R2 backup may be slightly out of sync
- **No automated testing** — restore must be tested manually on a disposable instance
- **Cost:** Free (uses existing tools: pg_dump, wrangler, rclone)

#### What this does NOT protect against
- Loss of the VMK password (irrecoverable without recovery key)
- Loss of the recovery key (irrecoverable)
- Supabase project deletion (must create new project and restore)
- R2 bucket deletion (must recreate and restore from backup)

**Status:** PLAN PREPARED — not yet executed or tested

---

## 3. Production Schema Re-Verification

### Project Identity
- Expected Production project ref: zbqqrgfnerqrwesfxnnl
- Expected Dev project ref: yiwamyomwnejkwhpugcq
- **Must verify:** Open Supabase Dashboard, confirm project ref matches zbqqrgfnerqrwesfxnnl before running any SQL

### Read-Only SQL Inspection Queries

Run ALL queries below in the Production SQL Editor (READ-ONLY):

`sql
-- 1. Tables
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public' AND table_name LIKE 'cloud_vault_%'
ORDER BY table_name;

-- 2. Columns
SELECT table_name, column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name LIKE 'cloud_vault_%'
ORDER BY table_name, ordinal_position;

-- 3. Constraints
SELECT conrelid::regclass AS table_name, conname, contype,
       pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid::regclass::text LIKE 'cloud_vault_%'
ORDER BY conrelid::regclass::text, conname;

-- 4. Triggers
SELECT event_object_table AS table_name, trigger_name,
       event_manipulation, action_timing, action_statement
FROM information_schema.triggers
WHERE event_object_table LIKE 'cloud_vault_%'
ORDER BY event_object_table, trigger_name;

-- 5. Functions
SELECT proname, prokind, prosecdef, provolatile, proconfig
FROM pg_proc
WHERE proname IN ('cloud_vault_validate_parent', 'cloud_vault_sync_trash_subtree')
ORDER BY proname;

-- 6. RLS (corrected — uses pg_class + pg_namespace)
SELECT n.nspname AS schemaname,
       c.relname AS tablename,
       c.relrowsecurity AS rowsecurity,
       c.relforcerowsecurity AS forcerowsecurity
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname LIKE 'cloud_vault_%'
  AND c.relkind = 'r'
ORDER BY c.relname;

-- 7. Policies
SELECT tablename, policyname, cmd, roles, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename LIKE 'cloud_vault_%'
ORDER BY tablename, policyname;

-- 8. Indexes
SELECT tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public' AND tablename LIKE 'cloud_vault_%'
ORDER BY tablename, indexname;

-- 9. Function security attributes (detailed)
SELECT proname, prosecdef AS security_definer, provolatile, proconfig
FROM pg_proc
WHERE proname IN ('cloud_vault_validate_parent', 'cloud_vault_sync_trash_subtree');
`

### Expected Results (from migrations 1-4)

**Tables (4):** cloud_vault_config, cloud_vault_items, cloud_vault_chunks, cloud_vault_favorites

**Key columns on cloud_vault_items:**
- parent_id (uuid, nullable) — from migration 3
- parent_indexed (boolean, NOT NULL, default false) — from migration 3
- status (check: uploading/complete/deleting/trashed) — migration 4 replaces migration 2's constraint

**Triggers (2):**
- cloud_vault_validate_parent (BEFORE INSERT OR UPDATE)
- cloud_vault_sync_trash_subtree (BEFORE UPDATE)

**Functions (2):**
- cloud_vault_validate_parent() — advisory lock, cycle detection, folder validation, move support
- cloud_vault_sync_trash_subtree() — subtree status propagation

**RLS:** Enabled + forced on all 4 tables, owner-only policies

**Security attributes:** prosecdef = false (INVOKER), provolatile = 'v' (VOLATILE), proconfig contains search_path=public, pg_temp

### Evidence Tracker

| Check | Status | Evidence |
|---|---|---|
| Project ref = zbqqrgfnerqrwesfxnnl | NOT VERIFIED | Dashboard inspection |
| Tables (4 cloud_vault_*) | NOT VERIFIED | SQL query 1 |
| Columns (including parent_id, parent_indexed) | NOT VERIFIED | SQL query 2 |
| Constraints (status, kind_status, parent_not_self) | NOT VERIFIED | SQL query 3 |
| Triggers (validate_parent, sync_trash_subtree) | NOT VERIFIED | SQL query 4 |
| Functions (both present) | NOT VERIFIED | SQL query 5 |
| Function security attributes (INVOKER, VOLATILE) | NOT VERIFIED | SQL query 9 |
| RLS enabled + forced | NOT VERIFIED | SQL query 6 |
| Owner-only policies | NOT VERIFIED | SQL query 7 |
| Indexes (parent_lookup, trash_lookup, parent_lookup_all) | NOT VERIFIED | SQL query 8 |
| Migration 4 objects present | NOT VERIFIED | SQL queries 1-9 (combined) |

---

## 4. Domain Smoke-Test Preparation (https://asrf.me)

### Manual Browser Checklist (owner to perform after deployment)

- [ ] Open https://asrf.me in browser
- [ ] HTTPS certificate valid (green lock, no warning)
- [ ] Login page renders correctly
- [ ] Enter owner credentials and unlock
- [ ] Cloud Vault loads without 502 error
- [ ] Items list displays
- [ ] Favorites section loads
- [ ] Trash section loads
- [ ] Upload a small test file
- [ ] Download the test file
- [ ] Preview the test file
- [ ] Rename the test file
- [ ] Create a folder and move file into it
- [ ] Trash the file and verify subtree
- [ ] Restore the file
- [ ] Check for redirect to old domain (vault-cg6.pages.dev) — should NOT redirect unless intentionally retained
- [ ] Session refresh: reload page, verify still logged in
- [ ] Logout
- [ ] Verify no Dev cross-wiring (check Network tab — Supabase URL should be Production, not Dev)

### What to report back
For each item: PASS or FAIL. No passwords or credentials.

---

## 5. Release Gate

**Status: NO-GO** (all critical items remain NOT VERIFIED)

### Blockers
1. Auth URL (Site URL still points to old domain) — requires Dashboard action
2. Backup/recovery (no automated backup on Free plan) — plan prepared, not tested
3. Production schema not verified — requires SQL inspection
4. Production R2 binding not verified — requires Dashboard inspection
5. Runtime Secrets not verified — requires Dashboard inspection
6. Domain not verified — requires Dashboard + browser test
7. Authenticated E2E not tested — requires owner browser testing

### No Production Changes Made
No Git mutations, migrations, configuration changes, commits, pushes, or deployments performed.

### Next Owner Actions
1. Fix Supabase Auth Site URL → https://asrf.me (Dashboard → Auth → URL Configuration)
2. Run production schema SQL inspection (queries above)
3. Verify Cloudflare Dashboard (R2 binding, Secrets, build variables, custom domain)
4. Set up manual backup procedure (pg_dump + R2 object download)
5. Test restore on a disposable database
6. Report all results (sanitized PASS/FAIL only)
7. Await explicit approval before any Git mutation or deployment