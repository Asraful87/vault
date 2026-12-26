# Phase 4.2.3.4 — Owner Configuration Completion & Release Gate Preparation

**Status:** DRAFT — awaiting owner verification
**Target:** https://asrf.me

---

## A. Cloudflare Access Setup Guide — Preview Protection

### Cloudflare Pages Preview URL Patterns

Cloudflare Pages Preview deployments use these URL patterns:
- https://<commit-hash>.vault.pages.dev — per-commit preview
- https://<branch-name>.vault.pages.dev — branch preview (for non-main branches)

The Production custom domain https://asrf.me is SEPARATE from these preview URLs.

### Recommended: Cloudflare Access (Zero Trust)

**Narrowest safe policy:**

1. Open Cloudflare Dashboard → Zero Trust → Access → Applications
2. Click "Add an application" → "Self-hosted"
3. Application name: "Vault Preview Deployments"
4. Application domain: *.vault.pages.dev
   - This matches ALL preview deployment URLs
   - Does NOT match srf.me (custom domain, separate)
   - Does NOT match ault-cg6.pages.dev (old Pages URL, if retained)
5. Policy name: "Owner only"
6. Action: "Allow"
7. Include rule: Email = [owner's email address]
8. (Optional) Add "Bypass" for specific paths if needed (not recommended)
9. Save

**What this protects:**
- All *.vault.pages.dev Preview URLs require owner authentication
- Production custom domain srf.me is NOT affected
- Production Pages URL (if used) is NOT affected
- Worker API routes on Preview are protected (they go through the same Access policy)

**What this does NOT protect:**
- The Worker API directly (if someone knows the Worker URL) — but Worker requires JWT + owner allowlist
- Direct R2 access — R2 is private, no public access

### Alternative: Disable Preview Deployments

If Cloudflare Access is not available or too complex:

1. Open Cloudflare Dashboard → Pages → vault → Settings → Builds & deployments
2. Set "Preview deployments" to "Disabled"
3. Save

**Pros:** Simplest, eliminates exposure entirely
**Cons:** No Preview testing before Production deploy

### Owner Action Required
Choose one option and confirm. No settings will be changed without approval.

---

## B. Auth Configuration Checklist (Owner to Perform)

### Supabase Dashboard → Authentication → URL Configuration

- [ ] **Site URL:** Set to https://asrf.me (currently https://vault-cg6.pages.dev)
- [ ] **Redirect URLs:** Add https://asrf.me
- [ ] **Redirect URLs:** Add https://asrf.me/**
- [ ] (Optional) Retain temporarily: https://vault-cg6.pages.dev and https://vault-cg6.pages.dev/**
- [ ] Click **Save**

### Password Reset Verification (after change)
- [ ] Open https://asrf.me in browser
- [ ] Trigger password reset (if UI available) or use Supabase auth
- [ ] Confirm reset email link redirects to https://asrf.me
- [ ] Confirm no redirect to ault-cg6.pages.dev (unless intentionally retained)

### Recovery Verification
- [ ] Test session refresh (reload page while logged in)
- [ ] Verify session persists after refresh
- [ ] Verify logout clears session
- [ ] Verify re-login works

**What to report back:** "Site URL updated: YES/NO", "Redirects added: YES/NO", "Password reset test: PASS/FAIL", "Session refresh: PASS/FAIL"

**Do NOT share:** Passwords, recovery keys, or any credentials.

---

## C. Production Schema SQL Query Review

### Review of all 9 queries

| # | Query | Target | Read-only? | Covers migrations 1-4? | Correct? |
|---|---|---|---|---|---|
| 1 | Tables (information_schema.tables) | cloud_vault_* | ✅ Yes | ✅ Yes (all tables) | ✅ Correct |
| 2 | Columns (information_schema.columns) | cloud_vault_* | ✅ Yes | ✅ Yes (parent_id, parent_indexed) | ✅ Correct |
| 3 | Constraints (pg_constraint) | cloud_vault_* | ✅ Yes | ✅ Yes (status, kind_status, parent_not_self) | ✅ Correct |
| 4 | Triggers (information_schema.triggers) | cloud_vault_* | ✅ Yes | ✅ Yes (validate_parent, sync_trash_subtree) | ✅ Correct |
| 5 | Functions (pg_proc) | validate_parent, sync_trash_subtree | ✅ Yes | ✅ Yes (both functions) | ✅ Correct |
| 6 | RLS (pg_class + pg_namespace) | cloud_vault_* | ✅ Yes | ✅ Yes (relrowsecurity, relforcerowsecurity) | ✅ Correct (fixed from pg_tables.forcerole) |
| 7 | Policies (pg_policies) | cloud_vault_* | ✅ Yes | ✅ Yes (owner-only policies) | ✅ Correct |
| 8 | Indexes (pg_indexes) | cloud_vault_* | ✅ Yes | ✅ Yes (parent_lookup, trash_lookup, parent_lookup_all) | ✅ Correct |
| 9 | Function security attributes (pg_proc) | Both functions | ✅ Yes | ✅ Yes (prosecdef, provolatile, proconfig) | ✅ Correct |

### Additional verification needed
- **Migration 1 tables** (local vault): owner_profile, ault_sessions, login_attempts, ault_items, ile_encryption, ault_keys, ault_shares, udit_events — not covered by cloud_vault_% filter. If needed, run: SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('owner_profile','vault_sessions','login_attempts','vault_items','file_encryption','vault_keys','vault_shares','audit_events')

### All queries are:
- ✅ Read-only (SELECT only, no writes)
- ✅ Target the correct schema (public)
- ✅ Cover migrations 1-4 (via cloud_vault_% filter + function names)
- ✅ Use PostgreSQL-compatible syntax
- ✅ Do not expose user data (only schema metadata)

---

## D. Backup Execution Checklist (Zero-Cost, Manual)

### Pre-Backup
- [ ] Production Supabase project ref confirmed: zbqqrgfnerqrwesfxnnl
- [ ] Production R2 bucket confirmed: shraful-vault-prod
- [ ] Sufficient local disk space available
- [ ] No active uploads in progress (Production Vault is empty — OK)
- [ ] psql and pg_dump installed
- [ ] wrangler CLI authenticated (
px wrangler whoami)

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
- [ ] Move backup to encrypted location (encrypted drive or password-protected archive)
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

### Retention
- [ ] Keep last 3 full backups
- [ ] Test restore quarterly
- [ ] Store at least one backup off-site

**Do NOT run any of these steps without explicit approval.** This checklist is a preparation document only.

---

## E. Release Readiness — Evidence Tracker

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

### Owner-Reported
| Item | Status | Evidence |
|---|---|---|
| Production Supabase identity | PASS | Dashboard inspection |
| Production RLS/triggers | PASS | SQL inspection |
| Production R2 binding → ashraful-vault-prod | PASS | Dashboard inspection |
| Three runtime Secrets present | PASS | Dashboard inspection |

### Directly Verified
| Item | Status | Evidence |
|---|---|---|
| (none yet — all require Dashboard/SQL access) | — | — |

### Not Verified
| Item | Status | Owner Action |
|---|---|---|
| Supabase Site URL = https://asrf.me | NOT VERIFIED | Dashboard → Auth → URL Configuration |
| Redirect allowlist (asrf.me) | NOT VERIFIED | Dashboard → Auth → URL Configuration |
| Production schema (migrations 1-4) | NOT VERIFIED | Run 9 SQL queries (READ-ONLY) |
| Domain (asrf.me) + HTTPS | NOT VERIFIED | Dashboard + browser test |
| Preview exposure addressed | NOT VERIFIED | Choose Access/Disable/Public option |
| Backup/recovery tested | NOT VERIFIED | Run backup + restore test |
| Production build | NOT RUN | Create .env.production.local + Wrangler auth |

### Blocked
| Item | Status | Blocker |
|---|---|---|
| Authenticated E2E testing | BLOCKED | Requires owner browser testing with own credentials |

### Remaining Deployment Blockers

| # | Blocker | Status |
|---|---|---|
| 1 | Auth Site URL (old domain) | NOT VERIFIED — requires Dashboard action |
| 2 | Redirect allowlist (old domain) | NOT VERIFIED — requires Dashboard action |
| 3 | Production schema re-verification | NOT VERIFIED — requires SQL inspection |
| 4 | Domain (asrf.me) + HTTPS | NOT VERIFIED — requires Dashboard + browser test |
| 5 | Preview exposure | NOT VERIFIED — requires owner decision |
| 6 | Backup/recovery | PLAN PREPARED — not tested |
| 7 | Authenticated E2E | BLOCKED — requires owner browser testing |
| 8 | Production build | NOT RUN — requires .env.production.local + Wrangler auth |

### No Production Changes Made
No Git mutations, migrations, configuration changes, commits, pushes, or deployments.

### Production Verdict: NO-GO
8 blockers remain. No deployment will proceed until all critical items are verified and the owner explicitly approves.