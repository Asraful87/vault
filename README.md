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
- Run Web Crypto, backup corruption, wrong-key, empty-backup, relationship, chunk authentication/order, IndexedDB chunk storage, revision conflicts, password rotation, and 16 MiB backup tests with `npm test` (10 tests currently).
- An initial Supabase RLS schema stores encrypted metadata and opaque object keys; it does not implement cloud access.
- The Phase 1 hosted architecture audit and security risks are documented in [docs/hosted-vault-architecture.md](./docs/hosted-vault-architecture.md). This is a proposal only; authentication, Worker APIs, R2 storage, and synchronization are not implemented.

## Important limitations

This is currently a **single-browser local vault**, not a cloud service. It does not sync between devices and browser storage can be removed by the browser, device, or user.

Store the recovery key separately from its backup file. Anyone who obtains both can decrypt the backup. If the recovery key is lost, the backup cannot be restored; if both the master password and recovery key are lost, data is unrecoverable. The recovery key is shown once after export and is not stored by the app. A recovery restore re-encrypts the contents under a newly chosen master password.

Locking clears app-held decrypted state and drops the key reference, but browsers do not guarantee immediate zeroization of JavaScript memory. Activity is measured from pointer, keyboard, touch, and wheel events. A page left open by a browser crash may retain process memory until the browser discards it. A local page script compromise (including XSS or a malicious browser extension) can access files while the vault is unlocked; client-side encryption does not defend against a compromised browser.

New uploads are encrypted one 4 MiB slice at a time. Downloads are also decrypted a chunk at a time when the browser supports the File System Access API; the compatibility fallback builds a Blob and can consume memory proportional to the complete file. Existing pre-chunk records, direct password changes, and encrypted backup export/restore still materialize complete file contents in memory. An upload that is interrupted by an ordinary runtime error removes its incomplete chunks; if the tab or browser is terminated abruptly, encrypted orphan chunks can remain in IndexedDB but are not exposed as a file. Browser storage may need to be cleared to remove such leftovers.

Automatic/manual lock notifications are broadcast between same-origin tabs. A changed vault salt prevents an old tab from writing with a stale key after password rotation or backup restore. A monotonic IndexedDB revision prevents password rotation from replacing records changed concurrently; stale metadata updates are rejected rather than silently overwriting one another. Normal same-vault changes are not live-synchronized; refresh/unlock before editing in another tab.

Manual lock and state clearing, one-minute inactivity locking with a controlled browser clock, wrong-password rejection, password change, refresh/unlock persistence, an independent recovery backup after password change, a 5 MiB chunked upload and download through a mocked streaming writer, two-tab stale-write rejection/locking, and 390px/1440px no-horizontal-overflow checks were exercised in the browser. The UI redesign was additionally smoke-tested with an encrypted upload, star, rename, move, folder navigation, list/grid switching, trash/restore, settings navigation, reduced-motion mode, and overflow checks at 320, 360, 375, 390, 430, 768, 1024, and 1440px; the temporary browser test vault was removed afterward. Real file-save destinations and the compatibility download fallback, lock-on-hidden, browser restart, abrupt-process interruption recovery, detailed visual/accessibility testing across all viewports, and concurrent file additions still need dedicated end-to-end coverage. `npm test` uses `fake-indexeddb` to verify local settings, chunk storage/integrity, revision conflict handling, atomic password rotation, and backup recoverability; real-browser checks remain manual.

There is no hosted authentication service, Cloudflare Worker, private R2 deployment, remote rate limiting, or production recovery procedure. Do not treat the app as a multi-device vault until those components are implemented and independently reviewed.

## Security audit notes

- Version-2 record encryption uses AES-256-GCM with 12-byte CSPRNG IVs. Normal local writes reserve IVs in IndexedDB before use; backup and restore allocate unique IVs per new key. Associated data binds each ciphertext to its record ID, type, and purpose. Legacy local records remain readable and are converted to the chunked format during password change or backup restore.
- The versioned local key configuration records PBKDF2-SHA-256 and 600,000 iterations. The salt and encrypted key-check value are visible in IndexedDB, which allows offline password guessing if browser storage is copied; use a strong, unique master password.
- The derived key is non-extractable and held in React memory only while unlocked. Plaintext passwords, file data, and names are not intentionally written to browser storage or logs. IDs, record kind, IVs, ciphertext sizes, and the fact a vault exists remain observable.
- The app supports configurable inactivity locking and optional lock-on-hidden. The default timeout is five minutes. JavaScript memory zeroization is not guaranteed, and hidden-tab locking depends on browser visibility events.
- Direct password change verifies the current password, decrypts the current records, derives a new key with the existing PBKDF2 configuration, and replaces the vault atomically. A failed operation before commit leaves the old vault intact. Existing recovery backups use an independent recovery key and remain independently recoverable.
- New file chunks use unique reserved 96-bit IVs and AES-GCM AAD binding file ID, chunk index/count, chunk size, and total plaintext length. Missing, duplicated, reordered, malformed, or unauthentic chunks are rejected during decryption.
- Vault replacement changes the salt-derived vault identity; local writes reject stale identities. Revision checks detect concurrent changes before password rotation; this is not a general multi-tab synchronization protocol.
- No production CSP/security headers, server authorization, server rate limits, or Supabase integration have been validated.

## Hosted architecture boundary

The future hosted design is: Cloudflare Worker authenticates the owner, authorizes every request, applies rate limits, and uses HttpOnly/Secure/SameSite cookies; Supabase stores only opaque IDs and encrypted metadata under strict RLS; private R2 stores ciphertext only. The Worker must keep service credentials server-side and must not treat a client-supplied owner ID as authorization. No sync API or hosted session is currently implemented.

## Local development

```powershell
npm install
npm run dev
```

Open `http://127.0.0.1:5173`.

## Checks

```powershell
npm run build
npm run lint
npm test
```

`npm test` uses Node's built-in TypeScript stripping and requires Node.js 22.6 or newer.

## Security notes

- Never put Supabase service-role keys, R2 credentials, or other secrets in frontend code.
- `src/lib/crypto.ts` and `src/lib/localVault.ts` implement local browser encryption only.
- The database migration is a starting point; backend authorization and deployment configuration are not complete.
- Hosted password verification should use Argon2id or an equivalently strong server-side password hash.
- R2 objects must remain private and contain ciphertext only.
