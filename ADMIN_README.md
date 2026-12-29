# Mili Admin Panel (/admin)

## Before you merge: three files were missing from the branch
`src/components/Toasts.tsx`, `src/components/RowMenu.tsx` and `src/vault-polish.css` are imported but were never committed, so the branch could not build. This package has minimal stand-ins. **If you have the originals on your computer, keep yours, delete these, and commit them.**

## What changed
- `/admin` has its own sign-in ("Sign in to Admin", same owner password) and never shows the file screens.
- Overview: storage meters and file, folder, guest and waiting-file counts.
- Guest: persistent on/off switch, guest link, 5 PINs (view, edit, copy, regenerate, next one highlighted), inbox and import.
- Security: session lock, password, auto-lock, cloud backup/restore, local backup import, and Local Vault settings.
- Intelligence: health check, expiry alerts (30 days), client summary, activity timeline, duplicate cleanup.
- Security, Backup, Import, Duplicates and Local Settings were removed from the vault menus.
- Fix: saving PINs no longer switches guest upload back on when it was off.

## Choices to check
- "Client" means guest name. The timeline is built from file dates and guest uploads (latest 1000), not a full audit log.
- The 10 GB vault meter is the R2 free allowance, not a limit the app enforces.
- Local Vault settings need both the owner sign-in and the local master password, so they are no longer reachable offline.
- PINs are stored readable in `guest_settings.pins_display` (as before). Only the owner API returns them.
- Sessions stay in memory, or sessionStorage if you tick "Keep this tab signed in". No localStorage token.

## Run
    npm ci
    npm run lint && npm test && npm run build
The build needs your `.env.local` and `.dev.vars` (see README.md). No database migration is needed.

## Apply
Copy the zip contents over your checkout of `feature/premium-vault-redesign`, then deploy a preview and test `/admin` on your phone.
