# Phase 4.2.3.5 — Post-Configuration Verification & Production Readiness

**Status:** DRAFT — awaiting owner verification results
**Target:** https://asrf.me

---

## Owner-Reported Updates (NOT Independently Verified)

| Item | Owner Report | Status |
|---|---|---|
| Cloudflare Access enabled for Preview (owner email only) | Reported | NOT VERIFIED |
| Supabase Site URL updated to https://asrf.me | Reported | NOT VERIFIED |
| Redirect allowlist includes asrf.me, www, Pages domains | Reported | NOT VERIFIED |

---

## 1. Preview Access Verification

### Verification Steps (owner to perform)

#### A. Preview URL Access Test
1. Open an incognito/private browser window
2. Navigate to any Preview deployment URL (e.g., https://<commit-hash>.vault.pages.dev)
3. **Expected:** Cloudflare Access login page appears (owner email required)
4. **Report back:** "Preview requires auth: YES/NO"

#### B. Production Domain Access Test
1. Open an incognito/private browser window
2. Navigate to https://asrf.me
3. **Expected:** Login page loads WITHOUT Cloudflare Access prompt
4. **Report back:** "asrf.me publicly accessible: YES/NO"

#### C. Preview Environment Isolation
1. Open browser DevTools → Network tab on a Preview deployment (after authenticating)
2. Check API requests — Supabase URL should be yiwamyomwnejkwhpugcq (Dev)
3. Check R2 binding — should be shraful-vault-dev
4. **Report back:** "Preview uses Dev resources: YES/NO"

#### D. Pages Production Hostname
1. Verify ault-cg6.pages.dev (if retained) is NOT restricted by Access policy
2. **Report back:** "Pages hostname restricted: YES/NO"

---

## 2. Auth & Domain Verification

### DNS & HTTPS
1. Run: 
slookup asrf.me or dig asrf.me
2. **Report back:** Does it resolve to Cloudflare Pages IP?
3. Open https://asrf.me in browser
4. **Report back:** HTTPS lock present? Any certificate warning?
5. Test https://www.asrf.me (if applicable)
6. **Report back:** Redirects to srf.me? Or separate page?

### Supabase Auth Verification
1. Open Supabase Dashboard → project zbqqrgfnerqrwesfxnnl
2. Navigate to: Authentication → URL Configuration
3. **Report back:** Site URL value (should be https://asrf.me)
4. **Report back:** Redirect URLs listed (should include https://asrf.me and https://asrf.me/**)

### Auth Flow Testing
1. Open https://asrf.me in browser
2. **Login test:** Enter owner credentials, unlock
   - **Report back:** "Login: PASS/FAIL"
3. **Session refresh test:** Reload page while logged in
   - **Report back:** "Session refresh: PASS/FAIL"
4. **Password reset test:** Trigger password reset (if UI available)
   - **Report back:** "Password reset redirect: PASS/FAIL, redirects to asrf.me: YES/NO"
5. **Logout test:** Log out
   - **Report back:** "Logout: PASS/FAIL"
6. **Re-login test:** Log back in
   - **Report back:** "Re-login: PASS/FAIL"

**Do NOT share:** Passwords, recovery keys, or any credentials.

---

## 3. Production Schema Verification (Read-Only)

### Project Identity (verify first)
- Open Supabase Dashboard → confirm project ref is zbqqrgfnerqrwesfxnnl

### Run ALL 9 queries below in Production SQL Editor (READ-ONLY)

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

### What to report back
Paste the full output of all 9 queries. I will compare against expected results.

---

## 4. Backup & Recovery Execution

### Pre-Backup
- [ ] Production Supabase project ref confirmed: zbqqrgfnerqrwesfxnnl
- [ ] Production R2 bucket confirmed: shraful-vault-prod
- [ ] Sufficient local disk space available
- [ ] No active uploads in progress
- [ ] psql and pg_dump installed
- [ ] wrangler CLI authenticated

### Database Backup
- [ ] Run pg_dump (custom format, compressed, schema=public)
- [ ] Verify dump: pg_restore --list (no errors)
- [ ] Record dump file size and SHA-256

### R2 Backup
- [ ] List all objects: 
px wrangler r2 object list ashraful-vault-prod
- [ ] Download all objects to local directory
- [ ] Verify file count matches manifest
- [ ] Verify SHA-256 of each chunk matches ciphertext_sha256 in database

### Manifest Creation
- [ ] Create ault-backup-manifest-YYYYMMDD.json
- [ ] Include: backup date, project ref, dump filename/size/hash, R2 object list with keys/sizes/checksums, consistency verification results

### Secure Storage
- [ ] Move backup to encrypted location
- [ ] Verify no credentials in backup directory or shell history
- [ ] Delete temporary files from working directory

### Restore Test (on disposable project)
- [ ] Create disposable Supabase project (free tier)
- [ ] Create disposable R2 bucket
- [ ] Restore database: pg_restore
- [ ] Restore R2 objects: wrangler r2 object put
- [ ] Verify app unlocks with original password
- [ ] Verify items load, download, preview work
- [ ] Delete disposable project and bucket after verification

**Do NOT run any of these steps without explicit approval.** This checklist is a preparation document only.

---

## 5. Production Build

### Prerequisites
1. Create .env.production.local with 6 public build variables:
   `
   VITE_SUPABASE_URL=https://zbqqrgfnerqrwesfxnnl.supabase.co
   VITE_SUPABASE_PUBLISHABLE_KEY=<Production publishable key>
   VITE_DEVELOPMENT_SUPABASE_URL=https://yiwamyomwnejkwhpugcq.supabase.co
   VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY=<Development publishable key>
   VITE_VAULT_ENV=production
   VAULT_PRODUCTION_READY=true
   `
   ⚠️ **Do NOT commit this file.** It is gitignored.

2. Authenticate Wrangler: 
px wrangler login

3. Run: 
pm run build:production

### What the build does
- Validates all 6 build variables are present
- Validates Production Supabase URL differs from Development
- Validates Production R2 bucket = shraful-vault-prod
- Calls wrangler pages secret list (read-only) to verify 3 runtime Secrets
- Calls wrangler r2 bucket list (read-only) to verify R2 bucket exists
- Runs TypeScript compilation
- Runs Vite production build
- Writes .vault-deployment-target marker file

### What the build does NOT do
- Does not modify any remote resources
- Does not deploy
- Does not commit or push

---

## 6. Final Evidence Report

### Code-Verified (from repository inspection)

| Item | Status | Evidence |
|---|---|---|
| TypeScript compilation | PASS | 
px tsc -b exit 0 |
| Unit tests | PASS | 279/279 pass |
| Lint | PASS | 0 errors (warnings only) |
| Preview build | PASS | Verified in prior phase |
| Build script (Wrangler commands read-only) | PASS | Code audit |
| Build script (no value leakage) | PASS | Code audit |
| Environment isolation (code-enforced) | PASS | deploymentConfig.ts audit |
| Worker auth (JWT + owner allowlist) | PASS | Code audit |
| Encryption (AES-256-GCM, PBKDF2 600k) | PASS | Code audit |
| RLS (owner-scoped, forced) | PASS | Migration files |
| Auth flow (window.location.origin) | PASS | Code audit |
| Backup strategy documented | PASS | docs/backup-and-recovery.md |
| Preview isolation (code-enforced) | PASS | deploymentConfig.ts audit |

### Owner-Reported

| Item | Status | Evidence |
|---|---|---|
| Production Supabase identity | PASS | Dashboard inspection |
| Production RLS/triggers | PASS | SQL inspection |
| Production R2 binding → ashraful-vault-prod | PASS | Dashboard inspection |
| Three runtime Secrets present | PASS | Dashboard inspection |
| Cloudflare Access for Preview | REPORTED | Owner confirmation |
| Supabase Site URL = https://asrf.me | REPORTED | Owner confirmation |
| Redirect allowlist includes asrf.me | REPORTED | Owner confirmation |

### Directly Verified
| Item | Status | Evidence |
|---|---|---|
| (none yet — all require Dashboard/SQL access) | — | — |

### Not Verified
| Item | Status | Owner Action |
|---|---|---|
| Supabase Site URL = https://asrf.me | NOT VERIFIED | Dashboard → Auth → URL Configuration |
| Redirect allowlist (asrf.me, www, Pages) | NOT VERIFIED | Dashboard → Auth → URL Configuration |
| Production schema (migrations 1-4) | NOT VERIFIED | Run 9 SQL queries (READ-ONLY) |
| Domain (asrf.me) + HTTPS | NOT VERIFIED | Dashboard + browser test |
| Preview Access (owner-only) | NOT VERIFIED | Incognito browser test |
| Preview uses Dev resources | NOT VERIFIED | DevTools Network tab |
| Backup/recovery tested | NOT VERIFIED | Run backup + restore test |
| Production build | NOT RUN | Create .env.production.local + Wrangler auth |

### Blocked
| Item | Status | Blocker |
|---|---|---|
| Authenticated E2E testing | BLOCKED | Requires owner browser testing with own credentials |

### Remaining Deployment Blockers

| # | Blocker | Status |
|---|---|---|
| 1 | Auth Site URL (old domain) | NOT VERIFIED — requires Dashboard confirmation |
| 2 | Redirect allowlist (old domain) | NOT VERIFIED — requires Dashboard confirmation |
| 3 | Production schema re-verification | NOT VERIFIED — requires SQL inspection |
| 4 | Domain (asrf.me) + HTTPS | NOT VERIFIED — requires Dashboard + browser test |
| 5 | Preview Access (owner-only) | NOT VERIFIED — requires browser test |
| 6 | Backup/recovery | PLAN PREPARED — not tested |
| 7 | Authenticated E2E | BLOCKED — requires owner browser testing |
| 8 | Production build | NOT RUN — requires .env.production.local + Wrangler auth |

### No Production Changes Made
No Git mutations, migrations, configuration changes, commits, pushes, or deployments.

### Production Verdict: NO-GO
8 blockers remain. No deployment will proceed until all critical items are verified and the owner explicitly approves.