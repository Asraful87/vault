# Controlled Production Release Checklist

## Canonical Production Domain

- **Canonical Production URL:** https://asrf.me (custom domain, owner-confirmed)
- **Previous Pages URL:** https://vault-cg6.pages.dev (may redirect or retain access; do not change without approval)
- **Cloudflare Pages project:** vault (Production branch: main)
- **Supabase Site URL:** must be https://asrf.me (verify in Supabase Dashboard)
- **Supabase redirect allowlist:** must include https://asrf.me authentication callbacks
- **Password-reset/recovery redirects:** must use https://asrf.me

Status: repository preparation on 2026-12-22. This preparation did **not** commit, push, deploy, run migrations, modify Production data, or change any remote Cloudflare setting.

## 1. Confirmed completed by the project owner

Do not redo or re-apply these items:

- Production Supabase project exists:
  - Name: `ashraful-vault-prod`
  - Project ref: `zbqqrgfnerqrwesfxnnl`
  - Public project origin: `https://zbqqrgfnerqrwesfxnnl.supabase.co`
  - Public sign-up is disabled.
  - The single owner user exists.
  - Both cloud migrations (`20261221221300_cloud_mvp.sql` and `20261222000000_cloud_delete_safety.sql`) have been applied.
- Migration 4 (`20261223000000_cloud_rename_move_favorites_trash.sql`) is **NOT VERIFIED** in Production. It is required by the current code (trash/restore/favorites/rename/move). Its Production status must be confirmed via read-only SQL inspection before deployment.
  - Production tables and RLS have been verified.
- Production R2 bucket exists:
  - Bucket name: `ashraful-vault-prod`
  - Access: private.
- Development Supabase project exists; the existing Development origin is `https://yiwamyomwnejkwhpugcq.supabase.co`.
- Development R2 bucket `ashraful-vault-dev` exists and is used for local/top-level and Preview.

The Cloudflare Pages Production `VAULT_BUCKET` binding still points to `ashraful-vault-dev` and must be corrected manually in the Cloudflare Dashboard. Repository changes do not modify remote settings.

## 2. Local repository changes prepared (uncommitted)

- Cloudflare Pages build routing is branch-aware:
  - `main` builds target `production`.
  - Non-`main` branches build target `preview`.
  - Missing `CF_PAGES_BRANCH` or an explicit target mismatch fails closed.
  - Cloudflare builds read only process/dashboard environment variables and never read ignored `.env*` files; Vite runs with `envDir: false`.
- Production and Preview environment isolation guards now reject the known opposite Supabase project:
  - Production rejects the Development origin `https://yiwamyomwnejkwhpugcq.supabase.co`.
  - Preview rejects the Production origin `https://zbqqrgfnerqrwesfxnnl.supabase.co`.
- Security headers are generated into `dist/_headers` for each build from the validated `VITE_SUPABASE_URL` origin:
  - The old `public/_headers` file with `connect-src 'self' https://*.supabase.co` was removed.
  - Production receives only `connect-src 'self' https://zbqqrgfnerqrwesfxnnl.supabase.co`.
  - Preview receives only `connect-src 'self' https://yiwamyomwnejkwhpugcq.supabase.co`.
  - All other headers and directives are preserved, including `default-src 'none'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'`, HSTS, and `frame-ancestors`/clickjacking protections.
  - No wildcard Supabase origin is emitted, and wildcard URLs are rejected by the URL validator.
- `wrangler.toml` repository configuration:
  - Top-level/local and `env.preview`: `VAULT_BUCKET` -> `ashraful-vault-dev`.
  - `env.production`: `VAULT_BUCKET` -> `ashraful-vault-prod`.
  - Guards reject missing, wrong, shared, or top-level-fallback bindings.
- Application-level Worker tests were expanded for nested folder creation, parent validation, backfill listing, safe deletion, owner-ID spoofing resistance, and non-owner rejection.
- Documentation was updated; no encryption, authentication, RLS policy, key-management, or storage logic was changed.

## 3. Manual Cloudflare Dashboard actions required

Do not put secret values in the repository, build logs, or chat. Values marked "owner supplies" must come from the existing Supabase projects and must not be invented.

### 3.1 Project build settings

In Cloudflare Dashboard -> Workers & Pages -> `vault` -> Settings / Build settings:

- Production branch: `main`
- Build command: `npm run build`
- Build output directory: `dist`
- Root directory: repository root (where `package.json` and `wrangler.toml` live)
- Node.js: 22.6 or newer, matching the repository requirement

Cloudflare supplies `CF_PAGES=1` and `CF_PAGES_BRANCH` automatically. Do not set them manually.

### 3.2 Production build variables

Configure these in the **Production** environment build variables. They are plaintext public browser/build settings; none may contain a service-role key or R2 credential.

| Variable | Value/source | Notes |
|---|---|---|
| `VITE_SUPABASE_URL` | `https://zbqqrgfnerqrwesfxnnl.supabase.co` | Production project public URL |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Production publishable key from Supabase project `ashraful-vault-prod` (owner supplies) | Public browser key; never the `service_role`/secret key |
| `VITE_DEVELOPMENT_SUPABASE_URL` | `https://yiwamyomwnejkwhpugcq.supabase.co` | Development public URL used only for mismatch rejection |
| `VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY` | Development publishable key from the existing Development project (owner supplies) | Public reference only for mismatch rejection; not a Production credential |
| `VITE_VAULT_ENV` | `production` | Required literal |
| `VAULT_PRODUCTION_READY` | `true` | Required explicit release flag |

If any value is missing, the Production build fails closed. Do not substitute Development credentials for the Production URL or Production publishable key.

### 3.3 Production runtime Secrets

Configure these as encrypted runtime Secrets for the **Production** Pages Function environment, not as `VITE_*` variables and not as plaintext build output:

| Secret | Value/source | Notes |
|---|---|---|
| `SUPABASE_URL` | `https://zbqqrgfnerqrwesfxnnl.supabase.co` | Must match the Production project and the compiled frontend URL origin |
| `SUPABASE_PUBLISHABLE_KEY` | Production publishable key from project `ashraful-vault-prod` (owner supplies) | Must be the publishable key; never a service-role key |
| `VAULT_OWNER_ID` | Production owner user UUID from the existing Production Supabase Auth user (owner supplies) | Single-owner allowlist check; never expose through `VITE_*` or logs |

A prior read-only Wrangler secret-name check reported no Production runtime Secrets. After entering the values, verify the three secret **names** are present using a read-only check; never print secret values.

### 3.4 Preview build variables and runtime Secrets

Configure these in the **Preview** environment and keep them on the Development project. Do not copy Production values into Preview.

Preview build variables:

| Variable | Value/source |
|---|---|
| `VITE_SUPABASE_URL` | `https://yiwamyomwnejkwhpugcq.supabase.co` |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Development publishable key (owner supplies) |
| `VITE_DEVELOPMENT_SUPABASE_URL` | `https://yiwamyomwnejkwhpugcq.supabase.co` |
| `VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY` | Development publishable key (same Development key) |
| `VITE_VAULT_ENV` | `preview` |

Preview runtime Secrets (Development values):

- `SUPABASE_URL` = `https://yiwamyomwnejkwhpugcq.supabase.co`
- `SUPABASE_PUBLISHABLE_KEY` = Development publishable key
- `VAULT_OWNER_ID` = Development owner user UUID

Preview builds fail closed when these are missing, mismatched, or when the frontend URL targets the known Production Supabase origin. Preview R2 must remain bound to the Development bucket.

### 3.5 Correct the Production R2 binding

The remote Cloudflare Pages Production binding is currently wrong (`ashraful-vault-dev`). Do not deploy until it is corrected.

1. Open Cloudflare Dashboard -> Workers & Pages -> `vault` -> Settings -> Bindings (or Functions -> Settings -> Bindings, depending on the current dashboard layout).
2. Select the **Production** environment.
3. Find the R2 bucket binding with variable name `VAULT_BUCKET`.
4. Change its bucket from `ashraful-vault-dev` to `ashraful-vault-prod`. Do not rename the binding.
5. Save the Production binding.
6. Select the **Preview** environment and confirm its `VAULT_BUCKET` binding is `ashraful-vault-dev` (do not set Preview to `ashraful-vault-prod`).
7. Verify the remote configuration without deploying:
   - In the dashboard, confirm Production shows `VAULT_BUCKET` -> `ashraful-vault-prod`.
   - Or run `wrangler pages download config vault` only in a temporary directory outside the repository and inspect the Production binding, then remove the temporary files.
   - Optionally confirm the bucket exists with `wrangler r2 bucket list`; this does not prove the Pages binding is correct.
8. Keep repository `wrangler.toml` consistent:

   ```toml
   [[env.preview.r2_buckets]]
   binding = "VAULT_BUCKET"
   bucket_name = "ashraful-vault-dev"

   [[env.production.r2_buckets]]
   binding = "VAULT_BUCKET"
   bucket_name = "ashraful-vault-prod"
   ```

Do not modify remote settings from automation as part of this preparation. Only the project owner should perform the Dashboard correction.

## 4. Additional manual release checks

Before an authorized Production deployment:

- Confirm Production build variables and Production runtime Secret names are configured and match project `ashraful-vault-prod`.
- Confirm Preview build variables/runtime Secrets use the Development project and the Preview R2 binding is `ashraful-vault-dev`.
- Confirm the corrected remote Production R2 binding is `ashraful-vault-prod`.
- Verify Production auth settings in Supabase: sign-up disabled, owner user present, email/password provider configured, exact Production password-reset redirect URL configured, HTTPS/custom domain enabled.
- Keep recovery credentials and any Supabase keys out of the repository and logs.
- Review the uncommitted local diff, then commit/push only through the owner's approved workflow.
- After an approved Production deployment, verify `https://<production-domain>/` responses include the exact Production CSP origin and no wildcard, then run live smoke checks (upload/download, metadata encryption, backup/recovery if desired, nested folder safeguards, and unauthorized rejection). Do not run live Production database mutations outside an approved test plan.

## 5. Database and verification status

### Confirmed by owner

- Production Supabase project exists; public sign-up disabled; owner exists.
- Both cloud migrations applied in Production; tables and RLS verified in Production.
- Production private R2 bucket `ashraful-vault-prod` exists.
- Do not re-run either migration; `cloud_delete_safety.sql` is non-idempotent.
- Migration 4 (`20261223000000_cloud_rename_move_favorites_trash.sql`) status: **NOT VERIFIED**. Required by current code (trash/restore/favorites/rename/move). Confirm via read-only SQL inspection before deployment.

### Recorded Development verification

- The Development migration was reported applied.
- PostgREST probes resolve `parent_id` and `parent_indexed` (returning `42501 permission denied`) rather than `42703 does not exist`, consistent with the migration columns being present.
- No new SQL/migration command was run during this preparation. Production database data was not accessed or modified.

### Automated application-level tests run locally

The Worker tests use an in-process HTTP harness with mocked Supabase Auth/REST and R2. They are not live Production tests:

- Nested folder creation: three-level folder chain created with encrypted metadata.
- Parent-child validation: self-parent rejected (`400`), missing parent rejected (`404`), file used as parent rejected (`409`), indexed parent re-parenting rejected (`409`).
- Owner isolation: client-supplied `owner_id` is ignored; non-owner requests rejected (`403`) before database/storage access; rows retain the authenticated owner ID.
- Backfill: `/items/unindexed` lists legacy unindexed item; folder deletion is blocked while unindexed; indexing parent clears the list; deletion succeeds afterward.
- Safe folder deletion: non-empty folder deletion rejected (`409`); files/folders must be removed bottom-up; failed file deletion remains retryable after R2 object removal.
- Environment isolation: `main` -> `production`; non-`main` -> `preview`; missing variables/target mismatches fail closed; Preview rejects Production Supabase origin; Production rejects known Development origin; CSP emits only the exact configured origin and rejects wildcards.

## 6. Release gate

Repository lint, tests, and local builds must pass before handoff. The Production release remains **blocked on the manual Cloudflare Dashboard actions and remote binding correction above**; no deployment, commit, push, migration, or remote change is authorized by this checklist.
