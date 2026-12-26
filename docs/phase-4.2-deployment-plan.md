# Phase 4.2 — Production Deployment Plan (DRAFT — NOT APPROVED)

**Status:** DRAFT — awaiting owner approval before any deployment action.
**Canonical Production URL:** https://asrf.me
**Previous Pages URL:** https://vault-cg6.pages.dev
**Cloudflare Pages project:** vault
**Production branch:** main

---

## 1. Release Inspection Results

| Item | Value |
|---|---|
| Current branch | feature/premium-vault-redesign |
| Current HEAD | 44ac725 (Phase 2.3: cloud rename/move/favorites/trash + UI scaffolding) |
| main branch HEAD | e0de8fc (docs: preserve delete-safety migration setup guidance) |
| Commits ahead of main | 1 (44ac725) |
| Uncommitted changes | 11 modified tracked + 30+ untracked files |
| Working tree status | NOT CLEAN |

**Note:** The feature branch has 1 commit not on main. Deployment requires merging feature branch into main (requires approval).

## 2. Production Safety Gate — Verification Status

| Gate | Status | Evidence |
|---|---|---|
| R2 binding → ashraful-vault-prod | NOT VERIFIED | Requires Dashboard inspection |
| Runtime Secrets present | NOT VERIFIED | Requires Dashboard inspection |
| Supabase project identity (zbqqrgfnerqrwesfxnnl) | NOT VERIFIED | Requires Dashboard inspection |
| Production schema (migrations 1-4) | NOT VERIFIED | Requires SQL inspection |
| RLS + owner-only access | NOT VERIFIED | Requires SQL inspection |
| Backup/recovery readiness | NOT VERIFIED | Requires Dashboard inspection |
| Domain (asrf.me) attached + HTTPS | NOT VERIFIED | Requires Dashboard inspection |
| Supabase Site URL = https://asrf.me | NOT VERIFIED | Requires Dashboard inspection |

**ALL safety gates are NOT VERIFIED. No deployment can proceed until these are confirmed.**

## 3. Release Validation Results

| Check | Result |
|---|---|
| TypeScript (npx tsc -b) | PASS (0 errors) |
| Tests (npm test) | PASS (279/279) |
| Lint (npx oxlint) | PASS (0 errors, warnings only) |
| Production build | NOT RUN (requires Production env vars) |
| Preview build | PASS (verified in prior phase) |

## 4. Deployment Plan

### 4.1 Release Commit
- **Proposed:** Merge feature/premium-vault-redesign into main, then deploy main
- **Exact commit:** TBD (will be the merge commit on main)
- **Requires:** Explicit owner approval to merge and push

### 4.2 Cloudflare Pages Configuration
- **Project:** vault
- **Production branch:** main
- **Build command:** npm run build
- **Build output:** dist
- **Node version:** 22.6+
- **Canonical URL:** https://asrf.me
- **Previous URL:** https://vault-cg6.pages.dev (redirect or retained — do not change without approval)

### 4.3 Environment Binding Summary
| Binding/Secret | Production Value | Preview Value |
|---|---|---|
| VAULT_BUCKET (R2) | ashraful-vault-prod | ashraful-vault-dev |
| SUPABASE_URL | Production Supabase URL | Dev Supabase URL |
| SUPABASE_PUBLISHABLE_KEY | Production publishable key | Dev publishable key |
| VAULT_OWNER_ID | Production owner UUID | Dev owner UUID |
| VITE_SUPABASE_URL | https://zbqqrgfnerqrwesfxnnl.supabase.co | https://yiwamyomwnejkwhpugcq.supabase.co |
| VITE_VAULT_ENV | production | (unset or development) |

### 4.4 Rollback Procedure
1. Revert main to previous commit (e0de8fc) via git revert
2. Push to main (triggers automatic redeployment)
3. Verify https://asrf.me loads previous version
4. If database changes were applied (none planned), restore from Supabase backup

### 4.5 Post-Deployment Smoke Test Checklist
- [ ] https://asrf.me loads with HTTPS lock
- [ ] Login page renders
- [ ] Unlock with owner credentials succeeds
- [ ] Cloud Vault items load without 502
- [ ] Favorites load
- [ ] Trash/restore works
- [ ] Move/rename works
- [ ] Upload/download works
- [ ] No console errors
- [ ] No cross-wiring to Dev (check Network tab for Supabase URL)

## 4.6 Evidence Tracker

| Check | Status | Evidence Source | Owner Action |
|---|---|---|---|
| asrf.me custom domain attached | NOT VERIFIED | Dashboard inspection required | Cloudflare → Pages → vault → Custom domains |
| HTTPS certificate active | NOT VERIFIED | Dashboard inspection required | Same page — green lock icon |
| DNS resolves to Cloudflare Pages | NOT VERIFIED | 
slookup asrf.me or dig asrf.me | Run from terminal |
| Production R2 binding → ashraful-vault-prod | NOT VERIFIED | Dashboard → Bindings → Production | Report bucket name shown |
| Runtime Secrets present (3 names) | NOT VERIFIED | Dashboard → Env Vars → Production | Report which are present (no values) |
| Production Supabase identity (zbqqrgfnerqrwesfxnnl) | NOT VERIFIED | Dashboard → project selector | Report confirmed project ref |
| Supabase Site URL = https://asrf.me | NOT VERIFIED | Dashboard → Auth → URL Configuration | Report Site URL value |
| Supabase redirect allowlist includes asrf.me | NOT VERIFIED | Dashboard → Auth → URL Configuration | Report redirect URLs listed |
| Production schema (migrations 1-4) | NOT VERIFIED | SQL inspection (read-only) | Run queries from checklist, report output |
| RLS + FORCE RLS on all cloud tables | NOT VERIFIED | SQL inspection (read-only) | Report rowsecurity/forcerowsecurity values |
| Function security attributes (INVOKER, VOLATILE) | NOT VERIFIED | SQL inspection (read-only) | Report prosecdef/provolatile/proconfig |
| Backup/recovery readiness | NOT VERIFIED | Dashboard → Database → Backups | Report enabled status + last backup date |
| Preview/Dev isolation maintained | NOT VERIFIED | Dashboard → Preview env | Report Preview binding/secret values (names only) |
| Production build succeeds | NOT RUN | Requires .env.production.local + Wrangler auth | Owner creates .env.production.local and runs npm run build:production |
| Authenticated E2E testing | BLOCKED | Owner-operated browser testing | Report sanitized PASS/FAIL only |

## 4.7 Schema Reconciliation Status

| Item | Status | Details |
|---|---|---|
| Production schema matches migrations | FAIL | Status values ready/deleted vs complete/trashed; missing triggers/functions; missing favorites PK; folder_deletable SECURITY DEFINER |
| Reconciliation migration created | DONE | supabase/migrations/20261228000000_cloud_reconciliation.sql |
| Disposable validation plan created | DONE | docs/disposable-validation-plan.md |
| Reconciliation tested on disposable | NOT RUN | Requires owner to create disposable project |
| folder_deletable security review | NOT COMPLETE | Requires function body inspection |
| Production data state | NOT VERIFIED | Requires row count query |

## 5. STOP — Awaiting Owner Approval

Before any deployment action, the owner must:
1. Complete all manual verification steps from docs/production-manual-verification-checklist.md
2. Confirm all safety gates PASS
3. Explicitly approve: merge feature branch → main, push, and deploy

**No deployment, commit, push, merge, or configuration change will be made without explicit approval.**