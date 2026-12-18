<?php

declare(strict_types=1);

namespace App;

final class Config
{
    public const DEFAULT_CHUNK_SIZE = 5 * 1024 * 1024; // 5 MB
    public const STREAM_BUFFER_SIZE = 65536;           // 64 KB read/write buffer
    public const STALE_PROCESSING_SECONDS = 180;

    public static function dbHost(): string
    {
        return getenv('DB_HOST') ?: 'mysql';
    }

    public static function dbPort(): string
    {
        return getenv('DB_PORT') ?: '3306';
    }

    public static function dbName(): string
    {
        return getenv('DB_NAME') ?: 'uploader_db';
    }

    public static function dbUser(): string
    {
        return getenv('DB_USER') ?: 'uploader';
    }

    public static function dbPass(): string
    {
        return getenv('DB_PASS') ?: 'uploader_secret';
    }

    public static function storageDir(): string
    {
        $dir = getenv('UPLOAD_STORAGE_DIR') ?: dirname(__DIR__) . '/storage';
        return rtrim($dir, '/\\');
    }

    public static function cleanupTtlHours(): int
    {
        $hours = (int)(getenv('CLEANUP_TTL_HOURS') ?: 24);
        return max(1, $hours);
    }
}
