# Ashraful Vault — Premium UI/UX Upgrade Plan

> Working branch: `feature/premium-vault-redesign`
> Environment: Development/Preview only. No Production deployment, no remote migrations, no data mutation.

## 1. Repository architecture summary

- **Frontend:** React 19 + TypeScript (Vite 8, Tailwind v4 plugin, Inter Variable, lucide-react).
  - `src/App.tsx` — monolithic Local Vault shell and state: unlock/initialize, password change, IndexedDB encryption/decryption, folders, uploads, trash, stars, search/sort, backup/restore, settings, previews, and all dialogs.
  - `src/components/CloudVault.tsx` — separate Cloud Vault mode: Supabase email/password auth, client-side VMK/DEK handling, encrypted folders/files, chunk upload/download, cloud password change, encrypted cloud backup export/restore, and local `.avbackup` import.
  - `src/lib/localVault.ts` — IndexedDB v3 local vault (config, records, chunks, reserved IVs), 4 MiB AES-GCM chunk encryption, streaming chunk decryption, atomic password rotation, backup snapshots.
  - `src/lib/cloudCrypto.ts` — client-side cloud key hierarchy (PBKDF2-SHA-256 600k → wrapping key → VMK → per-file DEK; AES-GCM metadata and DEK wrapping).
  - `src/lib/chunkCrypto.ts` — chunk AAD (`file-chunk:v1`), IV uniqueness tracking, chunk descriptor validation, chunk encrypt/decrypt.
  - `src/lib/crypto.ts` — Web Crypto helpers (PBKDF2, AES-GCM, SHA-256, CSPRNG).
  - `src/lib/backup.ts`, `src/lib/cloudBackup.ts` — authenticated local/cloud encrypted backup formats.
  - `src/lib/cloudApi.ts` — same-origin `/api/cloud/*` client with Supabase bearer token and environment-origin header.
  - `src/App.css` (2.6k lines), `src/CloudVault.css`, `src/redesign.css` — legacy + override CSS layers.
- **Backend / edge:**
  - `functions/api/cloud/[[path]].ts` — single Pages Function `/api/cloud/*`: Supabase token validation, single-owner check, per-isolate best-effort rate limit, RLS-forwarded Postgres access, private R2 chunk storage, delete-safety state machine (`complete → deleting → removed`).
  - Supabase migrations: `20261221221300_cloud_mvp.sql` then `20261222000000_cloud_delete_safety.sql` (already applied; must never be re-run).
  - Cloudflare Pages: static SPA + Function; build guards enforce separate Development/Preview (`ashraful-vault-dev`) and Production (`ashraful-vault-prod`) bindings and exact-origin CSP.
- **Tests:** Node built-in test runner with TypeScript stripping + `fake-indexeddb`; 30 passing tests cover crypto, chunking, backups, local IndexedDB, Worker authorization/conflicts/delete-safety, deployment guards, and migrations.
- **Deployment workflow:** `npm run build:preview` validates `.env.preview.local` against `.dev.vars` and emits `dist/_headers`; `npm run deploy:preview` runs lint/tests/build and deploys only with `--branch=preview`.

## 2. Existing preview capabilities and limitations

| Area | Local Vault today | Cloud Vault today |
| --- | --- | --- |
| Entry points | File name click, action sheet Preview, context menu → actions | None |
| Image | Blob URL in `<img>`, no zoom/pan/fullscreen | None |
| Video | Native `<video controls>` via Blob URL | None |
| Audio | Native `<audio controls>` via Blob URL | None |
| PDF | Blob URL in iframe | None |
| Text/code/HTML | Full decrypt via `decryptRecordData`, 5 MB limit; HTML rendered in sandboxed `srcDoc` iframe | None |
| DOCX / XLSX / PPTX | Unsupported | None |
| Unsupported formats | Fallback card + Download | None |
| Memory behavior | **Whole file** decrypted and concatenated before preview; cloud download buffers all chunks unless File System Access API exists | Download streams to disk where supported, otherwise buffers |
| Security gaps | HTML preview executes markup in `srcdoc`; full-file decryption for every preview; no shared revocation on lock for cloud URLs | No preview; no lock action without sign-out |

**Key finding:** `decryptRecordChunks` (local) and the cloud chunk endpoint already support decrypting one 4 MiB chunk at a time. A preview layer can reuse those streaming primitives to:
1. Read only a bounded prefix for text-like files.
2. Build media/PDF preview Blobs chunk-by-chunk with progress and hard size ceilings.
3. Keep decrypted bytes and keys strictly in memory, revoke object URLs on close/lock/sign-out, and never persist preview data.

## 3. Proposed design system and navigation

### Design language
- **Mood:** Linear/Raycast-inspired near-black canvas, layered graphite surfaces, thin luminous borders, restrained indigo-violet accent, crisp typography, purposeful motion.
- **Tokens:** `src/styles/tokens.css` — color, surface, border, text, status, radius, spacing, shadow, blur, motion tokens; Inter Variable; dark color-scheme.
- **Primitives:** `src/styles/ui.css` — buttons (`primary`, `secondary`, `ghost`, `danger`, sizes), icon buttons, inputs/selects, cards/panels, badges/chips, segmented controls, tabs, progress, skeletons, empty states, modals, toasts.
- **Feature styles:** `src/styles/app.css`, `src/styles/preview.css`, `src/styles/cloud.css`.
- **Reusable components:** `Modal`, `FileTypeIcon`, `PreviewDialog`, `MediaPlayer`, `ImageZoomViewer`, `OfficePreviews` (+ shared `MarkdownView`), plus small UI helpers.
- **Accessibility:** visible focus rings, semantic buttons/labels, dialog focus trap + Escape, body scroll lock, reduced-motion support, touch targets ≥ 44 px on mobile, no color-only status signals.

### Navigation
- **Desktop sidebar:** brand; primary workspace (`Overview`, `All files`, `Recent`, `Starred`, `Folders`); library (`Trash`, `Security`, `Storage`, `Settings`); live storage meter; lock/profile row.
- **Top bar:** contextual search (with `Ctrl/⌘ K` focus shortcut), local “Encrypted on this device” status, Cloud Vault switch, upload shortcut, lock.
- **Mobile:** compact top bar with search; bottom tab bar (Overview, Files, Starred, Upload, More) with safe-area padding.
- **Cloud workspace:** shared shell/sidebar with sections (`Files`, `Security`, `Backup & restore`, `Import local`), file-manager view with stats, breadcrumbs, search, sorting, list/grid, upload drop zone, preview/download/delete; session Lock + Sign out.
- **Security Center:** dedicated space summarizing encryption, key derivation, storage scope, auto-lock status, recovery/backup actions, and password change — data-driven from actual state, no fabricated scores.

### Dashboard & file manager upgrades
- Dashboard hero with contextual summary, stat cards (files, folders, encrypted size, starred), recent files, storage breakdown by type, folder shortcuts, and security snapshot.
- Advanced file manager: recursive search when querying, sort by modified/name/size/type with direction toggle, type filter chips, list/grid layouts, selection bar with Preview/Trash, folder breadcrumbs, empty states, polished upload progress/drop overlay.
- Existing rename/move/star/trash/restore/delete flows preserved.

## 4. Universal preview design

- **Classification by explicit extension/MIME allowlists** (`src/lib/filePreview.ts`) — supported types only; ambiguous/legacy/binary formats return an honest “not previewable in-app” fallback with metadata and Download.
  - Images: jpg/jpeg/png/gif/webp/bmp/avif/svg
  - Video: mp4/webm/m4v/ogv/mov (codec/container support is ultimately browser-dependent; playback failure falls back gracefully)
  - Audio: mp3/wav/ogg/oga/m4a/aac/flac/opus/weba
  - PDF: pdf
  - Text/code: txt, log, md/markdown, json, csv/tsv, xml, yaml/yml, html/htm (shown as **source text**, never executed), css, js/ts/jsx/tsx, py, java, c/cpp/h, cs, go, rs, php, rb, sh, sql, toml/ini/conf/env/diff/srt/vtt
  - Documents: docx, xlsx, pptx via a built-in, dependency-free OOXML/ZIP reader (no macros, no embedded media execution, strict size/entry caps)
  - Unsupported: legacy `.doc/.xls/.ppt`, archives, executables, HEIC/HEIF, unknown formats, or over-limit files → fallback card + Download
- **Memory limits (per preview attempt, constants in one module):**
  - text-like: read up to 1 MiB prefix, decrypt only needed chunk(s), mark truncated
  - image: 64 MiB
  - video/audio: 256 MiB
  - PDF: 128 MiB
  - OOXML: 64 MiB
- **In-app experiences:**
  - Image: fullscreen-capable zoom/pan viewer (buttons, wheel, drag, double-click, rotate).
  - Video: custom in-app player (play/pause, seek, time, volume/mute, playback rate, fullscreen, keyboard shortcuts).
  - Audio: custom audio player with seek, volume, rate.
  - PDF: embedded iframe viewer using a memory-only Blob URL.
  - Text/JSON/CSV/Markdown: readable previews (line-aware text, formatted JSON, CSV table, safe React-rendered Markdown with source toggle).
  - DOCX: headings/paragraphs/lists/tables rendered as React elements.
  - XLSX: sheet tabs + formatted table preview.
  - PPTX: slide picker + slide text preview.
- **Security invariants:**
  - No decrypted file data or keys in storage/logs; memory-only.
  - Object URLs revoked on close, replacement, lock, sign-out, and unmount; in-flight loads aborted via `AbortController` and session tokens.
  - HTML never rendered as active markup; OOXML parsed with an XXE-safe, non-DOM XML tokenizer; no `dangerouslySetInnerHTML`.
  - Preview never alters ciphertext, metadata, or server API contracts.

## 5. Phased implementation plan

1. **Phase 1 — Foundation & Preview Engine**
   - Add design tokens/shared UI styles + reusable `Modal`/icon components.
   - Implement `filePreview` classification/limits, text formats, safe Markdown/CSV/JSON, ZIP + OOXML preview parsers, shared preview loader, `PreviewDialog` renderers/players.
   - Unit tests for classification, limits, text formats, ZIP/XML/OOXML parsing, prefix handling.
2. **Phase 2 — Local Vault redesign**
   - Rewrite shell/auth/dashboard/file manager/settings markup with the design system; add Security Center, advanced search/sort/filter, selection preview, upload UX.
   - Wire universal preview to local encrypted records (chunk-prefix streaming for text, bounded full decrypt for media/OOXML, progress, revocation on lock).
   - Preserve all existing handlers, security logic, and local backups.
3. **Phase 3 — Cloud Vault redesign + preview parity**
   - Rebuild Cloud Vault UI with shared design system and navigation; preserve auth, key recovery, password change, cloud backup/restore, local import, delete-safety flows.
   - Add cloud file manager controls and universal chunk-streamed preview; add Lock action; clear preview/key state on lock/sign-out.
   - Regression-test cloud crypto/worker contracts unchanged; add preview loader tests using mock chunk sources.
4. **Phase 4 — Validation & Preview readiness**
   - `npm run lint`, `npm test`, `npm run build`, `npm run build:preview`.
   - Browser validation on local/development workflow: unlock, upload, preview formats, zoom/player controls, search/sort/filter, trash, security center, responsive layouts, reduced motion, no horizontal overflow.
   - Document limitations and next steps; no Production deployment and no push to `main`.

## 6. Security and performance risks

### Video preview & large encrypted files
- **Memory amplification:** AES-GCM decrypts whole chunks (4 MiB) and browser media needs a contiguous/seekable Blob. Building a Blob holds roughly the decrypted file size, and peak usage can exceed it during assembly/decoding. Large 4K videos may also consume hundreds of MB in the browser media pipeline.
  - *Mitigation:* hard per-type size ceilings, sequential chunk processing (no full ciphertext array), progress UI, release ArrayBuffer references promptly, revoke Blob URLs promptly, fallback to download for over-limit files.
- **No true byte-range streaming:** `<video>` cannot read encrypted chunks directly; range-request service-worker/OPFS streaming would be required for arbitrarily large encrypted video. This is not implemented in this phase; ceilings and clear fallback messages are used instead.
- **Codec/container variance:** browsers differ on MOV/MP4 codecs, HEVC, AAC, etc. Playback errors are handled with an explicit fallback (no false claim of previewability).
- **Swallowed key material:** memory zeroization of JS `ArrayBuffer`/`CryptoKey` is not guaranteed by browsers; keys remain non-extractable, never persisted, and dropped on lock/close.
- **Blob URL leakage:** forgetting revocation exposes decrypted content to same-origin pages for the session lifetime. Mitigation: centralized URL manager in preview loader/controllers + abort/revoke on every terminal path.
- **Untrusted content parsing:** OOXML ZIP/XML bombs or malicious structures. Mitigation: compressed/uncompressed size caps, entry count/depth/node caps, reject encrypted entries, ignore DTDs, no external entity resolution; parse into React data structures only. PDFs/HTML remain the highest-risk formats: HTML is never executed, PDFs use browser-native viewer in a Blob frame with no app script access.
- **Cloud preview request volume:** chunk-by-chunk fetch triggers multiple Worker requests and rate-limit consumption. Mitigation: prefix reads for text, abort support, per-preview limits, and existing 4 MiB chunks; no API contract change.
- **UI performance:** large lists/tables and many preview DOM nodes can lag low-end devices. Mitigation: existing pagination (`visibleLimit`), preview row/column/text caps, CSS containment where helpful.
- **Regression risk during UI refactor:** preserve state transitions, IndexedDB transactions, Worker routes, migration files, and deployment guards. Validate with existing test suite plus new preview tests and build guards.

## 7. Explicit non-goals for this pass

- No remote migration execution or schema changes.
- No Production deployment, no push to `main`, no deployment/secret/R2/Supabase configuration changes.
- No weakening of existing encryption, auth, RLS, or delete-safety behavior.
- No external document-conversion services or third-party preview network calls.
