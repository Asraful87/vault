# Ashraful Vault

Private document vault built with React, TypeScript, Vite, Tailwind CSS, and Web Crypto.

## Current functionality

- Create a local vault using a master password (minimum 12 characters).
- Derive a non-extractable AES-256-GCM key using PBKDF2-SHA-256, 600,000 iterations, and a random 16-byte salt.
- Encrypt file bytes and file metadata before saving them in IndexedDB.
- Register random 96-bit AES-GCM IVs before use and bind version-2 ciphertext to its record ID and purpose with additional authenticated data.
- Unlock and decrypt files locally; files can be downloaded, starred, moved to trash, restored, or permanently deleted.
- Create encrypted folder metadata and search document names while unlocked.
- Configure automatic locking after 1, 5, 10, 15, or 30 minutes of inactivity (5 minutes by default), and optionally lock when the tab becomes hidden.
- Manually lock the vault; locking clears decrypted document, folder, and record state from the app and asks other open vault tabs to lock as well.
- Change the master password after verifying the current password; files and metadata are re-encrypted with a new salt/key and swapped in one IndexedDB transaction.
- Encrypt new file uploads as ordered 4 MiB AES-GCM chunks. Each chunk has a reserved CSPRNG IV and authenticated additional data binding it to its file ID, index, total count, and file length.
- Show upload/download progress. Download uses the File System Access API to write decrypted chunks incrementally where available.
- Export a versioned encrypted backup using a separate random 256-bit recovery key.
- Validate the authenticated backup manifest, record ciphertexts, identifiers, lengths, and folder relationships before restore.
- Restore a backup under a new master password; replacement of the current browser vault is one atomic IndexedDB transaction.
- Use a responsive dark-theme interface with overview, recent, starred, folders, trash, and settings views; desktop sidebar and mobile bottom navigation adapt to screen size.
- Browse files in list or grid layouts, search and sort, select multiple files, and manage rename, move, star, trash, restore, and permanent-delete actions through labeled dialogs and action sheets.
- Configure local security and recovery from organized settings sections. Motion respects reduced-motion preferences, and the interface provides empty states, progress feedback, and undo for supported trash actions.
- Run Web Crypto, backup corruption, wrong-key, folder relationship, chunk integrity, IndexedDB, cloud key recovery/password change, Worker authorization, ciphertext upload/download, and conflict tests with `npm test`.
- Use the separate Cloud Vault mode for Supabase Auth, encrypted cloud files and folders, private R2 through a Pages Function, explicit local-backup import, and encrypted cloud backup export/restore.
- The cloud migrations use `cloud_vault_*` tables so they do not collide with the older, unapplied-or-unknown `vault_items` scaffold. The older migration is unchanged; fresh setups apply the two cloud migrations in timestamp order as described below.
- The Phase 1 hosted architecture audit and security risks remain in [docs/hosted-vault-architecture.md](./docs/hosted-vault-architecture.md); it predates this cloud MVP.

## Cloud MVP setup

The cloud mode uses Supabase Auth email/password, Supabase PostgreSQL with owner RLS, one Cloudflare Pages Function, and a private R2 bucket. Supabase Auth handles password authentication; there is no public registration form. Cloud sign-in is password-only: the build supplies the existing owner's email through `VITE_OWNER_EMAIL`, and the Worker still enforces `VAULT_OWNER_ID` on every API request. Cloud metadata is encrypted in the browser; R2 receives only AES-GCM ciphertext chunks. Cloud object names, folder names, and parent relationships are inside encrypted metadata.

### Development setup

1. Create a **development** Supabase project. In Auth settings, disable public sign-ups, create the single owner account from the dashboard, enable the email/password provider, and allow the local and Pages redirect URLs used by password reset.
2. Verify the state of the existing Supabase migrations before applying anything. The old `20261221173500_initial_vault_schema.sql` is not changed and its remote application state is unknown. On a fresh project, apply the two cloud migrations once each, in timestamp order: first `supabase/migrations/20261221221300_cloud_mvp.sql` (tables and owner-scoped RLS), then `supabase/migrations/20261222000000_cloud_delete_safety.sql` (parent indexing, parent/cycle validation, and safe folder-delete policies). The delete-safety migration is not idempotent; do not re-apply it to an existing Development or Production database.
3. Copy the owner user's UUID from Supabase Auth. Create a private R2 bucket named `ashraful-vault-dev` (do not enable public access).
4. Create an ignored `.env.local` for the Vite build:

   ```text
   VITE_SUPABASE_URL=https://<project-ref>.supabase.co
   VITE_SUPABASE_PUBLISHABLE_KEY=<Supabase publishable key>
   VITE_OWNER_EMAIL=<existing owner Supabase email>
   ```

   `VITE_OWNER_EMAIL` is the fixed single-owner identity used by password-only sign-in and password reset. It is required for Cloud sign-in; if it is missing or malformed, the login form fails closed instead of sending a null email to Supabase Auth. This file is ignored by Git via the `*.local` rule. Vite inlines `VITE_*` values into the client bundle, so the owner email is visible to anyone who receives the bundle; it is account PII, not a secret. Never put a Supabase service-role/secret key or any other secret in this file or in any frontend variable.
5. Create an ignored `.dev.vars` for the Pages Function:

   ```text
   SUPABASE_URL=https://<project-ref>.supabase.co
   SUPABASE_PUBLISHABLE_KEY=<Supabase publishable key>
   VAULT_OWNER_ID=<owner user UUID>
   ```

   These settings contain no service-role key or R2 credentials. The private development R2 binding is declared in `wrangler.toml`.
6. With Node.js 22.6 or newer, run `npm install` and `npm run dev:cloud`, then open `http://127.0.0.1:8788`. This runs Pages Functions locally; plain `npm run dev` starts Vite only and does not provide the cloud API.

The development Supabase project and R2 bucket were reported ready on 2026-12-22. The Production Supabase project `ashraful-vault-prod` (`zbqqrgfnerqrwesfxnnl`) exists with public sign-up disabled, an owner account, both cloud migrations applied, and tables/RLS verified by the project owner; the private Production bucket `ashraful-vault-prod` also exists. Live application/database/R2 operations were not re-tested by this repository change, and automated Worker tests use mocks. Do not re-apply `20261222000000_cloud_delete_safety.sql`; it is not idempotent.

See [docs/production-release-checklist.md](./docs/production-release-checklist.md) for the controlled release checklist and exact manual Cloudflare Dashboard actions. The remote Cloudflare Pages Production `VAULT_BUCKET` binding still needs to be corrected from `ashraful-vault-dev` to `ashraful-vault-prod`; repository configuration alone does not modify remote settings.

### Cloud key and backup behavior

- The signed-in account password derives a PBKDF2-SHA-256 (600,000 iteration) wrapping key. It wraps a random 256-bit Vault Master Key (VMK); a separate random 256-bit DEK encrypts each file in 4 MiB AES-256-GCM chunks. Random 96-bit IVs and authenticated chunk ordering/lengths are used. Password change rewraps the VMK; it does not re-encrypt file data.
- The initial setup shows a one-time 256-bit cloud recovery credential. Store it separately. Supabase password reset restores account access only; the recovery credential is required to rewrap the VMK. If both are unavailable, encrypted cloud content is unrecoverable unless a separate cloud backup and its backup recovery credential exist.
- Cloud backup export writes encrypted metadata plus already-encrypted file chunks to an `.avcloud` file and displays a separate random recovery credential. Restore requires the same owner account and does not overwrite differing cloud items; identical prior items are verified and skipped so an interrupted restore can be retried.
- “Import local vault” reads an existing `.avbackup` plus its local backup recovery key and re-encrypts active files into the cloud vault. It never writes to, moves, or deletes the local vault. Trashed local files are skipped. The imported backup and recovery key are required; this is an explicit copy, not automatic synchronization.

### Pages and production setup

- Local development reads the ignored `.env.local` and `.dev.vars`; `npm run dev:cloud` builds with the local Vite values and uses the top-level development R2 binding.
- Cloudflare Pages Git builds select the target from `CF_PAGES_BRANCH`: `main` selects `production`, and every other branch selects `preview`. A missing `CF_PAGES_BRANCH` or a target that does not match the branch fails closed. Outside Cloudflare Pages, `npm run build` selects `local`. Cloudflare builds read only Pages build environment variables and disable Vite `.env` file loading (`envDir: false`), so ignored local files are never required or read.
- The explicit local CLI Preview path is `npm run deploy:preview`; it runs checks, builds with the ignored `.env.preview.local` and `.dev.vars` verification, verifies that bundle output includes the configured Supabase URL and publishable key without printing them, then deploys only with `--branch=preview`.
- Create `.env.preview.local` with the Preview frontend `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, and `VITE_OWNER_EMAIL` for that local CLI path. Since Preview uses the development Supabase project, those values must match the development Function settings in `.dev.vars` (except `VITE_OWNER_EMAIL`, which is the same owner account). The build fails if the dedicated file is missing or does not match; it never falls back to `.env.local`.
- `VITE_OWNER_EMAIL` is also required in Cloudflare Pages Preview and Production build variables and in any ignored local/preview/production env file used by local CLI builds. Keep the actual value out of source control; it is bundled into the client and is PII, not a secret.
- For Cloudflare Pages Preview builds (non-`main` branches), configure Preview build variables `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_DEVELOPMENT_SUPABASE_URL`, `VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY`, `VITE_OWNER_EMAIL`, and `VITE_VAULT_ENV=preview`. All four URL/key values must identify the development Supabase project; missing values, non-development Preview R2 bindings, or Production/shared R2 bindings fail closed.
- Wrangler binds local/top-level and Preview only to `ashraful-vault-dev`, and binds Production only to the separate `ashraful-vault-prod` bucket. Guards reject missing, shared, or wrong environment bindings. Changing a binding requires an authorized Dashboard change or a new deployment to take effect; the remote Production `VAULT_BUCKET` binding was still pointed at `ashraful-vault-dev` as of the last read-only inspection and must be corrected and verified before release. Repository configuration does not change remote settings.
- For Cloudflare Pages Production, use branch `main`, build command `npm run build` (auto-selects the `production` target; `npm run build:production` is equivalent), and output directory `dist`. Configure Production build variables `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_DEVELOPMENT_SUPABASE_URL`, `VITE_DEVELOPMENT_SUPABASE_PUBLISHABLE_KEY`, `VITE_OWNER_EMAIL`, `VITE_VAULT_ENV=production`, and `VAULT_PRODUCTION_READY=true`. The development URL and publishable-key values let the guard reject a Production frontend that points to the development project. `VITE_OWNER_EMAIL` is account PII, not a secret; the URL/key values and flags are public or non-secret. Never put a service-role key, R2 credential, or other secret in a `VITE_*` variable.
- Configure Production Function runtime Secrets `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `VAULT_OWNER_ID`; never use a service-role key. Configure the corresponding Preview runtime Secrets for the development project/account. Use the existing Production project URL `https://zbqqrgfnerqrwesfxnnl.supabase.co` and the owner-supplied Production publishable key and owner UUID; never copy Development credentials into Production. Ensure each environment's runtime Supabase settings use the same project as its frontend build. Each cloud API request compares the runtime Supabase URL origin with the public URL compiled into the frontend and fails closed on a mismatch. Production and Preview build guards also reject the known opposite Supabase project origin (`https://yiwamyomwnejkwhpugcq.supabase.co` for Development and `https://zbqqrgfnerqrwesfxnnl.supabase.co` for Production).
- Cloudflare Pages builds do not have account API credentials for Wrangler resource/secret-name checks, so those checks run only on the local `npm run deploy:production` path. Before deploying, verify the environment's R2 bucket binding and the three runtime Secret names separately with `wrangler r2 bucket list` and `wrangler pages secret list --project-name=vault`; neither command prints secret values.
- For local CLI Production deployment, provision a separate Production Supabase project and private R2 bucket, add an ignored `.env.production.local` containing Production `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, and `VITE_OWNER_EMAIL`, and keep `.env.local` available for the development mismatch checks. Never put credentials or service-role keys there. `npm run deploy:production` runs lint, tests, configuration/resource/secret-name checks, and builds before invoking Wrangler with `--branch=main`. Do not use a generic deploy command or a local development build for Production.
- Pages Wrangler configuration rejects the Workers-only `ratelimits` binding. The Function currently applies a bounded, per-isolate in-memory limit of 1200 requests/minute per IP and authenticated owner. This is best-effort, not globally shared; Supabase Auth separately applies managed login limits. A stronger distributed API limit requires a supported edge rate-limiting mechanism and has not been configured.
- Security headers are generated into `dist/_headers` at build time from the validated `VITE_SUPABASE_URL` origin, replacing the removed `public/_headers` wildcard. Production allows only `connect-src 'self' https://zbqqrgfnerqrwesfxnnl.supabase.co`; Preview allows only `connect-src 'self' https://yiwamyomwnejkwhpugcq.supabase.co`; local builds allow only their configured origin. Wildcard or non-HTTPS Supabase URLs fail the build. All other restrictions are preserved (`default-src 'none'`, `script-src 'self'`, `style-src 'self'`, `img-src 'self' data: blob:`, `font-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'`, HSTS, frame/type/referrer/permissions protections, and `Cache-Control: no-store` for `/index.html`).
- Keep public registration disabled, set the exact Production password-reset redirect URL, and use HTTPS/custom domain.
- Production build/deployment is not authorized by these setup steps and must not be run until separately approved. The current Production deployment is left unchanged.

## Important limitations

The **Local Vault** remains a single-browser vault; it does not sync and its IndexedDB data can be removed by the browser, device, or user. The separate Cloud Vault mode provides basic cross-device retrieval after the cloud setup above.

Store the recovery key separately from its backup file. Anyone who obtains both can decrypt the backup. If the recovery key is lost, the backup cannot be restored; if both the master password and recovery key are lost, data is unrecoverable. The recovery key is shown once after export and is not stored by the app. A recovery restore re-encrypts the contents under a newly chosen master password.

Locking clears app-held decrypted state and drops the key reference, but browsers do not guarantee immediate zeroization of JavaScript memory. Activity is measured from pointer, keyboard, touch, and wheel events. A page left open by a browser crash may retain process memory until the browser discards it. A local page script compromise (including XSS or a malicious browser extension) can access files while the vault is unlocked; client-side encryption does not defend against a compromised browser.

New uploads are encrypted one 4 MiB slice at a time. Downloads are also decrypted a chunk at a time when the browser supports the File System Access API; the compatibility fallback builds a Blob and can consume memory proportional to the complete file. Existing pre-chunk records, direct password changes, and encrypted backup export/restore still materialize complete file contents in memory. The explicit local-backup import uses the existing backup reader and also materializes its contents in memory. An upload that is interrupted by an ordinary runtime error removes its incomplete chunks; if the tab or browser is terminated abruptly, encrypted orphan chunks can remain in IndexedDB but are not exposed as a file. Browser storage may need to be cleared to remove such leftovers.

Automatic/manual lock notifications are broadcast between same-origin tabs. A changed vault salt prevents an old tab from writing with a stale key after password rotation or backup restore. A monotonic IndexedDB revision prevents password rotation from replacing records changed concurrently; stale metadata updates are rejected rather than silently overwriting one another. Normal same-vault changes are not live-synchronized; refresh/unlock before editing in another tab.

Manual lock and state clearing, one-minute inactivity locking with a controlled browser clock, wrong-password rejection, password change, refresh/unlock persistence, an independent recovery backup after password change, a 5 MiB chunked upload and download through a mocked streaming writer, two-tab stale-write rejection/locking, and 390px/1440px no-horizontal-overflow checks were exercised in the browser. The UI redesign was additionally smoke-tested with an encrypted upload, star, rename, move, folder navigation, list/grid switching, trash/restore, settings navigation, reduced-motion mode, and overflow checks at 320, 360, 375, 390, 430, 768, 1024, and 1440px; the temporary browser test vault was removed afterward. Real file-save destinations and the compatibility download fallback, lock-on-hidden, browser restart, abrupt-process interruption recovery, detailed visual/accessibility testing across all viewports, and concurrent file additions still need dedicated end-to-end coverage. `npm test` uses `fake-indexeddb` to verify local settings, chunk storage/integrity, revision conflict handling, atomic password rotation, and backup recoverability; real-browser checks remain manual.

Cloud account sessions are managed by Supabase JS in browser storage, not HttpOnly cookies. A browser compromise or same-origin script injection while signed in/unlocked can access the session and plaintext. Cloud folder rename/move, non-empty folder deletion, general revision history, conflict merging, and live push sync are not implemented. The UI only permits deleting empty folders; because parent relationships stay encrypted, the Worker cannot independently verify emptiness for direct owner API requests. Files use new immutable IDs; duplicate IDs are rejected rather than overwritten. The cloud backup fallback for browsers without the File System Access API buffers the backup in memory.

## Security audit notes

- Version-2 record encryption uses AES-256-GCM with 12-byte CSPRNG IVs. Normal local writes reserve IVs in IndexedDB before use; backup and restore allocate unique IVs per new key. Associated data binds each ciphertext to its record ID, type, and purpose. Legacy local records remain readable and are converted to the chunked format during password change or backup restore.
- The versioned local key configuration records PBKDF2-SHA-256 and 600,000 iterations. The salt and encrypted key-check value are visible in IndexedDB, which allows offline password guessing if browser storage is copied; use a strong, unique master password.
- The derived key is non-extractable and held in React memory only while unlocked. Plaintext passwords, file data, and names are not intentionally written to browser storage or logs. IDs, record kind, IVs, ciphertext sizes, and the fact a vault exists remain observable.
- The app supports configurable inactivity locking and optional lock-on-hidden. The default timeout is five minutes. JavaScript memory zeroization is not guaranteed, and hidden-tab locking depends on browser visibility events.
- Direct password change verifies the current password, decrypts the current records, derives a new key with the existing PBKDF2 configuration, and replaces the vault atomically. A failed operation before commit leaves the old vault intact. Existing recovery backups use an independent recovery key and remain independently recoverable.
- New file chunks use unique reserved 96-bit IVs and AES-GCM AAD binding file ID, chunk index/count, chunk size, and total plaintext length. Missing, duplicated, reordered, malformed, or unauthentic chunks are rejected during decryption.
- Vault replacement changes the salt-derived vault identity; local writes reject stale identities. Revision checks detect concurrent changes before password rotation; this is not a general multi-tab synchronization protocol.
- The Pages Function validates the Supabase access token, checks the configured owner UUID, applies a best-effort per-isolate request limit, and forwards the user's JWT to RLS-protected tables without a service-role key. Authorization and encrypted chunk operations are covered by mocked Worker tests; live Supabase auth/RLS and R2 behavior have not been tested.
- Supabase Auth stores/authenticates the account password. PBKDF2 derives a distinct client-side key that wraps the VMK; account authentication and file encryption keys are not used interchangeably.
- Cloud metadata is ciphertext in PostgreSQL and R2 chunks are ciphertext in a private bucket binding. Item kind, IDs, sizes, chunk indexes, timestamps, hashes, and owner IDs remain visible as operational metadata.

## Hosted architecture boundary

The cloud MVP uses a same-origin Cloudflare Pages Function at `/api/cloud`. Supabase Auth access tokens are validated by the Function, which enforces the configured single owner and uses the same user JWT for RLS-backed database requests. The browser never supplies an authoritative owner ID, and the Function does not use a Supabase service-role key or R2 credentials. R2 is accessed only through a private bucket binding. Treat these as practical MVP controls, not a production security certification.

## Local development

```powershell
npm install
npm run dev
```

Open `http://127.0.0.1:5173`.

For the Pages Function and local R2 emulation, complete [Cloud MVP setup](#cloud-mvp-setup) and run `npm run dev:cloud` instead.

## Checks

```powershell
npm run build
npm run lint
npm test
```

`npm test` uses Node's built-in TypeScript stripping and requires Node.js 22.6 or newer.

## Security notes

- Never put Supabase service-role keys, R2 credentials, or other secrets in frontend code.
- `src/lib/crypto.ts` and `src/lib/localVault.ts` implement the local vault; cloud encryption is in `src/lib/cloudCrypto.ts` and uses Web Crypto.
- The cloud migrations are additive and use separate `cloud_vault_*` tables; the remote migration history still needs to be inspected before applying them. Fresh setups apply both cloud migrations once in timestamp order, and the delete-safety migration must not be re-applied.
- Supabase Auth performs authentication and password hashing; the application does not implement a custom password protocol.
- Keep R2 private and bind it only to the Pages Function. Cloud tests use mocks and do not establish live service configuration or deployment readiness.


my name is Ashraful