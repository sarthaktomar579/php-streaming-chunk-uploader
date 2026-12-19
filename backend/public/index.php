<?php

declare(strict_types=1);

use App\Database;
use App\Finalizer;
use App\HttpException;
use App\StorageManager;
use App\UploadService;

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

$allowedOrigin = getenv('ALLOWED_ORIGIN') ?: '*';
header('Access-Control-Allow-Origin: ' . $allowedOrigin);
header('Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, X-Simulate-Failure-Rate, X-Chunk-Sha256, Content-Length');
header('Access-Control-Expose-Headers: Retry-After, X-PHP-Peak-Memory');
header('Content-Type: application/json; charset=utf-8');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

function sendJson(int $statusCode, array $payload): never
{
    header('X-PHP-Peak-Memory: ' . memory_get_peak_usage(true));
    http_response_code($statusCode);
    echo json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
    exit;
}

function readJsonBody(): array
{
    $raw = file_get_contents('php://input');
    if ($raw === false || trim($raw) === '') {
        return [];
    }
    $decoded = json_decode($raw, true);
    if (!is_array($decoded)) {
        throw new HttpException(400, 'INVALID_JSON', 'Request body must be valid JSON.', false);
    }
    return $decoded;
}

try {
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    $uriPath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
    $path = rtrim($uriPath, '/') ?: '/';

    if ($method === 'GET' && $path === '/api/health') {
        Database::connection()->query('SELECT 1');
        StorageManager::ensureDirectories();
        sendJson(200, [
            'status' => 'ok',
            'phpVersion' => PHP_VERSION,
            'memoryUsageBytes' => memory_get_usage(true),
            'memoryLimit' => ini_get('memory_limit'),
        ]);
    }

    if ($method === 'GET' && $path === '/api/uploads') {
        $limit = isset($_GET['limit']) ? (int)$_GET['limit'] : 15;
        sendJson(200, ['uploads' => UploadService::listUploads($limit)]);
    }

    if ($method === 'POST' && $path === '/api/uploads/handshake') {
        $body = readJsonBody();
        sendJson(200, UploadService::handshake($body));
    }

    if ($method === 'GET' && preg_match('#^/api/uploads/([a-fA-F0-9]{64})$#', $path, $m)) {
        sendJson(200, UploadService::getUploadStatus($m[1]));
    }

    if ($method === 'DELETE' && preg_match('#^/api/uploads/([a-fA-F0-9]{64})$#', $path, $m)) {
        UploadService::deleteUpload($m[1]);
        sendJson(200, ['deleted' => true, 'uploadId' => strtolower($m[1])]);
    }

    if (
        ($method === 'PUT' || $method === 'POST') &&
        preg_match('#^/api/uploads/([a-fA-F0-9]{64})/chunks/(\d+)$#', $path, $m)
    ) {
        $simHeader = $_SERVER['HTTP_X_SIMULATE_FAILURE_RATE'] ?? $_GET['simulate_failure'] ?? null;
        $simulateRate = $simHeader !== null && $simHeader !== '' ? (float)$simHeader : null;
        $chunkSha256 = $_SERVER['HTTP_X_CHUNK_SHA256'] ?? null;
        sendJson(200, UploadService::receiveChunk($m[1], (int)$m[2], $simulateRate, $chunkSha256));
    }

    if ($method === 'POST' && preg_match('#^/api/uploads/([a-fA-F0-9]{64})/finalize$#', $path, $m)) {
        $result = Finalizer::tryFinalize($m[1], true);
        sendJson(200, [
            'finalize' => $result,
            'upload' => UploadService::getUploadStatus($m[1]),
        ]);
    }

    sendJson(404, [
        'error' => 'Route not found.',
        'code' => 'ROUTE_NOT_FOUND',
        'retryable' => false,
    ]);
} catch (HttpException $e) {
    if ($e->statusCode === 503) {
        header('Retry-After: 1');
    }
    sendJson($e->statusCode, [
        'error' => $e->getMessage(),
        'code' => $e->errorCode,
        'retryable' => $e->retryable,
    ]);
} catch (Throwable $e) {
    error_log('[UploaderError] ' . $e->getMessage() . ' in ' . $e->getFile() . ':' . $e->getLine());
    sendJson(500, [
        'error' => 'Internal server error.',
        'code' => 'INTERNAL_SERVER_ERROR',
        'retryable' => true,
    ]);
}
