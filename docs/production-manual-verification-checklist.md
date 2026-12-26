# Production Manual Verification Checklist

## Canonical Production Domain

- **Canonical Production URL:** https://asrf.me (custom domain, owner-confirmed)
- **Previous Pages URL:** https://vault-cg6.pages.dev (may redirect or retain access; do not change without approval)
- **Cloudflare Pages project:** vault (Production branch: main)

### Domain Verification (READ-ONLY — do not change DNS or settings)

1. **Cloudflare Dashboard → Pages → vault → Custom domains:**
   - Verify srf.me is attached to the Production project
   - Verify HTTPS certificate is active (green lock)
   - **Report back:** Attached? Certificate active?

2. **DNS resolution:**
   - Run: 
slookup asrf.me or dig asrf.me
   - **Report back:** Does it resolve to Cloudflare Pages?

3. **Supabase Dashboard → Authentication → URL Configuration:**
   - Site URL must be https://asrf.me
   - Redirect allowlist must include https://asrf.me callbacks
   - Password-reset redirect must use https://asrf.me
   - **Report back:** Site URL value? Redirect URLs listed?

4. **Supabase Dashboard → Project Settings → General:**
   - Confirm project ref is zbqqrgfnerqrwesfxnnl
   - **Report back:** Confirmed?

5. **Browser test:**
   - Open https://asrf.me in browser
   - **Report back:** Does it load? HTTPS lock present? Any redirect to vault-cg6.pages.dev?

**Status:** READ-ONLY inspection only. No changes authorized.

**Date prepared:** Phase 4.0 reconciliation

**Owner:** Project owner (manual execution required)

---

## A. Cloudflare Dashboard — Production Environment

### A.1 R2 Binding (CRITICAL)
- [ ] Open Cloudflare Dashboard → Workers & Pages → `vault` → Settings → Bindings (or Functions → Settings → Bindings).
- [ ] Select the **Production** environment.
- [ ] Find the R2 bucket binding with variable name `VAULT_BUCKET`.
- [ ] Verify it points to `ashraful-vault-prod` (NOT `ashraful-vault-dev`).
- [ ] If it points to `ashraful-vault-dev`, change it to `ashraful-vault-prod` and save.
- [ ] Select the **Preview** environment and confirm `VAULT_BUCKET` → `ashraful-vault-dev`.

### A.2 Runtime Secrets (CRITICAL)
- [ ] Open Cloudflare Dashboard → Workers & Pages → `vault` → Settings → Environment Variables (Production).
- [ ] Verify these three secret **names** are present (do not print values):
  - `SUPABASE_URL`
  - `SUPABASE_PUBLISHABLE_KEY`
  - `VAULT_OWNER_ID`
- [ ] If any are missing, add them using Production Supabase values (`https://zbqqrgfnerqrwesfxnnl.supabase.co`, Production publishable key, Production owner UUID).
- [ ] Verify none of these are stored as plaintext build variables (they must be encrypted secrets).

### A.3 Build Variables (Production)
- [ ] Verify these build variables are configured in the Production environment:
  - `VITE_SUPABASE_URL` = `https://zbqqrgfnerqrwesfxnnl.supabase.co`
  - `VITE_SUPABASE_PUBLISHABLE_KEY` = Production publishable key
  - `VITE_DEVELOPMENT_SUPABASE_URL` = `https://yiwamyomwnejkwhpugcq.supabase.co`
  - `VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY` = Development publishable key
  - `VITE_VAULT_ENV` = `production`
  - `VAULT_PRODUCTION_READY` = `true`

### A.4 Build Settings
- [ ] Production branch: `main`
- [ ] Build command: `npm run build`
- [ ] Build output directory: `dist`
- [ ] Root directory: repository root
- [ ] Node.js: 22.6 or newer

### A.5 Preview Environment
- [ ] Verify Preview build variables use Development project values.
- [ ] Verify Preview runtime Secrets use Development values.
- [ ] Verify Preview R2 binding → `ashraful-vault-dev`.

---

## B. Supabase Dashboard — Production Project (`zbqqrgfnerqrwesfxnnl`)

### B.1 Authentication
- [ ] Public sign-up is disabled.
- [ ] Single owner user exists.
- [ ] Email/password provider is enabled.
- [ ] Password-reset redirect URL is configured (exact Production origin).
- [ ] HTTPS/custom domain is enabled.

### B.2 Read-Only Schema Inspection

Run the following in the Production SQL Editor (READ-ONLY, no writes):

```sql
-- Tables
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public' AND table_name LIKE 'cloud_vault_%'
ORDER BY table_name;

-- Columns
SELECT table_name, column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name LIKE 'cloud_vault_%'
ORDER BY table_name, ordinal_position;

-- Constraints
SELECT conrelid::regclass AS table_name, conname, contype,
       pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid::regclass::text LIKE 'cloud_vault_%'
ORDER BY conrelid::regclass::text, conname;

-- Triggers
SELECT event_object_table AS table_name, trigger_name,
       event_manipulation, action_timing, action_statement
FROM information_schema.triggers
WHERE event_object_table LIKE 'cloud_vault_%'
ORDER BY event_object_table, trigger_name;

-- Functions
SELECT proname, prokind, prosecdef, provolatile, proconfig
FROM pg_proc
WHERE proname IN ('cloud_vault_validate_parent', 'cloud_vault_sync_trash_subtree')
ORDER BY proname;

-- RLS (using pg_class + pg_namespace for correct force-RLS detection)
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

-- Policies
SELECT tablename, policyname, cmd, roles, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename LIKE 'cloud_vault_%'
ORDER BY tablename, policyname;

-- Indexes
SELECT tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public' AND tablename LIKE 'cloud_vault_%'
ORDER BY tablename, indexname;
```

### B.3 Expected Production Schema (from migrations 1–4)

**Tables (4 cloud):** `cloud_vault_config`, `cloud_vault_items`, `cloud_vault_chunks`, `cloud_vault_favorites`

**Required columns on `cloud_vault_items`:**
- `id` (uuid, PK)
- `owner_id` (uuid, FK → auth.users)
- `item_kind` (text, check: file/folder)
- `encrypted_metadata` (text, not null)
- `metadata_iv` (text, not null)
- `status` (text, check: uploading/complete/deleting/trashed)
- `chunk_count` (integer, default 0)
- `chunk_size` (integer, default 0)
- `data_length` (bigint, default 0)
- `parent_id` (uuid, nullable)
- `parent_indexed` (boolean, not null, default false)
- `created_at` (timestamptz)
- `updated_at` (timestamptz)

**Required constraints:**
- `cloud_vault_items_status_check` (status in uploading/complete/deleting/trashed)
- `cloud_vault_items_kind_status_check` (folder: complete/trashed, 0/0; file: uploading/complete/deleting/trashed, chunk_count>0, chunk_size=4194304)
- `cloud_vault_items_parent_not_self` (parent_id is null or <> id)

**Required triggers:**
- `cloud_vault_validate_parent` (BEFORE INSERT OR UPDATE)
- `cloud_vault_sync_trash_subtree` (BEFORE UPDATE)

**Required functions:**
- `cloud_vault_validate_parent()` — with advisory lock, cycle detection, folder validation, move support
- `cloud_vault_sync_trash_subtree()` — subtree status propagation

**Required indexes:**
- `cloud_vault_items_parent_lookup` (owner_id, parent_id) WHERE parent_indexed
- `cloud_vault_items_trash_lookup` (owner_id) WHERE status=trashed
- `cloud_vault_items_parent_lookup_all` (owner_id, parent_id)

**Required RLS:** enabled + forced on all 4 tables, owner-only policies.

**Required grants:** authenticated role has select/insert/update/delete on all 4 tables; anon has none.

### B.4 Migration Status Verification

| Migration | Expected | Verify by |
|---|---|---|
| `20261221173500_initial_vault_schema.sql` | Applied | Local vault tables exist |
| `20261221221300_cloud_mvp.sql` | Applied | Cloud tables exist with base columns |
| `20261222000000_cloud_delete_safety.sql` | Applied | `parent_id`, `parent_indexed` columns exist; `cloud_vault_validate_parent` trigger exists |
| `20261223000000_cloud_rename_move_favorites_trash.sql` | **NOT VERIFIED** | Check: `trashed` in status constraint, `cloud_vault_favorites` table exists, `cloud_vault_sync_trash_subtree` trigger exists, `cloud_vault_items_kind_status_check` constraint exists |

### B.5 Security Attributes (functions)
Run this to verify security attributes match the migration (SECURITY INVOKER, VOLATILE, search_path = public, pg_temp):

```sql
SELECT proname, prosecdef AS security_definer, provolatile, proconfig
FROM pg_proc
WHERE proname IN ('cloud_vault_validate_parent', 'cloud_vault_sync_trash_subtree');
```

Expected: `prosecdef = false` (INVOKER), `provolatile = 'v'` (VOLATILE), `proconfig` contains `search_path=public, pg_temp`.

---

## C. Dev Verification (already completed)

> **Repository status note:** The working tree is NOT CLEAN. There are 11 modified tracked files and 30+ untracked files (new Cloud Vault modules, tests, and documentation). All changes are preserved. No commits, resets, or clean operations have been performed. TypeScript compilation is clean (0 errors) and all 279 tests pass, but the git working tree contains uncommitted work.

| Check | Status |
|---|---|
| `parent_indexed` column | ✅ Present (Plan A applied) |
| `cloud_vault_validate_parent` trigger | ✅ Present and enabled |
| `cloud_vault_sync_trash_subtree` trigger | ✅ Present and enabled |
| `cloud_vault_favorites` table | ✅ Present |
| Status constraint (uploading/complete/trashed) | ✅ Present |
| 279 tests pass | ✅ |
| TypeScript clean | ✅ |
| Lint 0 errors | ✅ |
| Local + preview builds succeed | ✅ |
| CloudVault CSS bundled | ✅ |

---

## D. Summary of what requires manual action

1. **Cloudflare Dashboard:** Verify/correct R2 binding, runtime Secrets, build variables, build settings, Preview config.
2. **Supabase SQL Editor (Production):** Run the read-only inspection queries above and compare against the expected schema.
3. **Supabase Dashboard (Production):** Verify Auth settings (sign-up disabled, owner user, redirect URL, HTTPS).
4. **Authenticated E2E testing:** The owner performs browser-based testing using their own Dev credentials. Report only sanitized PASS/FAIL results (e.g., 'unlock succeeded', 'items loaded without 502'). Do NOT share passwords, recovery keys, or any credentials.
5. **Code changes (requires approval):** Worker error observability, interrupted upload cleanup.

Until all critical items (R2 binding, runtime Secrets, migration 4 verification, schema audit) are confirmed, the Production verdict remains **NO-GO**.
