# Phase 4.2.3.2 — Production Auth & Schema Verification

**Status:** DRAFT — awaiting owner verification results
**Target:** https://asrf.me
**Production Vault state:** EMPTY (no user data — simplifies deployment and recovery)
**Supabase plan:** Free (no automated backups)

---

## 1. Auth URL Remediation (Code Inspection Results)

### Authentication Flow
- **Login:** Uses Supabase signInWithPassword(email, password) — no redirect URL needed
- **Password reset:** Uses esetPasswordForEmail(email, { redirectTo: window.location.origin }) — dynamic redirect
- **Password recovery:** Supabase sends recovery email with link to edirectTo value; app detects PASSWORD_RECOVERY event via onAuthStateChange
- **Session refresh:** Handled by Supabase client automatically (JWT refresh token)
- **Logout:** signOut() — clears session

### Required Supabase Auth Configuration

| Setting | Current (owner-confirmed) | Required | Notes |
|---|---|---|---|
| Site URL | https://vault-cg6.pages.dev | https://asrf.me | Must change |
| Redirect allowlist | Unknown | https://asrf.me and https://asrf.me/** | Must add |
| Password reset redirect | window.location.origin (dynamic) | Will use https://asrf.me once deployed there | No code change needed |
| Previous Pages URL | https://vault-cg6.pages.dev | Retain temporarily for safe transition | Remove after confirming srf.me works |

### Exact Dashboard Steps (owner to perform)

1. Open Supabase Dashboard → project zbqqrgfnerqrwesfxnnl
2. Navigate to: Authentication → URL Configuration
3. Set **Site URL** to: https://asrf.me
4. In **Redirect URLs**, add:
   - https://asrf.me
   - https://asrf.me/**
5. (Optional, for safe transition) Retain temporarily:
   - https://vault-cg6.pages.dev
   - https://vault-cg6.pages.dev/**
6. Click **Save**

### Callback Path Handling
The app uses window.location.origin (no explicit callback path). Supabase redirects to the Site URL after password reset. No trailing-slash or callback-path issues expected.

### Code Change Required?
**No.** The frontend already uses window.location.origin dynamically. Once the app is served from https://asrf.me, the redirect will automatically use that origin. No code modification needed.

---

## 2. Production Schema Verification (Read-Only)

### Project Identity (verify first)
- Expected Production project ref: zbqqrgfnerqrwesfxnnl
- Expected Dev project ref: yiwamyomwnejkwhpugcq
- **Action:** Open Supabase Dashboard, confirm project ref is zbqqrgfnerqrwesfxnnl before running any SQL

### Read-Only SQL Queries

Run ALL queries below in the Production SQL Editor (READ-ONLY, no writes):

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
- parent_id (uuid, nullable) — migration 3
- parent_indexed (boolean, NOT NULL, default false) — migration 3
- status (check: uploading/complete/deleting/trashed) — migration 4

**Triggers (2):**
- cloud_vault_validate_parent (BEFORE INSERT OR UPDATE)
- cloud_vault_sync_trash_subtree (BEFORE UPDATE)

**Functions (2):**
- cloud_vault_validate_parent() — advisory lock, cycle detection, folder validation, move support
- cloud_vault_sync_trash_subtree() — subtree status propagation

**RLS:** Enabled + forced on all 4 tables, owner-only policies

**Security attributes:** prosecdef = false (INVOKER), provolatile = 'v' (VOLATILE), proconfig contains search_path=public, pg_temp

**Note:** Production Vault is currently EMPTY. No data migration or consistency check needed. Schema verification only.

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

## 3. Backup Implementation Review

### Review of docs/backup-and-recovery.md

| Aspect | Status | Notes |
|---|---|---|
| Secure archive encryption | ✅ DOCUMENTED | Encrypted external drive or password-protected archive; never in Git |
| Database/R2 consistency | ✅ DOCUMENTED | Consistency check: all DB chunks must have R2 objects and vice versa |
| SHA-256 verification | ✅ DOCUMENTED | Each R2 chunk's SHA-256 must match ciphertext_sha256 in DB |
| Recovery key separation | ✅ DOCUMENTED | Recovery key stored separately from backup; never in backup directory |
| Safe restore testing | ✅ DOCUMENTED | Restore to disposable project; delete after verification |
| Free plan compatibility | ✅ DOCUMENTED | Uses pg_dump + wrangler (free tools); no paid features |
| No secrets in documentation | ✅ VERIFIED | No credentials, passwords, or keys in the doc |
| No automatic execution | ✅ VERIFIED | All steps are manual with explicit warnings |

### Production Vault is EMPTY
Since the Production Vault is currently empty, the backup strategy is simpler:
- No user data to protect during initial deployment
- First backup should be taken after the first real data is stored
- Schema backup (pg_dump) is still recommended before any deployment

---

## 4. Cloudflare Verification Instructions

### Exact Dashboard Steps (owner to perform)

#### A. Custom Domain & HTTPS
1. Open Cloudflare Dashboard → Workers & Pages → ault
2. Navigate to: Custom domains
3. **Verify:** srf.me is listed and status is "Active"
4. **Verify:** HTTPS certificate shows "Active" (green lock)
5. **Report back:** "asrf.me attached: YES/NO, Certificate: ACTIVE/INACTIVE"

#### B. Production R2 Binding
1. Same project → Settings → Bindings (or Functions → Settings → Bindings)
2. Select **Production** environment
3. Find VAULT_BUCKET binding
4. **Report back:** Bucket name shown (should be shraful-vault-prod)

#### C. Runtime Secrets
1. Same page → Environment Variables → Production
2. **Report back:** Are these three secret names present? (do NOT share values)
   - SUPABASE_URL
   - SUPABASE_PUBLISHABLE_KEY
   - VAULT_OWNER_ID

#### D. Build Variables
1. Same page → Production environment
2. **Report back:** Are these present? (names only)
   - VITE_SUPABASE_URL
   - VITE_SUPABASE_PUBLISHABLE_KEY
   - VITE_DEVELOPMENT_SUPABASE_URL
   - VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY
   - VITE_VAULT_ENV
   - VAULT_PRODUCTION_READY

#### E. Preview/Dev Isolation
1. Select **Preview** environment
2. **Report back:** VAULT_BUCKET → shraful-vault-dev? Preview secrets use Dev values?

---

## 5. Final Report

### Verified Findings
- Auth flow uses window.location.origin (dynamic, no code change needed) ✅
- Backup strategy documented and reviewed ✅
- Release manifest complete (all required files identified) ✅
- Build script audit: Wrangler commands read-only, no value leakage ✅
- TypeScript: 0 errors, Tests: 279/279 pass, Lint: 0 errors ✅
- Production Vault is empty (no data migration risk) ✅

### Unverified Findings
- Supabase Auth Site URL (still old domain) — requires Dashboard action
- Production schema (migrations 1-4) — requires SQL inspection
- Production R2 binding — requires Dashboard inspection
- Runtime Secrets — requires Dashboard inspection
- Domain (asrf.me) + HTTPS — requires Dashboard + browser test
- Backup/recovery — plan prepared, not tested
- Authenticated E2E — requires owner browser testing

### Exact Owner Actions (in order)

1. **Fix Supabase Auth Site URL** → https://asrf.me (Dashboard → Auth → URL Configuration)
2. **Run production schema SQL** (9 queries above, READ-ONLY)
3. **Verify Cloudflare Dashboard** (sections A–E above)
4. **Confirm backups** (Supabase Dashboard → Database → Backups — note: Free plan has none)
5. **Create .env.production.local** with 6 public build variables
6. **Authenticate Wrangler:** 
px wrangler login
7. **Run Production build:** 
pm run build:production
8. **Report all results** (sanitized PASS/FAIL only, no secret values)
9. **Await explicit approval** before any Git mutation or deployment

### Remaining Deployment Blockers

| # | Blocker | Status |
|---|---|---|
| 1 | Auth Site URL (old domain) | NOT VERIFIED — requires Dashboard action |
| 2 | Production schema (migrations 1-4) | NOT VERIFIED — requires SQL inspection |
| 3 | Production R2 binding | NOT VERIFIED — requires Dashboard inspection |
| 4 | Runtime Secrets | NOT VERIFIED — requires Dashboard inspection |
| 5 | Domain (asrf.me) + HTTPS | NOT VERIFIED — requires Dashboard + browser test |
| 6 | Backup/recovery | PLAN PREPARED — not tested |
| 7 | Authenticated E2E | BLOCKED — requires owner browser testing |
| 8 | Production build | NOT RUN — requires .env.production.local + Wrangler auth |

### No Production Changes Made
No Git mutations, migrations, configuration changes, commits, pushes, or deployments.

### Production Verdict: NO-GO
All critical items remain NOT VERIFIED. No deployment will proceed until all evidence is collected and the owner explicitly approves.