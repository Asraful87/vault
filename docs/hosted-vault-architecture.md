# Ashraful Vault Hosted Architecture

**Status:** Phase 1 architecture proposal; no hosted authentication, API, database access, R2 access, or synchronization is implemented. This document is a design gate, not a production-readiness claim.

## Goals and non-goals

- Preserve the existing browser-local vault and its IndexedDB data.
- Add an explicitly selected hosted vault mode; never make local storage appear to be remote storage.
- Make the browser the only place where document plaintext and usable encryption keys exist.
- Support one provisioned owner, multiple authenticated devices, encrypted metadata, and explicit conflict handling.
- Keep cloud APIs, metadata, and object storage private by default.
- Do not add public registration, sharing, or multi-owner collaboration in this design.

## Existing implementation audit

The current app is a client-only React/TypeScript/Vite application:

- [App.tsx](../src/App.tsx) calls local IndexedDB operations directly. Unlocking loads records and decrypts metadata into React state; uploads encrypt `Blob` slices, while favorite, trash, restore, and folder actions update local encrypted metadata.
- [localVault.ts](../src/lib/localVault.ts) owns the `ashraful-vault-local` IndexedDB schema, config, records, chunks, IV reservations, local revision checks, and encryption/decryption orchestration. Its exported `EncryptedRecord`, `PlainVaultRecord`, `getEncryptedVaultSnapshot`, and chunk iterator are useful migration boundaries, but they are not yet a storage interface.
- [crypto.ts](../src/lib/crypto.ts) derives a non-extractable AES-256-GCM key using PBKDF2-SHA-256 (600,000 iterations by default) and uses 12-byte CSPRNG IVs. Local writes reserve IVs in the same IndexedDB vault. This single-browser reservation mechanism is not a cross-device nonce coordinator.
- [chunkCrypto.ts](../src/lib/chunkCrypto.ts) defines 4 MiB authenticated chunks and binds file ID, chunk position, count, size, and chunk size in AES-GCM additional data. [backup.ts](../src/lib/backup.ts) exports/imports an encrypted full-vault backup, but materializes full file contents for that workflow.
- Folder names, file names, favorites, trash state, and folder relationships are encrypted in record metadata. Record IDs, kinds, encryption formats, chunk descriptors, ciphertext sizes, and the existence/timing of writes are visible in local storage.
- The UI includes a “Shared” navigation label, but the inspected code does not implement sharing. The hosted design does not treat it as a feature.
- [wrangler.toml](../wrangler.toml) currently configures a Pages build only. There is no Worker API, R2 binding, Supabase client/server integration, session implementation, cloud adapter, or cloud test suite.

### Current Supabase migration risks

[The initial migration](../supabase/migrations/20261221173500_initial_vault_schema.sql) is a scaffold, not a deployable security boundary:

1. RLS is enabled, but several policies have no explicit role or operation scope; RLS is not forced and table grants are not defined. There are no policies for `vault_sessions` or `login_attempts`, which denies ordinary RLS users access, but does not implement the Worker’s required session or rate-limit logic.
2. A Worker using Supabase `service_role` bypasses RLS. If that is the data path, every query must be authorized in the Worker and the migration's policies are not a defense against Worker mistakes. Prefer a narrowly scoped, Worker-minted database JWT and explicit `authenticated`-role RLS policies; validate that configuration before implementation.
3. There are no explicit revision/CAS, tombstone, upload-staging, ciphertext-digest, or synchronization-cursor fields or transactional APIs. The schema alone cannot prevent silent overwrites or make R2 and PostgreSQL updates atomic.
4. `file_encryption.wrapped_file_key`, `vault_keys.wrapped_vault_key`, and `kdf_parameters` have no defined cryptographic contract. They must never contain a plaintext/decryptable-by-server key. `vault_shares` is outside the single-owner scope and should not be exposed or implemented.
5. `object_key` being unique does not make an R2 object private or authorize access to it. Server-generated opaque keys and a Worker check for every read/write/delete are required.
6. The migration does not establish a single owner, a private account-provisioning process, or a master-password authentication flow. Client-supplied `owner_id` must never be trusted.

If this migration has not been applied anywhere, revise the initial schema before first deployment. If it has been applied, preserve history and add a forward-only corrective migration; do not edit an already-applied migration.

## Proposed architecture and trust boundaries

```text
Browser (React app)
  ├─ OPAQUE password-authentication client
  ├─ client-only vault key handling and Web Crypto encryption
  ├─ encrypted local cache (optional; IndexedDB)
  └─ same-origin /api/v1 requests + HttpOnly session cookie
        │
        ▼
Cloudflare Worker (authentication, authorization, rate limits, API)
  ├─ validates session, Origin/CSRF, request size, item ownership
  ├─ streams ciphertext only to/from private R2
  └─ calls Supabase PostgreSQL with a least-privilege, owner-scoped identity
        ├─ encrypted metadata, opaque object pointers, revisions, sync cursors
        └─ RLS as defense in depth

Cloudflare R2: private bucket; ciphertext objects only
Supabase PostgreSQL: private project; no browser connection
```

Host Pages and `/api/*` on the same origin where practical. Same-origin routing avoids broad CORS and allows `connect-src 'self'`. If a separate API origin is unavoidable, allow exactly that origin and use credentialed CORS only for the app origin. Do not expose a Supabase service-role key, R2 credentials, database signing key, or session secret in Vite environment variables or browser bundles.

Keep the local backend intact. Introduce a `VaultStorage`/repository boundary for encrypted records, chunk streams, and conditional metadata updates. Wrap the current IndexedDB functions as `LocalVaultStorage`; add `CloudVaultStorage` that calls the Worker. Keep key derivation and encryption in a separate client-side crypto service. The UI should select an explicit local or hosted repository, not silently switch backing stores. Preserve existing local API behavior while incrementally moving app call sites behind the boundary.

## Authentication, encryption, and session design

### One password input, separate purposes

Use an audited OPAQUE (or comparably reviewed augmented PAKE) implementation for the master-password login. The Worker validates the PAKE exchange and stores only the PAKE registration record; do not build a custom challenge-response protocol. The password must not be sent as an ordinary login field, logged, or persisted. An OPAQUE-capable library and its Cloudflare Workers CPU/memory budget are a Phase 2 dependency gate; if a suitable maintained implementation is unavailable, stop and revisit the authentication requirement rather than implement cryptography in-house.

Derive encryption credentials independently on the client from the same user-entered passphrase using a distinct random salt, purpose label/version, and a vetted password KDF. Never use an authentication proof, PAKE session key, session cookie, or server password verifier as a content-encryption key. Current local PBKDF2 parameters remain supported for existing local vaults; do not silently change their derivation.

For the hosted vault, prefer a random vault master key (VMK) generated in the browser. Wrap it client-side under the password-derived key using a versioned authenticated key-wrapping format. Import the usable VMK as non-extractable for normal operations. Persist only the wrapped VMK and public KDF parameters/salt. This envelope-key design lets a password change rewrap the VMK without re-encrypting every remote file. The server sees a wrapped key and authentication records, never the usable VMK or file keys.

Treat use of one passphrase for login and encryption as a remaining risk: password reuse means a weak or reused passphrase weakens both purposes. A server-side Argon2id hash of the same password requires sending that password to the Worker over TLS and gives an attacker with the verifier an offline guessing target. The preferred PAKE avoids sending it in the clear to the Worker; it must still be a reviewed protocol and does not make weak passwords safe.

### Cookies, CSRF, rate limits, and revocation

- Use a cryptographically random opaque session token in a `__Host-` cookie with `Secure; HttpOnly; SameSite=Strict; Path=/`; store only a keyed hash of the token server-side.
- Validate the session on every protected API request. Use short idle and absolute expirations, rotate the token at login/privilege change, support per-session and all-session revocation, and revoke other sessions after password reset/change.
- Reject unsafe requests with a wrong/missing `Origin`; validate Fetch Metadata where available and use a per-session CSRF token for state-changing requests as defense in depth. SameSite alone is not the CSRF policy.
- Do not enable wildcard or unnecessary CORS. Return `Cache-Control: no-store` for auth/API responses and do not cache authenticated data at Pages, Worker, or CDN layers.
- Rate limit login and recovery by account plus network signals at the edge; apply separate limits to session creation, multipart upload, and expensive operations. Avoid logging passwords, PAKE messages, cookies, recovery keys, or document names. Keep IP-derived telemetry minimal and time-limited.
- Disable public registration. Provision the one owner through a one-time, operator-controlled setup path that is disabled after use. Never let a client choose the authoritative owner ID.

### Recovery and password changes

Generate a high-entropy recovery key in the browser and use it to wrap a recovery copy of the VMK. Show it once and require the owner to store it separately from the account. Recovery can rewrap the VMK under a new password only when that key is available. Authentication/account recovery without the recovery key can restore account access but cannot decrypt the vault; losing both password and recovery key means the data is unrecoverable. Do not offer a server-side plaintext reset or claim that support can recover ciphertext.

Password change requires fresh authentication, client-side unwrap of the VMK, client-side rewrap under new independent KDF parameters, and a conditional database update of the PAKE record and wrapped VMK. Use a single database transaction/RPC with an expected key-version to reject stale devices. Preserve the independent recovery wrapper. Test recovery independently of login and password change.

## Encrypted object and metadata model

- Encrypt file bytes in the browser before upload. Use a fresh random data-encryption key (DEK) for every immutable file revision and wrap that DEK under the VMK. Never reuse a file-revision DEK for a later edit or on another device.
- Encrypt sensitive metadata (name, MIME type, favorite/trash state, parent-folder ID, and user-visible timestamps) client-side. Use a fresh metadata key/revision envelope for updates. Bind ciphertext with versioned AAD containing vault ID, item ID, immutable revision, purpose, and, for chunks, index/count/length/format.
- Keep chunk IVs unique for the key used by that revision. The local IV registry is not shared across browsers; cloud correctness must come from fresh per-revision keys and cryptographically random IVs, not from assuming local IV reservations are globally unique.
- Preserve ordered authenticated chunks and stream through the Worker/R2 path. The Worker handles ciphertext only. Account for R2 multipart minimum part sizing by batching encrypted chunks into compliant multipart parts or selecting a separately tested object-per-chunk layout.
- Use server-generated opaque R2 object keys. Never derive keys from filenames, email, user IDs, or folder names. Store a ciphertext SHA-256 digest (not a plaintext hash) for transfer/integrity verification. AES-GCM authentication remains the content-integrity check.
- Explicitly document unavoidable metadata leakage: the service can observe that an owner has a vault, opaque item identifiers, object and ciphertext sizes, revision numbers, access timing, and upload/delete activity. If the service stores parent relationships or names in clear for queries, that is a privacy regression and is out of scope.

## Worker API and storage consistency

Suggested same-origin endpoints (all protected routes derive owner identity from the validated session):

- `POST /api/v1/auth/*`: PAKE registration/login/continuation, logout, session listing/revocation, password change, and recovery flows.
- `GET /api/v1/vault`: encrypted vault header, wrapped VMK, KDF/version parameters, and sync cursor.
- `GET /api/v1/items?cursor=...`: ciphertext metadata envelopes and opaque revision/object descriptors, never plaintext names.
- `POST /api/v1/uploads`: create an authorized, expiring staging upload; return an opaque upload ID.
- `PUT /api/v1/uploads/{uploadId}/parts/{part}` and `POST .../complete`: stream encrypted bytes, make identical part retries idempotent, reject a different retry, verify expected part list/size/digest, and publish only after validation.
- `GET /api/v1/objects/{itemId}/{revision}`: authorize from the session and database pointer before streaming the exact private R2 object. Never accept arbitrary R2 object keys from the browser.
- `PATCH /api/v1/items/{itemId}`: compare-and-swap encrypted metadata using an expected revision/ETag. Return `409 Conflict` with the latest encrypted revision reference instead of overwriting.
- `DELETE /api/v1/items/{itemId}`: conditional encrypted tombstone; physical object deletion occurs only after commit and retention/backup policy.

Use PostgreSQL transactions/RPC for metadata revision compare-and-swap, upload publication, and sync sequence allocation. R2 and PostgreSQL do not share a transaction: upload to a staging object first, validate it, atomically publish the database pointer, then garbage-collect abandoned staging objects and unreferenced old revisions. Failed or interrupted uploads must never appear as complete files. Set strict per-owner size, quota, part-count, and request-rate bounds.

Use a schema with explicit owner-scoped rows, monotonically increasing item revisions, immutable object generations, encrypted metadata, ciphertext digest/length, upload state/expiry, tombstones, and a durable change sequence. Add explicit RLS policies for the intended database role and operations, force RLS where supported, and grant only required SQL privileges. A Worker-minted short-lived JWT may carry only the provisioned owner subject and a restricted database role; browser claims are never forwarded as authorization. Do not use a Supabase `service_role` key on normal request paths. Verify RLS under the actual Worker identity in integration tests.

## Multi-device sync and conflicts

The database revision is authoritative. Every update includes the revision it read; a compare-and-swap succeeds once or returns a conflict. The client must show the current server version and offer reload, save-as-copy, or an explicit user-selected resolution. It must not silently merge or overwrite encrypted metadata. File revisions are immutable; the metadata pointer changes only after the new encrypted object is complete.

Use a monotonic change cursor and poll on reconnect/visibility or a bounded interval initially. Realtime notifications may later reduce latency but are hints only; cursor-based reconciliation remains authoritative. Queue offline changes as encrypted operations with their base revision. On reconnect, replay only operations whose base revision still matches; otherwise surface conflicts. Store a local encrypted cache only as a cache, label it as such, and keep it distinct from the existing local-only vault.

## Local-to-cloud migration

1. User explicitly chooses “Migrate local vault”; authenticate the destination account and separately unlock the existing local vault. Never delete or replace local IndexedDB as a side effect.
2. Freeze local mutations/uploads during snapshot and wait for active operations to finish. Capture local vault fingerprint/revision, records, and their encrypted chunk data. The current snapshot API returns config and record roots but not a transactionally consistent chunk snapshot, so migration needs a dedicated snapshot/export API or a quiesced read plus start/end fingerprint and revision checks.
3. Decrypt and re-encrypt in the browser under the hosted VMK/key hierarchy. Stream chunked records; legacy local files may currently require full-file memory and must show that limitation/progress. Do not send plaintext names, content, or keys to the Worker.
4. Upload to a new/empty destination using idempotent staged uploads; never overwrite existing remote item IDs. Store migration progress without secrets and allow safe resume. Preserve item IDs only after collision checks, and verify decrypted folder references/cycles before publication.
5. Read back the published encrypted objects/metadata, verify ciphertext digests and AES-GCM authentication in the browser, and verify folder relationships. Do not upload plaintext hashes.
6. Mark migration complete only after every item verifies. Keep the local vault unchanged; local deletion is a separate, explicit owner action, if ever implemented.

## Deployment and operations prerequisites

- **Cloudflare:** Pages project/domain; same-origin Worker route or Pages Functions; Worker environment bindings; private R2 bucket binding; edge rate-limit configuration; limits/observability; lifecycle cleanup for abandoned multipart uploads and staging objects. R2 must have no public/custom-domain read access.
- **Supabase:** private project/region; reviewed forward-only SQL migration; RLS, roles/grants, indexes, transaction RPCs, backup/PITR policy, retention, and tested Worker identity. No frontend Supabase credentials or direct browser database access.
- **Secrets:** store owner provisioning material, PAKE server configuration, session-HMAC secret, and any restricted database JWT signing material as Cloudflare Worker secrets. Use separate staging/production values, rotation and rollback procedures, and never commit real values or ask users to paste them into chat. R2 should use a Worker binding rather than long-lived public credentials.
- **Pages headers:** existing `public/_headers` is a useful static baseline, but it does not automatically govern Worker API responses. Confirm deployed CSP, HSTS, cache, cookie, CORS, and error headers separately. `connect-src 'self'` is compatible with a same-origin API; update it only for a documented exact API origin.
- **Release/rollback:** keep schema and API versions additive; deploy and test staging first; retain old local behavior and database backups; use feature flags for hosted access; have a tested Worker rollback and migration recovery plan. Do not enable production accounts until auth, RLS, R2 privacy, upload recovery, and conflict tests pass.

## Phase gates and validation

1. **Phase 1 (this document):** audit and architecture only. No backend implementation.
2. **Phase 2:** select and threat-review the PAKE/KDF libraries and Worker resource budget; design provisioning, cookies, CSRF, rate limits, revocation, change, and recovery. Implement auth with tests before storage APIs.
3. **Phase 3:** add least-privilege schema/RLS, Worker API, private R2 staging, encrypted upload/download, metadata operations, and interrupted-upload cleanup. Verify the Worker cannot read plaintext/keys.
4. **Phase 4:** add revisions, CAS conflicts, sync cursors, reconnect/offline queue, and explicit status UI.
5. **Phase 5:** build resumable, non-destructive local migration and verify source remains intact.
6. **Phase 6:** configure dashboards/secrets, staging deployment, backups, rollback, and independent security review.

Required automated coverage includes PAKE/session/replay/rate-limit/CSRF cases; all API endpoints with absent, expired, revoked, and cross-owner sessions; RLS tests using the real Worker role; ciphertext-only R2 upload/download; tampered/missing/reordered chunks; interrupted and duplicate multipart requests; quota/size boundaries; revision conflicts and offline replay; recovery/password change; and migration interruption/resume with unchanged local source. Build/lint/test success alone is not evidence that the hosted system is secure or production-ready.
