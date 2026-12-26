# Zero-Cost Backup & Recovery Strategy

**Project:** Ashraful Vault
**Provider constraints:** Supabase Free (no paid plan), Cloudflare R2 (free tier)
**Status:** PLAN — not yet executed or tested
**Last updated:** Phase 4.2.3.1

---

## 1. Free Plan Limitations

### Supabase Free
- **No automated backups** — no point-in-time recovery (PITR)
- **No backup API** — cannot trigger or download backups programmatically
- **Database size limit:** 500 MB (Free tier)
- **Project pausing:** Free projects are paused after 7 days of inactivity (must be resumed manually)
- **Connection limits:** 60 direct connections, 200 via pooler
- **No read replicas** — single primary only
- **Retention:** No automatic retention policy; manual management required

### Cloudflare R2 Free Tier
- **Storage:** 10 GB free
- **Class A operations (writes):** 1 million/month free
- **Class B operations (reads):** 10 million/month free
- **No automatic versioning** — deleted objects are gone unless backed up
- **No cross-region replication** on free tier
- **No lifecycle rules** on free tier (must manage manually)

### What this means
- All backups must be **manual** (owner runs commands)
- No automatic scheduling without external tooling (cron, GitHub Actions, etc.)
- Recovery requires manual restore steps
- Project pausing risk: if the Supabase project is paused, the app stops working until resumed

---

## 2. What Can Be Achieved at Zero Cost

| Capability | Achievable? | Method |
|---|---|---|
| Database logical backup | YES | pg_dump (free, built into PostgreSQL) |
| R2 encrypted-object backup | YES | wrangler r2 object get or clone (free) |
| Backup integrity verification | YES | pg_restore --list, SHA-256 checksums |
| Consistent DB+R2 backup | PARTIALLY | Manual coordination (no transactional snapshot across both) |
| Off-site backup storage | YES | Encrypted external drive or free cloud storage (Google Drive, etc.) |
| Restore testing | YES | Disposable Supabase project (free tier) |
| Automated scheduling | PARTIALLY | Free cron (GitHub Actions, Windows Task Scheduler) |
| Point-in-time recovery | NO | Requires Supabase Pro |
| Automatic backup retention | NO | Manual management required |

---

## 3. Backup Components

A complete Vault backup consists of **two matched parts**:

### Part A: Database Logical Dump
- Contains: schema (tables, constraints, triggers, functions, RLS, policies) + data (encrypted metadata, item records, config, chunk references with object_keys and SHA-256 hashes)
- Does NOT contain: R2 encrypted objects (only references to them)
- Tool: pg_dump (custom format, compressed)
- Size: Small (metadata only; encrypted data is in R2)

### Part B: R2 Encrypted-Object Backup
- Contains: All AES-GCM encrypted chunks (the actual file data)
- Does NOT contain: Database metadata (only raw encrypted bytes)
- Tool: wrangler r2 object get or clone
- Size: Proportional to stored data (up to 10 GB on free tier)

### Part C: Backup Manifest
- A JSON file recording: backup date, database dump filename, R2 object list with keys/sizes/checksums, integrity verification results
- Used to verify backup completeness and consistency

---

## 4. Backup Manifest Format

File: ault-backup-manifest-YYYYMMDD.json

`json
{
  "version": 1,
  "backup_date": "2026-12-27T00:00:00Z",
  "database": {
    "project_ref": "zbqqrgfnerqrwesfxnnl",
    "dump_file": "vault-db-backup-20261227.dump",
    "dump_size_bytes": 12345,
    "dump_sha256": "abc123...",
    "tables_verified": ["cloud_vault_config", "cloud_vault_items", "cloud_vault_chunks", "cloud_vault_favorites"],
    "row_counts": {
      "cloud_vault_config": 1,
      "cloud_vault_items": 42,
      "cloud_vault_chunks": 156,
      "cloud_vault_favorites": 5
    }
  },
  "r2": {
    "bucket": "ashraful-vault-prod",
    "backup_dir": "r2-backup-20261227/",
    "object_count": 156,
    "total_size_bytes": 52428800,
    "objects": [
      {
        "key": "a1b2c3d4-...",
        "size_bytes": 4194304,
        "sha256": "def456...",
        "db_reference": "cloud_vault_chunks.id = 42"
      }
    ]
  },
  "consistency": {
    "all_db_chunks_have_r2_objects": true,
    "all_r2_objects_have_db_chunks": true,
    "checksums_match": true
  },
  "integrity": {
    "pg_restore_list_ok": true,
    "r2_manifest_complete": true,
    "verified_at": "2026-12-27T00:05:00Z"
  },
  "notes": "Manual backup. No automated scheduling."
}
`

---

## 5. Safe Manual Backup Procedure

### Prerequisites
- psql and pg_dump installed (from PostgreSQL client tools)
- wrangler CLI authenticated (
px wrangler login)
- Production Supabase connection string (from Dashboard → Settings → Database)
- Sufficient local disk space

### Step 1: Prepare backup directory
`ash
mkdir -p ~/vault-backups/
cd ~/vault-backups/
`

### Step 2: Database logical export (READ-ONLY)
`ash
# Uses pg_dump in custom format (compressed, supports selective restore)
pg_dump \
  --dbname="postgresql://postgres:[PASSWORD]@db.zbqqrgfnerqrwesfxnnl.supabase.co:5432/postgres" \
  --format=custom \
  --file=vault-db-backup-.dump \
  --schema=public \
  --no-owner \
  --no-privileges \
  --verbose
`
- **Read-only:** pg_dump does not modify the database
- **Consistent:** single transaction snapshot
- **Compressed:** custom format is compressed by default

### Step 3: Verify database dump
`ash
# List contents (verifies file is not corrupt)
pg_restore --list vault-db-backup-.dump > /dev/null && echo "DUMP OK" || echo "DUMP CORRUPT"
`

### Step 4: R2 object manifest
`ash
# List all objects in Production R2 bucket
npx wrangler r2 object list ashraful-vault-prod > r2-manifest-.txt
`

### Step 5: Download R2 encrypted objects
`ash
mkdir -p r2-backup-
# For each object key in r2-manifest:
# npx wrangler r2 object get ashraful-vault-prod <key> --file=r2-backup-/<key>
`
**Note:** For large buckets, use clone with R2 S3-compatible API for batch download.

### Step 6: Integrity verification
`ash
# Verify each R2 chunk's SHA-256 matches the database record
# (Manual or scripted comparison of r2-backup files vs cloud_vault_chunks.ciphertext_sha256)
`

### Step 7: Create manifest
Create ault-backup-manifest-YYYYMMDD.json using the format in section 4.

### Step 8: Secure storage
- Move the entire backup directory to an encrypted location:
  - Encrypted external drive
  - Encrypted cloud storage (e.g., Google Drive with client-side encryption)
  - Password-protected archive
- **Never store in the Git repository**
- **Never store alongside encryption keys or recovery material**
- **Never store .env files or credentials in the backup directory**

### Step 9: Cleanup
- Remove temporary files from the working directory
- Verify no credentials remain in shell history

---

## 6. Safe Restore Procedure

### WARNING: Restore is destructive. Only perform on a new/disposable project, never Production.

### Prerequisites
- Backup files available (database dump + R2 backup + manifest)
- A new Supabase project (free tier) for restore testing
- A new R2 bucket for restore testing
- Wrangler authenticated

### Step 1: Create restore target
- Create a new Supabase project (free tier)
- Create a new R2 bucket (e.g., shraful-vault-restore-test)

### Step 2: Restore database
`ash
pg_restore \
  --dbname="postgresql://postgres:[PASSWORD]@db.<new-project>.supabase.co:5432/postgres" \
  --no-owner \
  --no-privileges \
  --verbose \
  vault-db-backup-YYYYMMDD.dump
`

### Step 3: Restore R2 objects
`ash
# For each object in r2-backup-YYYYMMDD/:
# npx wrangler r2 object put <new-bucket> <key> --file=r2-backup-YYYYMMDD/<key>
`

### Step 4: Update environment
- Point .env.production.local (or test env) to the new Supabase project and R2 bucket
- Update Worker secrets accordingly

### Step 5: Verify restore
- Open the app, unlock with the same password
- Verify items load, files download, previews work
- Verify favorites, trash, restore all function

### Step 6: Cleanup
- Delete the test project and bucket after verification
- Remove temporary restore files

---

## 7. Verification Checklist

### Pre-backup
- [ ] Production Supabase project ref confirmed (zbqqrgfnerqrwesfxnnl)
- [ ] Production R2 bucket confirmed (shraful-vault-prod)
- [ ] Sufficient local disk space available
- [ ] No active uploads in progress

### During backup
- [ ] pg_dump completes without errors
- [ ] pg_restore --list verifies dump integrity
- [ ] R2 manifest generated successfully
- [ ] All R2 objects downloaded
- [ ] SHA-256 checksums match database records

### Post-backup
- [ ] Backup manifest created and validated
- [ ] Backup moved to encrypted storage
- [ ] No credentials in backup directory or shell history
- [ ] Backup directory removed from working machine (or secured)

### Restore test (quarterly)
- [ ] Restore to disposable Supabase project succeeds
- [ ] Restore to disposable R2 bucket succeeds
- [ ] App unlocks with original password
- [ ] Items load without errors
- [ ] File download and preview work
- [ ] Trash/restore/favorites work
- [ ] Test project and bucket deleted after verification

---

## 8. Security Considerations

### What is backed up
- **Database:** Encrypted metadata (AES-GCM), item records, config (wrapped VMK), chunk references with SHA-256 hashes
- **R2:** AES-GCM encrypted chunks (ciphertext only)
- **Manifest:** Object keys, sizes, checksums, timestamps (no plaintext data)

### What is NOT backed up (and should not be)
- Plaintext passwords
- VMK in plaintext (only wrapped VMK is in the database)
- Recovery keys
- Session tokens
- Decrypted file contents
- .env files or credentials

### Key protection
- The backup is useless without the user's password (VMK is password-wrapped)
- The recovery key (if generated) must be stored separately from the backup
- Backup encryption: store in an encrypted location (encrypted drive, password-protected archive)

### Credential hygiene
- Never store database passwords in the backup directory
- Never store Wrangler tokens in the backup directory
- Clear shell history after backup: history -c (bash) or Clear-History (PowerShell)
- Use environment variables for connection strings, never hardcode

---

## 9. Retention Strategy

| Backup type | Frequency | Retention | Storage |
|---|---|---|---|
| Full backup (DB + R2) | Weekly or before major changes | Keep last 3 | Encrypted external drive |
| Database-only dump | Before any schema change | Keep last 5 | Encrypted cloud storage |
| R2 manifest only | Weekly | Keep last 10 | Local + cloud |

### Rotation
- Delete backups older than 3 full backups
- Keep at least one backup off-site (different physical location)
- Test restore quarterly

---

## 10. Remaining Risks

| Risk | Severity | Mitigation |
|---|---|---|
| No automated backups | HIGH | Manual schedule + calendar reminder |
| No point-in-time recovery | HIGH | Frequent manual backups before changes |
| Consistency window between DB and R2 backup | MEDIUM | Take backups during low-activity periods |
| Supabase project pausing (Free tier) | MEDIUM | Regular activity; document resume procedure |
| Backup not tested | HIGH | Quarterly restore test on disposable project |
| Single person dependency | MEDIUM | Document procedure thoroughly |
| Free tier storage limits | LOW | Monitor usage; R2 free tier is 10 GB |
| No cross-region replication | MEDIUM | Store backups in different geographic location |
| Credential loss (password + recovery key) | CRITICAL | User must store recovery key securely (offline) |

### What cannot be mitigated at zero cost
- **No PITR** — cannot recover to a specific point in time
- **No automatic failover** — single region, single instance
- **No SLA** — Free tier has no uptime guarantee
- **No automatic backup scheduling** — requires manual or free-tier cron
- **No cross-region replication** — backups must be manually copied

---

## 11. Summary

**Achievable at zero cost:**
- Manual database dumps via pg_dump
- Manual R2 object downloads via wrangler or clone
- Integrity verification via SHA-256 and pg_restore
- Off-site storage via encrypted external drive or free cloud storage
- Restore testing on disposable free-tier projects

**NOT achievable at zero cost:**
- Automated backups
- Point-in-time recovery
- Cross-region replication
- Automatic retention policies
- Managed backup service

**Critical requirement:** The owner must perform backups manually and test restores quarterly. Without this discipline, the Vault has no recovery path on the Free tier.

**Status:** PLAN PREPARED — not executed, not tested. Requires owner action.