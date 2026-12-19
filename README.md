# Resilient Chunked ZIP Uploader

Fault-tolerant `>1 GB` ZIP uploader using **React + TypeScript**, **PHP 8.3-FPM + Nginx**, and **MySQL 8.0**. Designed to stream `5 MB` chunks directly to disk offsets under a strict `64M` PHP memory cap while surviving retries, out-of-order delivery, page reloads, and worker restarts.

## Run Locally

```bash
docker compose up --build -d
```

- **UI:** `http://localhost:5173`
- **API Health:** `http://localhost:8080/api/health`
- **Resiliency Tests:** `node tests/verify_resiliency.mjs`
- **Orphan Cleanup:** `docker compose exec php php /var/www/html/bin/cleanup.php --hours=24`

---

## 1. File Integrity & Hashing

- **Raw Binary Streaming:** Chunks upload as raw `application/octet-stream` payloads (`PUT`) with `fastcgi_request_buffering off` in Nginx instead of `multipart/form-data`, avoiding PHP's `$_FILES` temp buffering. PHP copies `64 KB` blocks directly from `php://input` to `fopen(..., 'c+b')` using `fseek()` + `fwrite()`, keeping peak worker RAM near `2 MB`.
- **Per-Chunk Checksums:** The client sends `X-Chunk-Sha256` per `5 MB` slice; PHP updates a `hash_init('sha256')` context on the fly as blocks stream to disk and rejects mismatches with `422` (`retryable: true`) before updating MySQL.
- **Final Verification & ZIP Peek:** Once all chunks complete, `Finalizer` acquires an InnoDB row lock (`SELECT ... FOR UPDATE`), streams the assembled file through `hash_update_stream('sha256')`, and reads top-level entries via `ZipArchive::statIndex()` directly from the central directory without extracting the archive.

## 2. Pause / Resume Logic

- **Handshake:** Before uploading, the client computes a fast `SHA-256` upload ID (`filename + size + lastModified + head/tail 64 KB`) and calls `POST /api/uploads/handshake`. MySQL returns any `completedChunks[]`, and PHP sparse-preallocates the target `.zip.part` file via `ftruncate()` under `flock(LOCK_EX)` so concurrent workers write safely to disjoint offsets.
- **Pause & Resume:** Pausing aborts in-flight `XMLHttpRequest` slots via `AbortController` and resets them to `PENDING`. Resuming re-runs the handshake against MySQL so committed chunks are skipped and only missing slices are queued across the `3`-worker pool.
- **Page Refresh Survival:** Active session metadata is persisted in `localStorage`. On reload, `GET /api/uploads/{id}` restores the progress bar and chunk map from MySQL so the user can re-select the local file and continue immediately.

## 3. Known Trade-offs

- **Sampled Upload ID vs. Full Pre-Upload Hash:** Hashing head/tail `64 KB` + metadata avoids stalling the browser for seconds before starting a `>1 GB` upload, trading off a near-zero theoretical collision risk prior to full server-side SHA-256 verification.
- **Re-selecting File After Refresh:** Browsers do not retain disk read handles across page reloads; state and progress restore automatically from MySQL, but the user selects the local file once to resume bytes.
- **Local Volume Storage:** Offset `fseek/fwrite` + per-chunk `flock()` assumes shared POSIX storage (`upload_storage` volume). Multi-node horizontal scaling would require NFS/EFS or S3 multipart uploads.

## 4. Further Enhancements

- Offload final `SHA-256` + `ZipArchive` inspection to an async queue worker (Redis/RabbitMQ) for multi-GB archives.
- Render the chunk map on `<canvas>` for `>10,000` slices (`>50 GB` files).
- Add signed upload tokens and per-user storage quotas.
