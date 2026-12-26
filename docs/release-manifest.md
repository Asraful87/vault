# Release Manifest — Ashraful Vault Production Release

**Date:** Phase 4.2.2
**Branch:** feature/premium-vault-redesign
**Feature HEAD:** 44ac725
**Main HEAD:** e0de8fc
**Status:** DRAFT — no staging, committing, or pushing performed

---

## 1. Already Committed Files (on feature branch, not on main)

These files are committed on the feature branch (44ac725) but NOT on main (e0de8fc):

| Commit | Description | Key files |
|---|---|---|
| 44ac725 | Phase 2.3: cloud rename/move/favorites/trash + UI scaffolding | Cloud Vault features, migrations 3-4, Worker routes |
| e0de8fc | docs: preserve delete-safety migration setup guidance | Migration docs |
| c04fcb0 | chore: prepare isolated cloud production release | Build config, env separation |
| 1933266 | fix: guard cloud key before deleting cloud files | Deletion safety |
| ced81d2 | new changes | Initial cloud features |
| c978683 | docs: add security review summary | Security review |

## 2. Modified Tracked Files (11 files — uncommitted changes)

| File | Change type | Required for release? |
|---|---|---|
| README.md | Documentation | Yes |
| SECURITY-REVIEW.md | Documentation (migration 4 status corrected) | Yes |
| docs/production-release-checklist.md | Documentation (canonical domain + migration 4) | Yes |
| package.json | Dependencies/scripts | Yes |
| src/App.css | Styling | Yes |
| src/App.tsx | UI (Local Vault + Cloud entry) | Yes |
| src/CloudVault.css | Styling (CSS import fix) | Yes |
| src/components/CloudVault.tsx | Cloud Vault UI (1940+ lines) | Yes |
| src/lib/cloudApi.ts | Cloud API client | Yes |
| src/lib/cloudCrypto.ts | Encryption (content fingerprinting) | Yes |
| src/lib/localVault.ts | Local Vault (preserved, not modified this session) | Yes |

## 3. Required Untracked Files (30+ files — all needed for release)

### Cloud Vault Core
- src/components/CloudVault.tsx (modified tracked — listed above)
- src/lib/cloudApi.ts (modified tracked)
- src/lib/cloudCrypto.ts (modified tracked)
- src/lib/cloudAuth.ts
- src/lib/cloudAvatar.ts
- src/lib/cloudSavedSearches.ts
- src/lib/cloudTransfer.ts

### UI Components
- src/components/Avatar.tsx
- src/components/AvatarEditor.tsx
- src/components/TransferFromLocalPanel.tsx
- src/components/VaultDashboard.tsx
- src/components/search/HighlightedText.tsx
- src/components/search/KeywordDialog.tsx
- src/components/search/SearchResultsPanel.tsx
- src/components/search/search.css
- src/components/search/useSearchWorkspace.ts

### Libraries
- src/lib/avatar.ts
- src/lib/avatarStorage.ts
- src/lib/dashboard.ts
- src/lib/expiry.ts
- src/lib/folderArchive.ts
- src/lib/folderSources.ts
- src/lib/localTransferSource.ts
- src/lib/organization.ts
- src/lib/ownerIdentity.ts
- src/lib/reminder.ts
- src/lib/search/ (directory)
- src/lib/transferEngine.ts
- src/lib/transferMetadata.ts
- src/lib/transferPanel.ts
- src/lib/transferPlanner.ts
- src/lib/transferTypes.ts
- src/lib/zipWriter.ts

### Styling
- src/avatar.css
- src/dashboard.css
- src/transferPanel.css

### Tests (30+ test files)
- tests/avatar.test.ts, tests/avatarStorage.test.ts
- tests/cloudAuth.test.ts, tests/cloudAvatar.test.ts
- tests/cloudDuplicates.test.ts, tests/cloudTransfer.test.ts
- tests/dashboard.test.ts, tests/expiry.test.ts
- tests/folderArchive.test.ts, tests/folderSources.test.ts
- tests/localTransferSource.test.ts, tests/organization.test.ts
- tests/ownerIdentity.test.ts, tests/reminder.test.ts
- tests/searchContent.test.ts, tests/searchEngine.test.ts
- tests/searchIntegration.test.ts, tests/searchNormalize.test.ts
- tests/searchRegistry.test.ts
- tests/transferEngine.test.ts, tests/transferMetadata.test.ts
- tests/transferPanel.test.ts, tests/transferPlanner.test.ts
- tests/zipWriter.test.ts

### Documentation
- docs/production-manual-verification-checklist.md (new)
- docs/phase-4.2-deployment-plan.md (new)

## 4. Local-Only Files (MUST NEVER BE COMMITTED)

| File | Reason |
|---|---|
| .env.local | Contains Dev credentials |
| .env.preview.local | Contains Dev credentials |
| .env.production.local | Will contain Production credentials (owner creates) |
| .dev.vars | Dev runtime secrets |
| .wrangler/ | Cloudflare CLI state |
| dist/ | Build output |
| supabase/.temp/ | Supabase CLI temp files |
| *.pem, *.key, *.p12, *.pfx | Certificates/keys |

## 5. Required Migration Files (in order)

| # | File | Status in Dev | Status in Production |
|---|---|---|---|
| 1 | 20261221173500_initial_vault_schema.sql | Present | Confirmed applied |
| 2 | 20261221221300_cloud_mvp.sql | Present | Confirmed applied |
| 3 | 20261222000000_cloud_delete_safety.sql | Present (parent_indexed added via Plan A) | Confirmed applied |
| 4 | 20261223000000_cloud_rename_move_favorites_trash.sql | Present (triggers exist) | NOT VERIFIED |

**Migration 4 is required by the current code** (trash/restore/favorites/rename/move). Its Production status must be confirmed before deployment.

## 6. Required Worker & Frontend Files

- functions/api/cloud/[[path]].ts (Worker — 1036 lines, 26 routes)
- src/components/CloudVault.tsx (Cloud Vault UI)
- src/lib/cloudApi.ts (API client)
- src/lib/cloudCrypto.ts (Encryption)
- src/lib/cloudAuth.ts (Auth)
- scripts/build-target.mjs (Build script)
- scripts/deploymentConfig.ts (Build validation)
- wrangler.toml (Cloudflare config)

## 7. Build Script Audit (scripts/build-target.mjs)

### Wrangler Commands Used
| Command | Purpose | Read-only? | Mutates remote? |
|---|---|---|---|
| wrangler pages secret list --project-name=vault | Verify 3 secrets exist | YES | NO |
| wrangler r2 bucket list | Verify R2 bucket exists | YES | NO |

**Assessment:** Both commands are read-only. No remote mutations.

### Environment Value Leakage
- console.log('Preview bundle configuration verified (values redacted).') — explicitly redacted
- No other console.log of environment values
- erifyBundleContainsSettings checks values are in bundle but does not log them

**Assessment:** No environment value leakage in logs.

### Build Output Security
- CSP generated per build with exact Supabase origin (no wildcard)
- No service-role key in frontend bundle (only public publishable key)
- Owner email not in bundle (verified in prior phase)

## 8. Proposed Commit & Merge Sequence (REQUIRES APPROVAL)

1. **Stage all required files** (modified + untracked, excluding .gitignored)
2. **Create commit** on feature branch with descriptive message
3. **Merge feature branch into main** (fast-forward or merge commit)
4. **Push main to origin** (triggers Cloudflare Pages build)
5. **Verify deployment** at https://asrf.me

**DO NOT EXECUTE** without explicit owner approval.

## 9. Blockers Preventing Release

| # | Blocker | Status |
|---|---|---|
| 1 | Production R2 binding not verified | NOT VERIFIED |
| 2 | Production runtime Secrets not verified | NOT VERIFIED |
| 3 | Production migration 4 not verified | NOT VERIFIED |
| 4 | Production schema not audited | NOT VERIFIED |
| 5 | Production Auth settings not verified | NOT VERIFIED |
| 6 | Domain (asrf.me) not verified | NOT VERIFIED |
| 7 | Backup/recovery not verified | NOT VERIFIED |
| 8 | Authenticated E2E not tested | BLOCKED |
| 9 | Production build not run | NOT RUN (requires .env.production.local + Wrangler auth) |

## 10. Final Decision

| Field | Value |
|---|---|
| RELEASE COMPLETE | NO — 9 blockers remain |
| PRODUCTION BUILD | NOT RUN |
| GIT RELEASE INTEGRITY | PASS (all required files present, none accidentally ignored) |
| PRODUCTION SAFETY | NOT VERIFIED |
| FINAL VERDICT | NO-GO |

**No Git mutations, merges, pushes, or deployments have been performed.**
**All changes preserved. No files created, modified, or deleted beyond this documentation.**