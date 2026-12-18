<?php

declare(strict_types=1);

use App\Config;
use App\Database;
use App\StorageManager;

spl_autoload_register(static function (string $class): void {
    $prefix = 'App\\';
    if (!str_starts_with($class, $prefix)) {
        return;
    }
    $relative = str_replace('\\', '/', substr($class, strlen($prefix)));
    $file = dirname(__DIR__) . '/src/' . $relative . '.php';
    if (is_file($file)) {
        require_once $file;
    }
});

$ttlHours = Config::cleanupTtlHours();
foreach ($argv ?? [] as $arg) {
    if (str_starts_with($arg, '--hours=')) {
        $ttlHours = max(1, (int)substr($arg, 8));
    }
}

$pdo = Database::connection();
StorageManager::ensureDirectories();

$stmt = $pdo->prepare(
    "SELECT id
     FROM uploads
     WHERE status IN ('UPLOADING', 'FAILED')
       AND updated_at < DATE_SUB(NOW(), INTERVAL ? HOUR)"
);
$stmt->bindValue(1, $ttlHours, PDO::PARAM_INT);
$stmt->execute();

$staleIds = $stmt->fetchAll(PDO::FETCH_COLUMN);
$deletedRecords = 0;

foreach ($staleIds as $uploadId) {
    StorageManager::deleteUploadFiles((string)$uploadId);
    $del = $pdo->prepare('DELETE FROM uploads WHERE id = ?');
    $del->execute([$uploadId]);
    $deletedRecords++;
}

// Sweep orphaned .zip.part files on disk that no longer have a DB row.
$storageDir = Config::storageDir();
$cutoff = time() - ($ttlHours * 3600);
$deletedOrphanFiles = 0;

foreach (glob($storageDir . '/*.zip.part') ?: [] as $partFile) {
    $mtime = filemtime($partFile);
    if ($mtime === false || $mtime >= $cutoff) {
        continue;
    }

    $uploadId = basename($partFile, '.zip.part');
    $existsStmt = $pdo->prepare('SELECT 1 FROM uploads WHERE id = ?');
    $existsStmt->execute([$uploadId]);

    if ($existsStmt->fetchColumn() === false) {
        StorageManager::deleteUploadFiles($uploadId);
        $deletedOrphanFiles++;
    }
}

echo sprintf(
    "[%s] Cleanup complete (TTL=%dh): removed %d stale uploads and %d orphan files.\n",
    date('c'),
    $ttlHours,
    $deletedRecords,
    $deletedOrphanFiles
);
