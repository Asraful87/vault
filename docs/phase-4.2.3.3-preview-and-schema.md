# Phase 4.2.3.3 — Preview Exposure Review & Production Schema Re-verification

**Status:** DRAFT — awaiting owner verification results
**Target:** https://asrf.me

---

## A. Preview Exposure & Isolation Audit (Code-Level)

### Build-Time Isolation (verified from code)

The build system (scripts/deploymentConfig.ts) enforces strict environment separation:

| Check | Mechanism | Status |
|---|---|---|
| Preview uses Dev Supabase URL | ssertPreviewEnvironment() compares Preview VITE_SUPABASE_URL with Dev runtime SUPABASE_URL | ✅ Code-enforced |
| Preview uses Dev publishable key | Same function compares keys | ✅ Code-enforced |
| Preview R2 = Dev bucket only | ssertPreviewR2Bucket() checks preview bucket === shraful-vault-dev | ✅ Code-enforced |
| Preview R2 != Production bucket | ssertPreviewR2Bucket() checks preview bucket !== production bucket | ✅ Code-enforced |
| Preview VITE_VAULT_ENV = 'preview' | Build validation requires this exact value | ✅ Code-enforced |
| Production VITE_VAULT_ENV = 'production' | Build validation requires this exact value | ✅ Code-enforced |
| Production R2 = Production bucket only | ssertProductionR2Bucket() checks production bucket === shraful-vault-prod | ✅ Code-enforced |
| Production != Dev Supabase URL | ssertProductionEnvironmentSeparation() compares origins | ✅ Code-enforced |
| Production != Dev publishable key | Same function compares keys | ✅ Code-enforced |
| Fail-closed on missing CF_PAGES_BRANCH | cloudflareBranch() throws if branch is empty | ✅ Code-enforced |
| Fail-closed on missing env files (local) | Build script throws if .env file missing | ✅ Code-enforced |

### Worker Runtime Isolation (verified from code)

| Check | Mechanism | Status |
|---|---|---|
| Worker validates Supabase URL match | ssertRuntimeSupabaseProject() compares frontend X-Vault-Supabase-URL with runtime SUPABASE_URL | ✅ Code-enforced |
| Fail-closed on mismatch | Returns 503 "Cloud configuration mismatch" | ✅ Code-enforced |
| Owner allowlist | uthenticate() checks user.id === VAULT_OWNER_ID | ✅ Code-enforced |
| RLS owner-scoped | All queries filter by owner_id = authenticated user | ✅ Code-enforced |

### Preview Exposure Assessment

**Risk:** Preview deployments on Cloudflare Pages are publicly accessible by default (anyone with the Preview URL can access them).

**What Preview can access:**
- Dev Supabase project (yiwa...) — contains Dev test data only
- Dev R2 bucket (ashraful-vault-dev) — contains Dev encrypted chunks only
- Dev runtime secrets (if configured in Preview environment)

**What Preview CANNOT access:**
- Production Supabase (zbqq...) — build validation blocks this
- Production R2 (ashraful-vault-prod) — build validation blocks this
- Production runtime secrets — separate environment in Cloudflare

**Assessment:** The code-level isolation is strong. However, the Preview deployment URL is publicly accessible, meaning anyone can interact with the Dev environment. Since Dev contains test data (not Production data), this is a moderate risk (Dev data exposure, not Production data exposure).

### Recommended Options (owner to choose)

1. **Restrict Preview with Cloudflare Access** (RECOMMENDED)
   - Cloudflare Dashboard → Pages → vault → Settings → Access
   - Add a policy requiring authentication (e.g., email-based) to access Preview URLs
   - Does not affect Production
   - **Pros:** Keeps Preview functional for testing, restricts public access
   - **Cons:** Requires Cloudflare Access setup (free tier available)

2. **Disable Preview deployments temporarily**
   - Cloudflare Dashboard → Pages → vault → Settings → Builds
   - Set "Preview deployments" to disabled
   - **Pros:** Simplest, eliminates exposure entirely
   - **Cons:** No Preview testing before Production deploy

3. **Keep Preview public (current state)**
   - Only acceptable if Dev data is non-sensitive and isolation is verified
   - **Risk:** Dev data accessible to anyone with the Preview URL
   - **Not recommended** for an encrypted vault application

### Owner Action Required
Choose one of the three options above and confirm. No Cloudflare settings will be changed without approval.

---

## B. Production Auth Remediation

### Code Inspection Results

| Flow | Mechanism | Redirect URL | Code change needed? |
|---|---|---|---|
| Login | signInWithPassword | N/A (no redirect) | No |
| Password reset | esetPasswordForEmail | window.location.origin (dynamic) | No |
| Password recovery | onAuthStateChange → PASSWORD_RECOVERY | Supabase redirects to Site URL | No |
| Session refresh | Supabase client auto-refresh | N/A | No |
| Logout | signOut() | N/A | No |

### Required Supabase Dashboard Changes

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

### Verification
- After change: test password reset from https://asrf.me
- Confirm reset email link redirects to https://asrf.me
- Confirm no unwanted redirect to old domain

**Status:** NOT VERIFIED — requires owner Dashboard action

---

## C. Production Schema Re-Verification (Read-Only)

### Project Identity (verify first)
- Expected: zbqqrgfnerqrwesfxnnl (Production)
- NOT: yiwamyomwnejkwhpugcq (Dev)

### Read-Only SQL Queries

Run ALL queries below in the Production SQL Editor (READ-ONLY, no writes):

`sql
-- 1. Tables
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public' AND table_name LIKE 'cloud_vault_%'
ORDER BY table_name;

-- 2. Columns (including parent_id, parent_indexed)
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

---

## D. Final Release Readiness Assessment

### Evidence Tracker (updated with owner-reported findings)

| # | Check | Status | Evidence Source |
|---|---|---|---|
| 1 | Production Supabase identity (zbqqrgfnerqrwesfxnnl) | PASS (owner-reported) | Dashboard inspection |
| 2 | Production RLS/triggers | PASS (owner-reported) | SQL inspection |
| 3 | Production R2 binding → ashraful-vault-prod | PASS (owner-reported) | Dashboard inspection |
| 4 | Three runtime Secrets present | PASS (owner-reported) | Dashboard inspection |
| 5 | Supabase Site URL = https://asrf.me | FAIL (owner-reported) | Still old domain |
| 6 | Redirect allowlist updated | FAIL (owner-reported) | Needs asrf.me entries |
| 7 | Production schema (migrations 1-4) | RECHECK (owner-reported) | Requires re-verification |
| 8 | Preview/Production isolation | REVIEW (owner-reported) | Preview publicly accessible |
| 9 | Domain (asrf.me) + HTTPS | NOT VERIFIED | Requires Dashboard + browser test |
| 10 | Backup/recovery readiness | PLAN PREPARED | Not tested |
| 11 | Authenticated E2E testing | BLOCKED | Requires owner browser testing |
| 12 | Production build | NOT RUN | Requires .env.production.local + Wrangler auth |
| 13 | Preview exposure addressed | NOT VERIFIED | Requires owner decision (Access/Disable/Public) |

### Preview Exposure Assessment

**Code-level isolation:** ✅ STRONG
- Build system enforces Dev Supabase/R2 for Preview, Production for Production
- Worker validates Supabase URL match at runtime (fail-closed)
- RLS owner-scoped on all tables
- No cross-wiring possible via build configuration

**Remaining risk:** Preview deployment URL is publicly accessible by default. Anyone with the Preview URL can interact with the Dev environment (Dev test data only, not Production data).

**Recommended options (owner to choose):**
1. **Restrict with Cloudflare Access** (RECOMMENDED) — keeps Preview functional, restricts public access
2. **Disable Preview deployments** — simplest, eliminates exposure
3. **Keep Preview public** — only if Dev data is non-sensitive (NOT recommended for vault app)

### Remaining Deployment Blockers

| # | Blocker | Status |
|---|---|---|
| 1 | Auth Site URL (old domain) | FAIL — requires Dashboard action |
| 2 | Redirect allowlist (old domain) | FAIL — requires Dashboard action |
| 3 | Production schema re-verification | RECHECK — requires SQL inspection |
| 4 | Domain (asrf.me) + HTTPS | NOT VERIFIED — requires Dashboard + browser test |
| 5 | Preview exposure | REVIEW — requires owner decision |
| 6 | Backup/recovery | PLAN PREPARED — not tested |
| 7 | Authenticated E2E | BLOCKED — requires owner browser testing |
| 8 | Production build | NOT RUN — requires .env.production.local + Wrangler auth |

### No Production Changes Made
No Git mutations, migrations, configuration changes, commits, pushes, or deployments.

### Next Owner Actions (exact sequence)

1. **Fix Supabase Auth Site URL** → https://asrf.me (Dashboard → Auth → URL Configuration)
2. **Add redirect allowlist entries** → https://asrf.me and https://asrf.me/**
3. **Run production schema SQL** (9 queries above, READ-ONLY) — re-verify after any schema changes
4. **Verify Cloudflare Dashboard** (custom domain, R2 binding, Secrets, build variables, Preview isolation)
5. **Choose Preview exposure option** (Access / Disable / Public)
6. **Create .env.production.local** with 6 public build variables
7. **Authenticate Wrangler:** 
px wrangler login
8. **Run Production build:** 
pm run build:production
9. **Report all results** (sanitized PASS/FAIL only)
10. **Await explicit approval** before any Git mutation or deployment

**Production verdict: NO-GO** until all critical items are verified and approved.