# Guest drop-box

Guest link: `<site>/#guest` (also "Login as guest" on the sign-in screens).

## Preview setup (do this first)
1. `npx wrangler r2 bucket create ashraful-guest-dev`. Keep public access OFF.
2. Run `supabase/migrations/20261229000000_guest_dropbox.sql` in the **dev** Supabase SQL editor. It is safe to run twice.
3. Add the secret: `npx wrangler pages secret put SUPABASE_SERVICE_ROLE_KEY --project-name <project> --env preview`
   (dev project's key; never prefix it with `VITE_`).
4. Check that the preview environment already has `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `VAULT_OWNER_ID`.
5. `npm run deploy:preview` (read its own prompts and checks).
6. Sign in as owner → Settings → Guest drop-box: set a password (8+ characters), then allow uploads.
7. Try: wrong password 5 times (lockout), a PDF, a `.exe` (refused), then Import and check `Guest uploads/<name>/`.

Local: put `SUPABASE_SERVICE_ROLE_KEY=...` in `.dev.vars` (do not commit), apply the SQL, `npm run dev:cloud`.

## Production (only after preview passes; not done)
Create `ashraful-guest-prod`, run the same SQL on the prod project, add the prod secret, then `npm run deploy:production`.
`wrangler.toml` now expects the guest bucket, so create it **before** deploying.

Rollback: switch guest uploads off in Settings, then redeploy the previous build. The new tables can stay.

## Security model
- Guests never get a Supabase login. They talk only to `/api/guest/*`.
- The four guest tables have RLS on with no policies, so browser keys get nothing. Only the server (service role) reads or writes them, and it limits each guest to adding files and seeing that visit's history.
- R2 has no RLS: keep the guest bucket private. Only the server reaches it.
- Password: bcrypt hash in Postgres. 5 wrong tries per IP locks for 15 minutes; 50 across all IPs locks everyone for 15 minutes.
- Session: 1 hour, random token stored hashed, ended by disabling guests or changing the password.
- Limits: 50 MB per file, 100 files / 500 MB per visit, 2 GB waiting in quarantine.
- Vault delete logic, the owner API file and smart rename are unchanged.

## Know before you use it
- Quarantine files are **not end-to-end encrypted** until you import them.
- **No virus scan.** Blocking extensions and program headers will not catch a bad document or a program inside a ZIP.
- History covers the current visit only, so two guests with the same name cannot see each other's files.
- Import keeps the file name and sets the file's modified time to when the guest sent it.

## Test report (29 Dec 2026)
- `npm test`: 321 passed, 0 failed (includes new `tests/guest.test.ts`: names/limits, owner-route authz, login failures, upload).
- `npm run lint`: 0 errors, 13 warnings (9 existed before; 4 come from the new guest UI/root code).
- `npm run build:local` with placeholder settings and `wrangler pages functions build`: both succeeded.
- Migration run twice on a scratch PostgreSQL: lockout worked, `anon` was denied the table and the login function.
- **Not tested:** real Supabase/R2, browser/phone UI, and the import flow end to end. Do these on preview.
