<?php

declare(strict_types=1);

namespace App;

use PDO;

final class UploadService
{
    public static function handshake(array $payload): array
    {
        $uploadId = strtolower(trim((string)($payload['uploadId'] ?? '')));
        $filename = trim((string)($payload['filename'] ?? ''));
        $totalSize = (int)($payload['totalSize'] ?? 0);
        $chunkSize = (int)($payload['chunkSize'] ?? Config::DEFAULT_CHUNK_SIZE);

        StorageManager::assertValidUploadId($uploadId);

        if ($filename === '' || strlen($filename) > 255) {
            throw new HttpException(400, 'INVALID_FILENAME', 'Filename is required and must be <= 255 characters.', false);
        }
        if ($totalSize <= 0) {
            throw new HttpException(400, 'INVALID_TOTAL_SIZE', 'Total file size must be greater than 0.', false);
        }
        if ($chunkSize <= 0 || $chunkSize > 16 * 1024 * 1024) {
            throw new HttpException(400, 'INVALID_CHUNK_SIZE', 'Chunk size must be between 1 byte and 16MB.', false);
        }

        $totalChunks = (int)ceil($totalSize / $chunkSize);
        if (isset($payload['totalChunks']) && (int)$payload['totalChunks'] !== $totalChunks) {
            throw new HttpException(400, 'TOTAL_CHUNKS_MISMATCH', 'totalChunks does not match totalSize / chunkSize.', false);
        }

        Database::transaction(function (PDO $pdo) use ($uploadId, $filename, $totalSize, $chunkSize, $totalChunks): void {
            $stmt = $pdo->prepare('SELECT id, total_size, chunk_size, total_chunks FROM uploads WHERE id = ? FOR UPDATE');
            $stmt->execute([$uploadId]);
            $existing = $stmt->fetch();

            if ($existing !== false) {
                if ((int)$existing['total_size'] !== $totalSize || (int)$existing['chunk_size'] !== $chunkSize) {
                    throw new HttpException(
                        409,
                        'UPLOAD_METADATA_CONFLICT',
                        'Existing upload ID conflicts with file size or chunk size.',
                        false
                    );
                }
                return;
            }

            $insertUpload = $pdo->prepare(
                "INSERT INTO uploads (id, filename, total_size, chunk_size, total_chunks, status)
                 VALUES (?, ?, ?, ?, ?, 'UPLOADING')"
            );
            $insertUpload->execute([$uploadId, $filename, $totalSize, $chunkSize, $totalChunks]);

            // Batch-insert chunk tracking rows so large (>1GB) files initialize rapidly.
            $batchSize = 500;
            for ($start = 0; $start < $totalChunks; $start += $batchSize) {
                $end = min($start + $batchSize, $totalChunks);
                $placeholders = [];
                $params = [];

                for ($i = $start; $i < $end; $i++) {
                    $placeholders[] = "(?, ?, 'PENDING', 0)";
                    $params[] = $uploadId;
                    $params[] = $i;
                }

                $sql = 'INSERT INTO chunks (upload_id, chunk_index, status, size_bytes) VALUES ' . implode(', ', $placeholders);
                $pdo->prepare($sql)->execute($params);
            }
        });

        $current = self::getUploadStatus($uploadId);

        if ($current['status'] !== 'COMPLETED') {
            StorageManager::ensurePreallocated($uploadId, $totalSize);

            // Recover automatically if PHP-FPM crashed mid-finalization earlier.
            if ($current['status'] === 'PROCESSING' && count($current['completedChunks']) === $totalChunks) {
                Finalizer::tryFinalize($uploadId, true);
                $current = self::getUploadStatus($uploadId);
            }
        }

        return $current;
    }

    public static function receiveChunk(
        string $uploadId,
        int $chunkIndex,
        ?float $simulateFailureRate = null,
        ?string $expectedChunkSha256 = null
    ): array {
        StorageManager::assertValidUploadId($uploadId);

        if ($expectedChunkSha256 !== null && $expectedChunkSha256 !== '') {
            $expectedChunkSha256 = strtolower(trim($expectedChunkSha256));
            if (!preg_match('/^[a-f0-9]{64}$/', $expectedChunkSha256)) {
                throw new HttpException(400, 'INVALID_CHUNK_CHECKSUM', 'X-Chunk-Sha256 must be a 64-char hex digest.', false);
            }
        } else {
            $expectedChunkSha256 = null;
        }

        if ($simulateFailureRate !== null && $simulateFailureRate > 0.0) {
            $clampedRate = min(1.0, max(0.0, $simulateFailureRate));
            if ((mt_rand() / mt_getrandmax()) < $clampedRate) {
                throw new HttpException(
                    503,
                    'SIMULATED_NETWORK_FLAPPING',
                    'Simulated transient failure for retry/backoff verification.',
                    true
                );
            }
        }

        $pdo = Database::connection();
        $stmt = $pdo->prepare('SELECT id, total_size, chunk_size, total_chunks, status FROM uploads WHERE id = ?');
        $stmt->execute([$uploadId]);
        $upload = $stmt->fetch();

        if ($upload === false) {
            throw new HttpException(404, 'UPLOAD_NOT_FOUND', 'Upload session does not exist. Perform handshake first.', false);
        }

        $totalSize = (int)$upload['total_size'];
        $chunkSize = (int)$upload['chunk_size'];
        $totalChunks = (int)$upload['total_chunks'];

        if ($chunkIndex < 0 || $chunkIndex >= $totalChunks) {
            throw new HttpException(400, 'INVALID_CHUNK_INDEX', 'Chunk index out of bounds.', false);
        }

        if ($upload['status'] === 'COMPLETED') {
            return [
                'uploadId' => $uploadId,
                'chunkIndex' => $chunkIndex,
                'status' => 'ALREADY_COMPLETED',
                'uploadStatus' => 'COMPLETED',
            ];
        }

        if ($upload['status'] === 'FAILED') {
            throw new HttpException(409, 'UPLOAD_FAILED', 'Upload is in FAILED state; start a new upload.', false);
        }

        // Fast-path idempotency check before touching storage or acquiring file lock.
        if (self::isChunkCompleted($pdo, $uploadId, $chunkIndex)) {
            $finalizeResult = Finalizer::tryFinalize($uploadId);
            return [
                'uploadId' => $uploadId,
                'chunkIndex' => $chunkIndex,
                'status' => 'ALREADY_COMPLETED',
                'uploadStatus' => $finalizeResult['status'] ?? $upload['status'],
            ];
        }

        $expectedLength = ($chunkIndex === $totalChunks - 1)
            ? ($totalSize - ($chunkIndex * $chunkSize))
            : $chunkSize;

        $contentLengthHeader = $_SERVER['CONTENT_LENGTH'] ?? null;
        if ($contentLengthHeader !== null && (int)$contentLengthHeader !== $expectedLength) {
            throw new HttpException(
                400,
                'CHUNK_SIZE_MISMATCH',
                sprintf('Expected %d bytes for chunk %d, got Content-Length %d.', $expectedLength, $chunkIndex, (int)$contentLengthHeader),
                false
            );
        }

        StorageManager::ensurePreallocated($uploadId, $totalSize);

        $lockPath = StorageManager::getChunkLockPath($uploadId, $chunkIndex);
        $lockFp = fopen($lockPath, 'c+b');
        if ($lockFp === false) {
            throw new HttpException(500, 'LOCK_OPEN_FAILED', 'Unable to open per-chunk lock file.', true);
        }

        try {
            if (!flock($lockFp, LOCK_EX)) {
                throw new HttpException(500, 'LOCK_ACQUIRE_FAILED', 'Unable to acquire per-chunk lock.', true);
            }

            // Re-check idempotency inside per-chunk lock in case a parallel retry finished first.
            if (self::isChunkCompleted($pdo, $uploadId, $chunkIndex)) {
                $finalizeResult = Finalizer::tryFinalize($uploadId);
                return [
                    'uploadId' => $uploadId,
                    'chunkIndex' => $chunkIndex,
                    'status' => 'ALREADY_COMPLETED',
                    'uploadStatus' => $finalizeResult['status'] ?? $upload['status'],
                ];
            }

            $offset = $chunkIndex * $chunkSize;
            $streamResult = self::streamInputToOffset(
                StorageManager::getDataFilePath($uploadId),
                $offset,
                $expectedLength,
                $expectedChunkSha256
            );
            $bytesWritten = $streamResult['bytesWritten'];

            $updateChunk = $pdo->prepare(
                "INSERT INTO chunks (upload_id, chunk_index, status, size_bytes, received_at)
                 VALUES (?, ?, 'COMPLETED', ?, NOW())
                 ON DUPLICATE KEY UPDATE
                    status = 'COMPLETED',
                    size_bytes = VALUES(size_bytes),
                    received_at = NOW()"
            );
            $updateChunk->execute([$uploadId, $chunkIndex, $bytesWritten]);
        } finally {
            flock($lockFp, LOCK_UN);
            fclose($lockFp);
        }

        $finalizeResult = Finalizer::tryFinalize($uploadId);
        $finalUpload = self::getUploadStatus($uploadId);

        return [
            'uploadId' => $uploadId,
            'chunkIndex' => $chunkIndex,
            'bytesWritten' => $bytesWritten,
            'chunkSha256' => $streamResult['sha256'],
            'peakMemoryBytes' => memory_get_peak_usage(true),
            'status' => 'COMPLETED',
            'uploadStatus' => $finalizeResult['status'] ?? $finalUpload['status'],
            'upload' => $finalUpload,
        ];
    }

    public static function getUploadStatus(string $uploadId): array
    {
        StorageManager::assertValidUploadId($uploadId);
        $pdo = Database::connection();

        $stmt = $pdo->prepare(
            'SELECT id, filename, total_size, chunk_size, total_chunks, status, final_hash,
                    zip_entries, total_zip_entries, error_message, created_at, updated_at
             FROM uploads
             WHERE id = ?'
        );
        $stmt->execute([$uploadId]);
        $upload = $stmt->fetch();

        if ($upload === false) {
            throw new HttpException(404, 'UPLOAD_NOT_FOUND', 'Upload session not found.', false);
        }

        $chunkStmt = $pdo->prepare(
            "SELECT chunk_index
             FROM chunks
             WHERE upload_id = ? AND status = 'COMPLETED'
             ORDER BY chunk_index ASC"
        );
        $chunkStmt->execute([$uploadId]);
        $completedChunks = array_map('intval', $chunkStmt->fetchAll(PDO::FETCH_COLUMN));

        $zipEntries = null;
        if ($upload['zip_entries'] !== null) {
            $decoded = json_decode((string)$upload['zip_entries'], true);
            $zipEntries = is_array($decoded) ? $decoded : null;
        }

        return [
            'uploadId' => $upload['id'],
            'filename' => $upload['filename'],
            'totalSize' => (int)$upload['total_size'],
            'chunkSize' => (int)$upload['chunk_size'],
            'totalChunks' => (int)$upload['total_chunks'],
            'status' => $upload['status'],
            'completedChunks' => $completedChunks,
            'finalHash' => $upload['final_hash'],
            'zipEntries' => $zipEntries,
            'totalZipEntries' => $upload['total_zip_entries'] !== null ? (int)$upload['total_zip_entries'] : null,
            'errorMessage' => $upload['error_message'],
            'createdAt' => $upload['created_at'],
            'updatedAt' => $upload['updated_at'],
        ];
    }

    public static function listUploads(int $limit = 15): array
    {
        $pdo = Database::connection();
        $stmt = $pdo->prepare(
            'SELECT u.id, u.filename, u.total_size, u.chunk_size, u.total_chunks, u.status,
                    u.final_hash, u.zip_entries, u.total_zip_entries, u.error_message,
                    u.created_at, u.updated_at,
                    (SELECT COUNT(*) FROM chunks c WHERE c.upload_id = u.id AND c.status = "COMPLETED") AS completed_count
             FROM uploads u
             ORDER BY u.updated_at DESC
             LIMIT ?'
        );
        $stmt->bindValue(1, max(1, min(50, $limit)), PDO::PARAM_INT);
        $stmt->execute();

        $rows = $stmt->fetchAll();
        return array_map(static function (array $row): array {
            $zipEntries = null;
            if ($row['zip_entries'] !== null) {
                $decoded = json_decode((string)$row['zip_entries'], true);
                $zipEntries = is_array($decoded) ? $decoded : null;
            }

            return [
                'uploadId' => $row['id'],
                'filename' => $row['filename'],
                'totalSize' => (int)$row['total_size'],
                'chunkSize' => (int)$row['chunk_size'],
                'totalChunks' => (int)$row['total_chunks'],
                'completedCount' => (int)$row['completed_count'],
                'status' => $row['status'],
                'finalHash' => $row['final_hash'],
                'zipEntries' => $zipEntries,
                'totalZipEntries' => $row['total_zip_entries'] !== null ? (int)$row['total_zip_entries'] : null,
                'errorMessage' => $row['error_message'],
                'createdAt' => $row['created_at'],
                'updatedAt' => $row['updated_at'],
            ];
        }, $rows);
    }

    public static function deleteUpload(string $uploadId): void
    {
        StorageManager::assertValidUploadId($uploadId);
        $pdo = Database::connection();

        $stmt = $pdo->prepare('DELETE FROM uploads WHERE id = ?');
        $stmt->execute([$uploadId]);
        StorageManager::deleteUploadFiles($uploadId);
    }

    private static function isChunkCompleted(PDO $pdo, string $uploadId, int $chunkIndex): bool
    {
        $stmt = $pdo->prepare('SELECT status FROM chunks WHERE upload_id = ? AND chunk_index = ?');
        $stmt->execute([$uploadId, $chunkIndex]);
        return $stmt->fetchColumn() === 'COMPLETED';
    }

    /**
     * Stream raw php://input directly to exact byte offset in target file using
     * c+b mode + fseek() + fwrite() while computing an incremental SHA-256
     * digest over each 64KB buffer without loading the chunk or file into RAM.
     *
     * @return array{bytesWritten: int, sha256: string}
     */
    private static function streamInputToOffset(
        string $targetPath,
        int $offset,
        int $expectedLength,
        ?string $expectedSha256 = null
    ): array {
        $in = fopen('php://input', 'rb');
        if ($in === false) {
            throw new HttpException(500, 'INPUT_STREAM_FAILED', 'Unable to open php://input stream.', true);
        }

        $out = fopen($targetPath, 'c+b');
        if ($out === false) {
            fclose($in);
            throw new HttpException(500, 'TARGET_OPEN_FAILED', 'Unable to open target upload file.', true);
        }

        try {
            if (fseek($out, $offset, SEEK_SET) !== 0) {
                throw new HttpException(500, 'FILE_SEEK_FAILED', 'Failed to seek to target byte offset.', true);
            }

            $hashCtx = hash_init('sha256');
            $bytesWritten = 0;

            while ($bytesWritten < $expectedLength) {
                $toRead = min(Config::STREAM_BUFFER_SIZE, $expectedLength - $bytesWritten);
                $buffer = fread($in, $toRead);

                if ($buffer === false) {
                    throw new HttpException(500, 'INPUT_READ_FAILED', 'Error reading incoming chunk stream.', true);
                }
                if ($buffer === '') {
                    break;
                }

                hash_update($hashCtx, $buffer);
                self::writeFully($out, $buffer);
                $bytesWritten += strlen($buffer);
            }

            if ($bytesWritten !== $expectedLength) {
                throw new HttpException(
                    400,
                    'INCOMPLETE_CHUNK_STREAM',
                    sprintf('Stream ended prematurely: expected %d bytes, received %d bytes.', $expectedLength, $bytesWritten),
                    true
                );
            }

            // Ensure no extra trailing bytes exist beyond expected chunk boundary.
            $extra = fread($in, 1);
            if ($extra !== false && $extra !== '') {
                throw new HttpException(400, 'CHUNK_OVERFLOW', 'Incoming chunk stream exceeded expected chunk length.', false);
            }

            $actualSha256 = hash_final($hashCtx);
            if ($expectedSha256 !== null && !hash_equals($expectedSha256, $actualSha256)) {
                throw new HttpException(
                    422,
                    'CHUNK_CHECKSUM_MISMATCH',
                    'Chunk SHA-256 verification failed during streaming write; retry required.',
                    true
                );
            }

            if (!fflush($out)) {
                throw new HttpException(500, 'FILE_FLUSH_FAILED', 'Failed to flush chunk bytes to disk.', true);
            }

            return [
                'bytesWritten' => $bytesWritten,
                'sha256' => $actualSha256,
            ];
        } finally {
            fclose($in);
            fclose($out);
        }
    }

    private static function writeFully($stream, string $data): void
    {
        $total = strlen($data);
        $written = 0;

        while ($written < $total) {
            $chunk = $written === 0 ? $data : substr($data, $written);
            $bytes = fwrite($stream, $chunk);
            if ($bytes === false || $bytes === 0) {
                throw new HttpException(500, 'FILE_WRITE_FAILED', 'Failed to write chunk bytes to target file.', true);
            }
            $written += $bytes;
        }
    }
}
