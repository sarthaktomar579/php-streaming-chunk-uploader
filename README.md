# PHP Streaming Chunked ZIP Uploader

Resumable `>1 GB` ZIP upload pipeline built with **React + TypeScript**, **PHP 8.3-FPM + Nginx**, and **MySQL 8.0 (InnoDB)**. Designed around bounded server memory (`memory_limit = 64M`), offset-safe parallel writes across FPM workers, per-chunk integrity verification, and atomic finalization.

```text
React Client (5 MB Blob.slice(), 3 XHR workers, X-Chunk-Sha256)
   │  PUT /api/uploads/{id}/chunks/{index}  (application/octet-stream)
   ▼
Nginx (fastcgi_request_buffering off; client_max_body_size 10M)
   ▼
PHP 8.3-FPM (memory_limit = 64M)
   ├── Per-chunk flock() + fopen('c+b') + fseek($offset) + 64 KB stream copy
   ├── In-flight SHA-256 verification per 64 KB buffer
   ├── MySQL InnoDB state (uploads + chunks)
   └── Finalizer (SELECT ... FOR UPDATE → hash_update_stream → ZipArchive::statIndex)
```

---

## Quick Start

```bash
docker compose up --build -d
```

- **UI:** `http://localhost:5173`
- **API Health:** `http://localhost:8080/api/health`
- **MySQL:** `127.0.0.1:3306` (`uploader_db` / `uploader` / `uploader_secret`)

Run the automated resiliency & concurrency integration suite against the running stack:

```bash
node tests/verify_resiliency.mjs
# or via make:
make test
```

Run orphan storage cleanup (supports `--dry-run`):

```bash
docker compose exec php php /var/www/html/bin/cleanup.php --hours=24 --dry-run
docker compose exec php php /var/www/html/bin/cleanup.php --hours=24
```

---

## Engineering Design

### 1. Memory-Safe Streaming & File Integrity

- **Why `php://input` over `multipart/form-data`:** PHP buffers `multipart/form-data` uploads into temporary `$_FILES` storage before script execution. Sending raw binary chunks (`Content-Type: application/octet-stream`) with `fastcgi_request_buffering off` in Nginx allows `UploadService::streamInputToOffset()` to copy `64 KB` blocks directly from `php://input` to the target `.zip.part` file (`fopen(..., 'c+b')` + `fseek(..., SEEK_SET)` + `fwrite()`). Peak PHP worker memory stays around `2 MB` regardless of archive size (`X-PHP-Peak-Memory` response header).
- **Two-Level Integrity (Per-Chunk + Full Archive):**
  - Each `5 MB` slice is hashed on the client (`X-Chunk-Sha256`) and incrementally hashed by PHP (`hash_init` / `hash_update`) as `64 KB` buffers stream to disk. Mismatches fail with `422 CHUNK_CHECKSUM_MISMATCH` (`retryable: true`) before the chunk is marked `COMPLETED` in MySQL.
  - On completion, `Finalizer::computeStreamingSha256()` hashes the assembled `.zip.part` file via `hash_update_stream()` without loading it into memory.
- **Central Directory Peek:** `Finalizer::peekZipTopLevel()` opens the archive in `ZipArchive::RDONLY` mode and reads `statIndex()` entries directly from the ZIP central directory—aggregating top-level files/folders, item counts, compressed sizes, and uncompressed sizes with zero disk extraction.

### 2. Pause / Resume & Crash Recovery

- **Handshake (`POST /api/uploads/handshake`):** Client computes a deterministic `SHA-256` upload ID from `filename + size + lastModified + head/tail 64 KB`. MySQL returns any previously committed `completedChunks[]`, and `StorageManager::ensurePreallocated()` sparse-sizes the target file with `ftruncate()` under `flock(LOCK_EX)` so parallel workers can seek to disjoint offsets without racing on EOF extension.
- **Pause / Resume:** Pausing aborts active `XMLHttpRequest` slots via `AbortController` and resets in-flight chunks to `PENDING`. Resuming re-handshakes with MySQL so only missing chunks are queued.
- **Page Refresh Survival:** Active session metadata (`uploadId`, `filename`, `totalSize`, `totalChunks`) is stored in `localStorage`. On reload, the UI fetches `GET /api/uploads/{id}` to restore the chunk map and progress bar from MySQL, prompting the user to re-select the local file handle to resume.

### 3. Concurrency, Failures & Edge Cases

- **Double-Finalize Guard:** `Finalizer::tryFinalize()` locks the upload row with `SELECT ... FROM uploads WHERE id = ? FOR UPDATE`. Only the worker that observes `status = 'UPLOADING'` with all chunks `COMPLETED` transitions the row to `PROCESSING` and commits before running SHA-256 and `ZipArchive` inspection.
- **Per-Chunk Locking vs. Global File Lock:** Distinct chunks (`0`, `1`, `2`) stream concurrently to disjoint byte offsets of the preallocated file across separate PHP-FPM processes, while per-chunk `flock()` lock files serialize duplicate retries of the same `chunk_index`.
- **Network Flapping & Exponential Backoff:** Transient `5xx` / `422` / network errors retry up to `3` times (`1s`, `2s`, `4s` + jitter, respecting `Retry-After`), whereas permanent `4xx` errors (`retryable: false`) halt immediately. Toggle **30% Flapping** in the UI to test against simulated `503` responses.
- **Out-of-Order Delivery & Server Crash:** Toggle **Reverse Order** to upload from the last chunk down to `0`, or run `docker compose restart php` mid-upload—MySQL state and offset-based writes allow clean recovery without data loss.

---

## Trade-offs

- **Sampled Client Upload ID:** Fingerprinting head/tail `64 KB` + file metadata starts multi-GB uploads in milliseconds instead of hashing `>1 GB` in JS before the first request. The trade-off is a theoretical collision if two archives share identical name, byte length, `lastModified`, and head/tail `64 KB`; full cryptographic integrity is enforced server-side on completion.
- **Browser File Handle Security:** Browsers cannot retain raw filesystem read access across a full page reload. Progress and chunk state restore automatically from MySQL, while the user re-selects the local file once to resume transfer.
- **Single-Node Volume Storage:** Offset `fseek/fwrite` + `flock()` targets local/volume POSIX storage (`upload_storage`). Scaling horizontally across multiple stateless nodes would require shared POSIX storage (EFS/NFS) or object-store multipart uploads (S3).

---

## Potential Extensions

- Offload `Finalizer::executeFinalization()` to an async worker queue (Redis/RabbitMQ) so final-chunk HTTP responses return immediately for `>10 GB` archives.
- Virtualize the chunk map onto `<canvas>` when rendering `>10,000` slices (`>50 GB` files).
- Add signed upload tokens / per-user storage quotas at the API gateway layer.
