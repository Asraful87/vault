# Ashraful Vault pre-production security review

## Scope and status

This document records the pre-production security review of the cloud Pages Function API, deployment/build configuration, security headers, and cloud-vault deletion paths. It has been reconciled on 2026-12-22 with the project owner's confirmed Production setup. Repository preparation did not commit, push, deploy, run migrations, modify Production data, or change remote Cloudflare settings.

### Confirmed by the project owner (do not redo)

- Production Supabase project `ashraful-vault-prod` exists with project ref `zbqqrgfnerqrwesfxnnl` and public origin `https://zbqqrgfnerqrwesfxnnl.supabase.co`.
- Public sign-up is disabled and the single owner user exists.
- Both cloud migrations (`20261221221300_cloud_mvp.sql` and `20261222000000_cloud_delete_safety.sql`) have been applied, and Production tables and RLS have been verified. Do not re-run `20261222000000_cloud_delete_safety.sql`; it is non-idempotent.
- Migration 4 (`20261223000000_cloud_rename_move_favorites_trash.sql`) is **NOT VERIFIED** in Production. It is required by the current code (trash/restore/favorites/rename/move). Its Production status must be confirmed via read-only SQL inspection before deployment. Do not re-run it if already applied; it is non-idempotent.
- Private Production R2 bucket `ashraful-vault-prod` exists.
- Development Supabase project uses origin `https://yiwamyomwnejkwhpugcq.supabase.co`; Development R2 bucket `ashraful-vault-dev` exists.
- The remote Cloudflare Pages Production `VAULT_BUCKET` binding still points to `ashraful-vault-dev` and must be corrected manually in the Cloudflare Dashboard to `ashraful-vault-prod`. Repository configuration does not modify remote settings.

## Findings and disposition

| # | Severity | Area | Finding | Current disposition |
|---|----------|------|---------|---------------------|
| 1 | 🟡 MEDIUM | `functions/api/cloud/[[path]].ts` | Folder deletion did not originally verify server-side that the folder was empty. | **Mitigated in code and covered by tests.** Deletion is rejected with `409` while indexed children exist, while any item remains unindexed, or while legacy rows need parent backfill. Indexed parents are immutable and cycles are rejected in the migration/API. |
| 2 | 🟡 MEDIUM | `functions/api/cloud/[[path]].ts` | File deletion removed R2 chunks before deleting the database row, so a later database failure could strand a `deleting` row. | **Mitigated in code and covered by tests.** R2 object deletion is idempotent/retryable; failed database deletion keeps the row retryable and returns generic errors. |
| 3 | 🟡 MEDIUM | `scripts/build-target.mjs`, Cloudflare configuration | Wrangler exposes configured Secret names, not values, so a build cannot inspect masked dashboard values. | **Partially mitigated; manual verification remains.** Runtime compares `SUPABASE_URL` origin with the frontend-compiled public URL and fails closed on mismatch. Build guards reject the known opposite Supabase project origin, mismatched/missing variables, and wrong R2 bindings. The owner must still verify Cloudflare Production/Preview build variables, runtime Secret names, and the corrected Production R2 binding in the dashboard. |
| 4 | ⚪ LOW | `vite.config.ts`, build scripts | The former generic local build did not activate Production guards. | **Mitigated.** Cloudflare builds are branch-aware (`main` → `production`, other branches → `preview`); missing `CF_PAGES_BRANCH` or target mismatches fail closed, `VITE_VAULT_ENV` is no longer overwritten, and Cloudflare builds use process/dashboard environment variables with `envDir: false`. Generic non-Cloudflare `npm run build` remains `local`. |
| 5 | ⚪ LOW | `wrangler.toml` | Local development and Preview share the Development R2 bucket. | **Accepted residual risk.** Local/top-level and `env.preview` bind `VAULT_BUCKET` to `ashraful-vault-dev`; `env.production` binds `VAULT_BUCKET` to `ashraful-vault-prod`. Guards reject missing, wrong, shared, placeholder, or top-level-fallback Production bindings. Remote Production binding correction remains manual. |
| 6 | ⚪ LOW (resolved) | CSP | `public/_headers` allowed `connect-src 'self' https://*.supabase.co`. | **Resolved in repository.** `public/_headers` was removed and `dist/_headers` is generated per build from the validated `VITE_SUPABASE_URL` origin. Production allows only `https://zbqqrgfnerqrwesfxnnl.supabase.co`; Preview allows only `https://yiwamyomwnejkwhpugcq.supabase.co`. Wildcard, non-HTTPS, path/query-bearing, or missing origins fail the build. Other CSP and security headers are preserved. |

## Server-side authorization and data safety

- Every `/api/cloud` request passes through `authenticate()` before routing. It requires `Authorization: Bearer <token>`, validates the token with Supabase `/auth/v1/user` using the publishable key, and rejects the request unless the authenticated user ID exactly equals `env.VAULT_OWNER_ID`. `VAULT_OWNER_ID` is an allowlist check, never an authenticator by itself.
- Requests fail with `503` before contacting Supabase when the runtime `SUPABASE_URL` origin differs from the frontend build's public Supabase URL origin.
- Database reads and writes use the user's JWT with `owner_id=eq.<authenticated user id>` filters or set `owner_id` to the authenticated user ID. Client-supplied `owner_id` values are ignored for authorization; non-owner requests are rejected (`403`) before database or R2 access.
- RLS is enabled and forced on the three `cloud_vault_*` tables with owner-scoped policies and authenticated-only grants. Deletion-safety migration adds parent indexing, cycle prevention, immutable indexed parents, unindexed-item listing, and safe delete policies.
- R2 stores only encrypted AES-GCM chunks; object keys, folder names, and parent relationships remain in encrypted metadata. No service-role key or R2 credential is used by the Pages Function.

## Verification performed in this preparation

- `npm run lint`: passed.
- `npm test`: passed, 29/29 tests.
  - Added integration coverage for nested folder creation, parent-child validation (self-parent, missing parent, file parent, immutable indexed parent), safe folder deletion blocking non-empty/unindexed folders, deletion retry after R2 removal, backfill listing and clearing, and rejection of client-supplied owner IDs.
  - Added environment-isolation coverage for `main` → `production`, non-`main` → `preview`, missing/mismatched targets, missing/invalid Preview and Production variables, rejection of Production Supabase origin in Preview and Development Supabase origin in Production, R2 bucket guards, and exact CSP origin generation.
- `npm run build:preview`: passed locally (marker `preview`); bundle verification passed.
- `npm run build`: passed locally (marker restored to `local`); only the existing Vite large-chunk warning.
- Synthetic Cloudflare `main` and non-`main` builds passed with process-only synthetic values; generated bundles contained no ignored local `.env*` values and no runtime Secret marker values. `dist/_headers` matched only the configured exact Supabase origin.
- Fail-closed simulations passed for missing Production/Preview variables, missing `VITE_VAULT_ENV`, and mismatched explicit targets.
- No Production deployment, migration, commit, push, or remote Cloudflare/Database change was performed.

## Environment and secret handling

- `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `VAULT_OWNER_ID` are consumed only by the Pages Function runtime (plus local CLI account/resource checks and non-secret production consistency guards). They are not embedded in Vite client variables or bundles, and errors/logs return generic messages.
- Cloudflare builds read only process/dashboard environment variables and never read `.env.local`, `.env.preview.local`, `.env.production.local`, or `.dev.vars` (`envDir: false`).
- No environment files or secrets are tracked by git. Production values must be supplied by the project owner from the existing Production Supabase project; Development credentials must never be substituted.

## Remaining manual actions before Production release

1. Configure and verify Cloudflare Pages **Production** build variables (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_DEVELOPMENT_SUPABASE_URL`, `VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY`, `VITE_VAULT_ENV=production`, `VAULT_PRODUCTION_READY=true`) and **Production** runtime Secrets (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `VAULT_OWNER_ID`). Use `https://zbqqrgfnerqrwesfxnnl.supabase.co`, the Production publishable key, and the Production owner UUID; never a service-role key.
2. Configure and verify Cloudflare Pages **Preview** build variables and runtime Secrets use the Development project (`https://yiwamyomwnejkwhpugcq.supabase.co` and Development publishable key/owner UUID), with `VITE_VAULT_ENV=preview`.
3. Correct the remote Cloudflare Pages Production `VAULT_BUCKET` binding from `ashraful-vault-dev` to `ashraful-vault-prod` in the Dashboard and confirm Preview remains `ashraful-vault-dev`. See `docs/production-release-checklist.md` for exact steps.
4. Confirm Production Supabase Auth settings (public sign-up disabled, owner exists, email/password enabled, exact password-reset redirect URL, HTTPS/custom domain) and deployment/domain CSP behavior after an authorized release.
5. Review and commit the uncommitted repository changes through the owner's approved workflow, then deploy only after explicit approval. Re-verify deployed response headers show only the exact Production Supabase origin.

## Development vs Production verification distinction

- Development migration and column-presence evidence was reported by the owner from Development PostgREST/SQL verification. No migration was re-applied during this preparation.
- Production migrations, tables, and RLS were confirmed applied/verified by the owner. This repository review did not directly query Production data and did not modify Production database data.
- Automated tests exercise the Worker API and configuration logic with mocks; they are not live Production tests. Post-deployment live smoke checks require separate approval.
