# VizExperts — Resilient Large ZIP Uploader

A fault-tolerant, memory-efficient chunked upload system built with **React + TypeScript (Vite + Tailwind CSS)**, **PHP 8.3 (PHP-FPM + Nginx)**, and **MySQL 8.0 (InnoDB)**. Designed to upload `>1 GB` ZIP archives in `5 MB` slices while surviving network flapping, out-of-order delivery, concurrent workers, browser refreshes, and PHP-FPM container restarts without buffering the file in RAM.

---

## Architecture Overview

```text
React Smart Uploader (Max 3 concurrent XHR workers, 5MB Blob.slice())
   │  PUT /api/uploads/{id}/chunks/{index}  (raw application/octet-stream)
   ▼
Nginx (fastcgi_request_buffering off; client_max_body_size 10M)
   ▼
PHP 8.3-FPM Pool (memory_limit = 64M)
   ├─ Per-chunk flock() + fopen('c+b') + fseek($offset) + 64KB stream copy
   ├─ MySQL InnoDB (uploads + chunks source of truth)
   └─ Atomic Finalizer (SELECT ... FOR UPDATE → hash_update_stream → ZipArchive peek)
```

---

## Quick Start (Docker Compose)

```bash
docker compose up --build
```

- **Frontend UI:** http://localhost:5173
- **Backend API (Nginx + PHP-FPM):** http://localhost:8080/api/health
- **MySQL 8.0:** `localhost:3306` (`uploader_db` / `uploader` / `uploader_secret`)

To run the orphan cleanup CLI manually:
```bash
docker compose exec php php /var/www/html/bin/cleanup.php --hours=24
```

---

## 1. File Integrity & Streaming I/O (Hashing & Memory Management)

- **Raw Binary Streaming (`php://input`):** Chunks are transmitted as raw `application/octet-stream` payloads over `PUT` instead of `multipart/form-data`. Nginx sets `fastcgi_request_buffering off`, and PHP reads `php://input` in `64 KB` blocks (`fread` -> `fwrite`) directly into the target `.zip.part` file opened in `'c+b'` mode at byte offset `chunk_index * chunk_size` (`fseek(..., SEEK_SET)`). PHP runs with `memory_limit = 64M` to prove neither the 1 GB+ file nor the 5 MB chunk is ever buffered in memory.
- **Deterministic Upload Fingerprinting:** Before uploading, the frontend computes a fast `SHA-256` fingerprint using `filename + totalSize + lastModified + first 64KB + last 64KB` via Web Crypto (`crypto.subtle.digest`). This avoids reading an entire 1 GB+ file in browser memory just to start the upload.
- **Streaming Final SHA-256:** Once all chunks are recorded `COMPLETED`, `Finalizer::computeStreamingSha256()` uses PHP's incremental hashing API (`hash_init('sha256')` + `hash_update_stream($ctx, $fp)` + `hash_final($ctx)`), hashing the assembled archive in O(1) memory.
- **Central Directory "Peek":** `Finalizer::peekZipTopLevel()` opens the assembled file with `ZipArchive::open($path, ZipArchive::RDONLY)` and iterates `$zip->getNameIndex($i)` to extract unique top-level filenames/directories directly from the ZIP central directory without extracting any archive data to disk.

---

## 2. Pause / Resume & Crash Recovery Logic

- **Handshake Protocol (`POST /api/uploads/handshake`):** Before dispatching any chunk, the frontend sends the deterministic `uploadId`, `filename`, `totalSize`, and `chunkSize`. MySQL returns the upload's current `status` and `completedChunks[]`. On handshake, `StorageManager::ensurePreallocated()` creates/extends the sparse target file via `ftruncate()` under an exclusive `flock()`, enabling safe parallel offset writes.
- **Pause & Resume:** Clicking **Pause** invokes `AbortController.abort()` on all active `XMLHttpRequest` workers, immediately resetting in-flight chunks back to `PENDING`. Clicking **Resume** re-runs the handshake against MySQL so any chunks committed before pausing (or before a server crash) are skipped and only missing chunks are queued.
- **Browser Refresh Survival:** The active upload metadata (`uploadId`, `filename`, `totalSize`, `totalChunks`) is saved in `localStorage`. On page reload, the frontend queries `GET /api/uploads/{id}` to restore the exact progress bar and Chunk Status Grid from MySQL, prompting the user to re-select the file handle to resume immediately.

---

## 3. How the Bonus Cases Are Handled

1. **The "Double-Finalize" Race:** When the final chunk finishes, `Finalizer::tryFinalize()` runs an InnoDB transaction using `SELECT ... FROM uploads WHERE id = ? FOR UPDATE`. Only the single worker that observes `status = 'UPLOADING'` (with all chunks `COMPLETED`) transitions the row to `PROCESSING` and commits; any concurrent worker sees `PROCESSING` or `COMPLETED` and exits cleanly without re-hashing.
2. **Network Flapping (30% Failure Rate):** Toggle **"Simulate 30% Flapping"** in the UI (sends `X-Simulate-Failure-Rate: 0.3`). The backend returns `503` with `{ "retryable": true }`. The frontend retries up to **3 times** with exponential backoff (`1s`, `2s`, `4s` + jitter), while permanent `4xx` errors (`retryable: false`) fail immediately without retrying.
3. **Out-of-Order Delivery:** Toggle **"Reverse Chunk Order"** to upload from the last chunk down to chunk `0`. Because the file is preallocated via `ftruncate` and each chunk writes via `fseek($fp, $chunkIndex * $chunkSize)`, out-of-order chunks assemble identically.
4. **The Server Crash:** Run `docker compose restart php` mid-upload. All chunk states live in MySQL and partial bytes are flushed to disk per chunk; clicking Resume (or refreshing and re-selecting the file) re-handshakes and continues seamlessly. If a crash occurred during `PROCESSING`, stale recovery re-claims finalization cleanly.

---

## 4. Known Trade-offs

- **Sampled Client Fingerprint vs. Full-File Client SHA-256:** Hashing only `filename + size + lastModified + head/tail 64 KB` on the client makes startup instantaneous (`<5 ms`) for multi-GB files, at the theoretical trade-off that two files with identical name, size, timestamp, and head/tail bytes would collide; full cryptographic integrity is still verified server-side via streaming `SHA-256` upon completion.
- **Browser File Handle on Page Refresh:** For security reasons, standard browser APIs cannot retain disk read access across a full page reload. After refreshing, the UI restores exact progress from MySQL automatically, and the user re-selects the local file once to resume uploading remaining chunks.
- **Local Filesystem Storage:** Chunks write directly to a Docker volume (`upload_storage`). This works across multiple local PHP-FPM worker processes (`flock()` + `fseek()`), whereas horizontally scaled multi-host PHP pods would require shared POSIX storage (NFS/EFS) or object-storage multipart uploads (e.g., S3).
- **Per-Chunk Checksums:** Integrity is validated by exact expected byte count per chunk and full-file `SHA-256` on finalization rather than per-chunk CRC32/SHA-256 headers.

---

## 5. Further Enhancements

- **Per-Chunk SHA-256 Verification:** Send an `X-Chunk-Sha256` header from the client and verify each 5 MB slice as it streams in PHP so corrupt transit bytes are caught immediately instead of at finalization.
- **Web Worker / Off-Thread Hashing:** Move client fingerprinting or optional full-file client hashing into a Web Worker so the main UI thread stays at 60 fps.
- **Async Background Finalization Queue:** Offload `Finalizer::executeFinalization()` to a dedicated queue worker (Redis/RabbitMQ) so HTTP responses for the last chunk return immediately while `SHA-256` and `ZipArchive` inspect multi-GB files asynchronously.
- **Virtualized Chunk Grid:** For files exceeding `10,000+` chunks (`>50 GB`), replace individual DOM cells with a virtualized canvas/grid so rendering stays instant.
- **Authentication & Rate Limiting:** Add signed upload tokens and per-user quotas before exposing to untrusted traffic.
