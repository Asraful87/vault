# Ashraful Vault pre-production security review

## Scope and status

This review covers the Pages Function API, deployment configuration, and the cloud-vault deletion paths. Production resources and settings were not changed, and no deployment was triggered. Findings are based on code inspection; no Production live tests were performed.

The Production Supabase runtime isolation finding received a code-level mitigation: the browser sends its public, build-time Supabase URL with each cloud API request, and the Worker rejects the request with `503` if that URL's origin does not match the runtime `SUPABASE_URL` origin. The check runs before the Worker contacts Supabase. This is a fail-closed runtime consistency check, not a way to read or verify masked Cloudflare Secret values during a build.

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | 🟡 MEDIUM | `functions/api/cloud/[[path]].ts` | 241-249 | Folder deletion checks status but does not check for children on the server. A direct API call can delete a non-empty folder row and orphan its descendants. | 10/10 |
| 2 | 🟡 MEDIUM | `functions/api/cloud/[[path]].ts` | 251-265 | File deletion removes R2 chunks before deleting the database row. A database failure after object deletion can leave a `deleting` row whose ciphertext is gone. | 9/10 |
| 3 | 🟡 MEDIUM | `scripts/build-target.mjs` | 85-91 | Wrangler exposes configured Secret names, not values, so the build cannot inspect the actual dashboard values. The Worker now rejects runtime/frontend Supabase URL-origin mismatches (`functions/api/cloud/[[path]].ts:87-101`); Production runtime values still need dashboard verification and live testing. | 9/10 |
| 4 | ⚪ LOW | `vite.config.ts` | 9-14 | A generic local `npm run build` does not activate the explicit Production guard. The dedicated Production build/deploy path remains guarded. | 10/10 |
| 5 | ⚪ LOW | `wrangler.toml` | 5-12 | Local development and Preview share the development R2 bucket, so Preview activity can affect the same development data. | 9/10 |

## Verification

- `npm test`: passed, 21/21 tests, including mismatched and missing frontend Supabase URL rejection before Supabase requests.
- `npm run lint`: passed.
- `npm run build`: passed; Vite reported the existing large-chunk warning.
- No Production deployment or dashboard/resource changes were made.
- The Production R2 binding remains intentionally empty, and Production resources/runtime settings have not been verified in a live environment.

## Remaining actions

1. Decide how to enforce empty-folder deletion server-side without exposing encrypted folder relationships, or disable folder deletion until that can be enforced.
2. Make file deletion retryable/idempotent so partial failures cannot leave misleading or inconsistent state.
3. Before Production deployment, independently verify Production-only Supabase runtime settings, owner ID, private R2 binding, RLS, and backup/recovery procedures; then run the Production end-to-end checks only after separate deployment approval.
4. Consider whether local development and Preview should continue sharing the development R2 bucket.
