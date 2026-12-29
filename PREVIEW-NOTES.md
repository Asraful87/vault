# Vault UI pass (on top of 9d46049)

## Changed
- Files: compact rows and grid, one "..." sheet, checkboxes only after "Select", tap to preview.
- Sheet: preview, download, favorite, pin, add/remove tag, rename (new, with undo), keywords, delete.
- Guest inbox: grouped by guest, Import all per guest, Import / Remove per file.
- Dashboard: profile picture in the top bar; Refresh spins and confirms.
- Toasts: upload, delete, rename, trash, import; auto-dismiss. Recovery warnings and bulk-delete failures stay until closed.
- Undo: rename and move-to-trash only. Permanent delete has no undo.

## Not included
- Moving files between folders: there is no such control in the cloud UI, and the unused handler updates only the server index, not the encrypted folder path.

## Preview only
Apply `vault-ui.patch` (or copy the files) on the branch, keep your `.env.preview.local`, then:

    npm ci && npm run deploy:preview

Do not run deploy:production.

## Check on your phone
Open the sheet on a file and a folder, rename then Undo, Select two files, import one guest file, tap Refresh.
