<?php

declare(strict_types=1);

namespace App;

use PDO;
use RuntimeException;
use Throwable;
use ZipArchive;

final class Finalizer
{
    /**
     * Atomically claim finalization using InnoDB SELECT ... FOR UPDATE so
     * concurrent final-chunk PHP-FPM workers never double-finalize.
     */
    public static function tryFinalize(string $uploadId, bool $allowStaleRecovery = false): array
    {
        StorageManager::assertValidUploadId($uploadId);

        $claim = Database::transaction(function (PDO $pdo) use ($uploadId, $allowStaleRecovery): array {
            $stmt = $pdo->prepare(
                'SELECT id, total_size, total_chunks, status, UNIX_TIMESTAMP(updated_at) AS updated_ts
                 FROM uploads
                 WHERE id = ?
                 FOR UPDATE'
            );
            $stmt->execute([$uploadId]);
            $upload = $stmt->fetch();

            if ($upload === false) {
                throw new HttpException(404, 'UPLOAD_NOT_FOUND', 'Upload session not found.', false);
            }

            $status = $upload['status'];
            if ($status === 'COMPLETED') {
                return ['claimed' => false, 'status' => 'COMPLETED'];
            }

            if ($status === 'PROCESSING') {
                $age = time() - (int)$upload['updated_ts'];
                if (!$allowStaleRecovery && $age < Config::STALE_PROCESSING_SECONDS) {
                    return ['claimed' => false, 'status' => 'PROCESSING'];
                }
            }

            if ($status === 'FAILED' && !$allowStaleRecovery) {
                return ['claimed' => false, 'status' => 'FAILED'];
            }

            $countStmt = $pdo->prepare(
                "SELECT COUNT(*) AS completed_count
                 FROM chunks
                 WHERE upload_id = ? AND status = 'COMPLETED'"
            );
            $countStmt->execute([$uploadId]);
            $completedCount = (int)$countStmt->fetchColumn();

            if ($completedCount !== (int)$upload['total_chunks']) {
                return [
                    'claimed' => false,
                    'status' => $status,
                    'completedCount' => $completedCount,
                    'totalChunks' => (int)$upload['total_chunks'],
                ];
            }

            $updateStmt = $pdo->prepare(
                "UPDATE uploads
                 SET status = 'PROCESSING', error_message = NULL, updated_at = NOW()
                 WHERE id = ?"
            );
            $updateStmt->execute([$uploadId]);

            return [
                'claimed' => true,
                'total_size' => (int)$upload['total_size'],
            ];
        });

        if (!$claim['claimed']) {
            return $claim;
        }

        self::executeFinalization($uploadId, (int)$claim['total_size']);
        return ['claimed' => true, 'status' => 'COMPLETED'];
    }

    private static function executeFinalization(string $uploadId, int $expectedSize): void
    {
        $filePath = StorageManager::getDataFilePath($uploadId);
        $pdo = Database::connection();

        try {
            clearstatcache(true, $filePath);
            if (!is_file($filePath)) {
                throw new RuntimeException('Assembled upload file is missing on storage.');
            }

            $actualSize = filesize($filePath);
            if ($actualSize === false || $actualSize !== $expectedSize) {
                throw new RuntimeException(sprintf(
                    'Assembled file size mismatch: expected %d bytes, got %s bytes.',
                    $expectedSize,
                    $actualSize === false ? 'unknown' : (string)$actualSize
                ));
            }

            $finalHash = self::computeStreamingSha256($filePath);
            $zipSummary = self::peekZipTopLevel($filePath);

            $stmt = $pdo->prepare(
                "UPDATE uploads
                 SET status = 'COMPLETED',
                     final_hash = ?,
                     zip_entries = ?,
                     total_zip_entries = ?,
                     error_message = NULL
                 WHERE id = ?"
            );
            $stmt->execute([
                $finalHash,
                json_encode($zipSummary['top_level'], JSON_THROW_ON_ERROR),
                $zipSummary['total_entries'],
                $uploadId,
            ]);

            StorageManager::cleanupChunkLocks($uploadId);
        } catch (Throwable $e) {
            $errStmt = $pdo->prepare(
                "UPDATE uploads
                 SET status = 'FAILED',
                     error_message = ?
                 WHERE id = ?"
            );
            $errStmt->execute([mb_substr($e->getMessage(), 0, 490), $uploadId]);
            throw new HttpException(422, 'FINALIZATION_FAILED', $e->getMessage(), false);
        }
    }

    /**
     * Incrementally hash the assembled file using PHP streams so memory stays O(1).
     */
    private static function computeStreamingSha256(string $filePath): string
    {
        $fp = fopen($filePath, 'rb');
        if ($fp === false) {
            throw new RuntimeException('Failed to open assembled file for SHA-256 hashing.');
        }

        try {
            $ctx = hash_init('sha256');
            $hashedBytes = hash_update_stream($ctx, $fp);
            if ($hashedBytes === false) {
                throw new RuntimeException('Failed while streaming file into SHA-256 context.');
            }
            return hash_final($ctx);
        } finally {
            fclose($fp);
        }
    }

    /**
     * Read only the ZIP central directory using ZipArchive without extracting contents to disk.
     *
     * @return array{top_level: string[], total_entries: int}
     */
    private static function peekZipTopLevel(string $filePath): array
    {
        $zip = new ZipArchive();
        $openResult = $zip->open($filePath, ZipArchive::RDONLY);

        if ($openResult !== true) {
            throw new RuntimeException('Invalid or corrupt ZIP archive (ZipArchive error code: ' . $openResult . ').');
        }

        try {
            $totalEntries = $zip->numFiles;
            $topLevel = [];

            for ($i = 0; $i < $totalEntries; $i++) {
                $name = $zip->getNameIndex($i);
                if ($name === false) {
                    continue;
                }

                $normalized = ltrim(str_replace('\\', '/', $name), '/');
                if ($normalized === '') {
                    continue;
                }

                $slashPos = strpos($normalized, '/');
                $entry = $slashPos === false
                    ? $normalized
                    : substr($normalized, 0, $slashPos + 1);

                if ($entry !== '' && !isset($topLevel[$entry])) {
                    $topLevel[$entry] = true;
                }
            }

            return [
                'top_level' => array_slice(array_keys($topLevel), 0, 500),
                'total_entries' => $totalEntries,
            ];
        } finally {
            $zip->close();
        }
    }
}
