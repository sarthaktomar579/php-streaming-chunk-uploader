<?php

declare(strict_types=1);

namespace App;

final class StorageManager
{
    public static function assertValidUploadId(string $uploadId): void
    {
        if (!preg_match('/^[a-f0-9]{64}$/i', $uploadId)) {
            throw new HttpException(400, 'INVALID_UPLOAD_ID', 'Upload ID must be a 64-character hex SHA-256 string.', false);
        }
    }

    public static function ensureDirectories(): void
    {
        $storageDir = Config::storageDir();
        $lockDir = $storageDir . '/locks';

        if (!is_dir($storageDir) && !mkdir($storageDir, 0775, true) && !is_dir($storageDir)) {
            throw new HttpException(500, 'STORAGE_INIT_FAILED', 'Unable to create storage directory.', true);
        }
        if (!is_dir($lockDir) && !mkdir($lockDir, 0775, true) && !is_dir($lockDir)) {
            throw new HttpException(500, 'STORAGE_INIT_FAILED', 'Unable to create lock directory.', true);
        }
    }

    public static function getDataFilePath(string $uploadId): string
    {
        self::assertValidUploadId($uploadId);
        return Config::storageDir() . '/' . strtolower($uploadId) . '.zip.part';
    }

    public static function getChunkLockPath(string $uploadId, int $chunkIndex): string
    {
        self::assertValidUploadId($uploadId);
        return Config::storageDir() . '/locks/' . strtolower($uploadId) . '.' . $chunkIndex . '.lock';
    }

    /**
     * Ensure target file exists and has the expected sparse size so parallel
     * workers can safely seek and write to disjoint byte offsets.
     */
    public static function ensurePreallocated(string $uploadId, int $totalSize): string
    {
        self::ensureDirectories();
        $path = self::getDataFilePath($uploadId);

        $fp = fopen($path, 'c+b');
        if ($fp === false) {
            throw new HttpException(500, 'FILE_OPEN_FAILED', 'Failed to open target file for preallocation.', true);
        }

        try {
            if (!flock($fp, LOCK_EX)) {
                throw new HttpException(500, 'FILE_LOCK_FAILED', 'Failed to acquire file lock during preallocation.', true);
            }

            $stat = fstat($fp);
            $currentSize = $stat !== false ? (int)$stat['size'] : 0;
            if ($currentSize !== $totalSize) {
                if (!ftruncate($fp, $totalSize)) {
                    throw new HttpException(500, 'FILE_TRUNCATE_FAILED', 'Failed to preallocate target file size.', true);
                }
                fflush($fp);
            }
        } finally {
            flock($fp, LOCK_UN);
            fclose($fp);
        }

        return $path;
    }

    public static function cleanupChunkLocks(string $uploadId): void
    {
        self::assertValidUploadId($uploadId);
        $pattern = Config::storageDir() . '/locks/' . strtolower($uploadId) . '.*.lock';
        $files = glob($pattern);
        if ($files === false) {
            return;
        }
        foreach ($files as $lockFile) {
            @unlink($lockFile);
        }
    }

    public static function deleteUploadFiles(string $uploadId): void
    {
        self::cleanupChunkLocks($uploadId);
        $path = self::getDataFilePath($uploadId);
        if (is_file($path)) {
            @unlink($path);
        }
    }
}
