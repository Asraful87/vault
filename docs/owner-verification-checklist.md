# Owner Verification Checklist — Production Readiness

**Date:** Phase 4.2.7 (post-build)
**Target:** https://asrf.me
**Production project ref:** zbqqrgfnerqrwesfxnnl
**Dev project ref:** yiwamyomwnejkwhpugcq
**Disposable project ref:** xuuunuwwfvancmbqmdot

---

## Already Verified (Do NOT Repeat)

| Gate | Status | Evidence |
|---|---|---|
| TypeScript (`npx tsc -b`) | ✅ PASS | 0 errors |
| Unit tests (`npm test`) | ✅ PASS | 279/279 pass, 0 fail |
| Lint (`npx oxlint`) | ✅ PASS | 0 errors (warnings only) |
| Local build (`npm run build:local`) | ✅ PASS | 1.03s |
| Preview build (`npm run build:preview`) | ✅ PASS | 885ms |
| Production build (`npm run build:production`) | ✅ PASS | 1.01s, 1.17 MB dist |
| Wrangler CLI | ✅ AVAILABLE + AUTHENTICATED | v4.176.1 |
| Production 13 read-only checks | ✅ PASS (owner-reported) | Sanitized PASS |
| `folder_deletable` anon EXECUTE revoke | ✅ PASS (owner-reported) | Sanitized PASS |
| Disposable validation (15 tests) | ✅ PASS (owner-reported) | Sanitized PASS |
| Two-user RLS isolation (runtime) | ✅ PASS (owner-reported) | Sanitized PASS |

---

## Outstanding Gates (6) — Owner Must Execute

### Gate 1: Cloudflare Domain and HTTPS

**Steps:**
1. Open Cloudflare Dashboard → Pages → ashraful-vault (or project name)
2. Navigate to Custom Domains
3. Verify `asrf.me` is listed and status = "Active"
4. Verify SSL/TLS certificate is valid (not expired, not pending)
5. Open browser → `https://asrf.me`
6. Verify: page loads, padlock icon shows, certificate valid
7. Check certificate expiry date (should be > 30 days from now)

**Expected Results:**
- asrf.me listed as custom domain with "Active" status
- SSL certificate issued by Cloudflare (not self-signed)
- Browser shows secure connection (padlock)
- No mixed content warnings

**Report:** PASS / FAIL with evidence (screenshot or description)

---

### Gate 2: Production Worker-to-R2 Binding

**Steps:**
1. Open Cloudflare Dashboard → Pages → project → Settings → Functions
2. Navigate to R2 Bucket Bindings (or check wrangler.toml in repo)
3. Verify `VAULT_BUCKET` binding exists for Production environment
4. Verify bucket name = `ashraful-vault-prod`
5. Verify it is NOT `ashraful-vault-dev`

**Expected Results:**
- `VAULT_BUCKET` binding present in Production environment
- Bucket name = `ashraful-vault-prod`
- No shared binding with Preview/Dev

**Report:** PASS / FAIL with evidence

---

### Gate 3: Preview Access Owner-Only Restriction

**Steps:**
1. Open Cloudflare Dashboard → Pages → project → Settings → Access (or Cloudflare Access)
2. Verify Preview deployments are protected by Cloudflare Access
3. OR verify Preview deployments are disabled entirely
4. Open an incognito/private browser window
5. Navigate to a Preview deployment URL (e.g., `https://<preview-hash>.ashraful-vault.pages.dev`)
6. Verify: Access denied or login prompt (NOT publicly accessible)

**Expected Results:**
- Incognito browser cannot access Preview deployment without authentication
- OR Preview deployments return 404/disabled

**Report:** PASS / FAIL with evidence

---

### Gate 4: Supabase Site URL and Redirect Allowlist

**Steps:**
1. Open Supabase Dashboard → project `zbqqrgfnerqrwesfxnnl` → Authentication → URL Configuration
2. Verify **Site URL** = `https://asrf.me`
3. Verify **Redirect URLs** include:
   - `https://asrf.me`
   - `https://asrf.me/**`
   - `https://www.asrf.me` (if applicable)
   - `https://*.pages.dev` (for Preview)
4. Verify **NOT** pointing to old domain (`vault-cg6.pages.dev`)
5. Test password reset flow: trigger reset → verify redirect goes to `https://asrf.me`

**Expected Results:**
- Site URL = `https://asrf.me`
- Redirect allowlist includes asrf.me and Pages domains
- No old domain references
- Password reset email links redirect to asrf.me

**Report:** PASS / FAIL with evidence

---

### Gate 5: Dev/Disposable Authenticated Functional E2E

**Steps (run against Dev or Disposable environment):**

1. **Authentication:**
   - Login with test user → verify session persists on refresh → logout → verify session cleared

2. **Files:**
   - Upload a file (small + large) → verify appears in list
   - Download → verify file integrity (checksum match)
   - Preview → verify renders correctly
   - Rename → verify new name persists

3. **Folders:**
   - Create folder → verify appears
   - Rename → verify persists
   - Move item into folder → verify parent relationship
   - Delete folder → verify trashed with subtree

4. **Organization:**
   - Favorite an item → verify appears in favorites list
   - Unfavorite → verify removed
   - Search → verify returns matching items
   - Filter by type/status → verify correct results
   - Sort by name/date → verify correct order

5. **Trash:**
   - Trash an item → verify moved to trash
   - Restore → verify restored to original location
   - Trash folder → verify subtree trashed
   - Restore folder → verify subtree restored

6. **Reliability:**
   - Upload large file (>10MB) → verify completes
   - Interrupt upload (close browser) → verify orphan cleanup on retry
   - Upload duplicate → verify deduplication or appropriate error
   - Trigger network error → verify error message shown (not generic 502)

7. **UI:**
   - Desktop (1920x1080) → verify layout correct
   - Mobile (375x667) → verify responsive, no overflow
   - Tablet (768x1024) → verify responsive

**Expected Results:**
- All operations complete without errors
- No data loss or corruption
- Error messages are specific (not generic 502)
- UI renders correctly at all breakpoints

**Report:** PASS / FAIL per category with reproducible steps for any FAIL

---

### Gate 6: Disposable Database + R2 Backup/Recovery Test

**Steps (run against Disposable project `xuuunuwwfvancmbqmdot` + R2 bucket):**

1. **Database Backup:**
   - Run `pg_dump` against disposable project
   - Save to secure location (encrypted drive, NOT Git)
   - Record SHA-256 hash of dump file
   - Verify dump file is not empty

2. **R2 Backup:**
   - Download all objects from disposable R2 bucket
   - Save to secure location
   - Record SHA-256 manifest of all objects
   - Verify object count matches bucket listing

3. **Restore Test (Disposable Only):**
   - Create a NEW disposable project (or reset existing)
   - Restore pg_dump via `pg_restore`
   - Verify all tables, constraints, triggers, functions present
   - Upload R2 objects to new bucket
   - Verify object count and hashes match

4. **Integrity Verification:**
   - Run post-restore verification queries (9 from disposable validation package)
   - Verify all constraints, triggers, functions, RLS, indexes present
   - Verify status values are canonical
   - Verify no data corruption

**Expected Results:**
- pg_dump succeeds, file non-empty, hash recorded
- R2 download succeeds, all objects retrieved, manifest recorded
- Restore succeeds on fresh disposable project
- All 9 verification queries PASS on restored database
- R2 objects match (count + hash)

**CRITICAL SAFETY:**
- ❌ NEVER restore to Production
- ❌ NEVER restore to Dev
- ✅ ONLY restore to a NEW disposable project
- ❌ NEVER upload backups to Git
- ❌ NEVER export plaintext encryption keys

**Report:** PASS / FAIL with evidence (hashes, counts, query results)

---

## Consolidated Report Template

After completing all 6 gates, report:

### Gate Results

| Gate | Status | Evidence Summary |
|---|---|---|
| 1. Domain + HTTPS | PASS/FAIL/NOT VERIFIED | |
| 2. Worker→R2 binding | PASS/FAIL/NOT VERIFIED | |
| 3. Preview Access | PASS/FAIL/NOT VERIFIED | |
| 4. Site URL + redirects | PASS/FAIL/NOT VERIFIED | |
| 5. Authenticated E2E | PASS/FAIL/NOT TESTED | |
| 6. Backup/recovery | PASS/FAIL/NOT TESTED | |

### Blockers (if any)

| # | Blocker | Severity | Gate | Required Action |
|---|---|---|---|---|
| | | | | |

### Confirmed Working Features

| Feature | Status | Evidence |
|---|---|---|
| | | |

### Failed Tests (if any)

| Test | Category | Repro Steps | Error |
|---|---|---|---|
| | | | |

### Smallest Safe Next Action

[One sentence describing the single most important next step]

---

## Safety Reminders

- ❌ No Production writes or destructive operations
- ❌ No migrations or configuration changes
- ❌ No commit, push, or deployment
- ❌ No secrets in logs
- ✅ Preserve Local Vault
- ✅ Restore only to Disposable, never Production/Dev
- ❌ Do not claim dashboard/browser checks passed without actual evidence

---

## Final Status

| Field | Value |
|---|---|
| RELEASE COMPLETE | NO — 9 gates remain |
| PRODUCTION BUILD | ✅ PASS (1.01s) |
| LOCAL PREFLIGHT | ✅ PASS (TSC, tests, lint, builds) |
| OWNER-REPORTED GATES | ✅ PASS (4 gates) |
| OWNER-EXECUTED GATES | ⚠️ PENDING (6 gates) |
| FINAL VERDICT | **STRICT NO-GO** |

**STOP — Awaiting owner execution of 6 gates and report. No commit, push, or deploy until all gates PASS and owner explicitly approves.**