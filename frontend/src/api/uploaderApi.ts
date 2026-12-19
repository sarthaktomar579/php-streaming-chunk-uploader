import {
  ChunkUploadResult,
  HealthStatus,
  UploadStatusResponse,
  UploadSummaryItem,
} from '../types/upload';

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:8080').replace(/\/$/, '');

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryable: boolean;
  public readonly retryAfterSec: number | null;

  constructor(
    message: string,
    status: number,
    code: string,
    retryable: boolean,
    retryAfterSec: number | null = null
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.retryAfterSec = retryAfterSec;
  }
}

async function parseJsonResponse<T>(res: Response): Promise<T> {
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }

  if (!res.ok) {
    const message = typeof body.error === 'string' ? body.error : `HTTP ${res.status}`;
    const code = typeof body.code === 'string' ? body.code : `HTTP_${res.status}`;
    const retryable = typeof body.retryable === 'boolean' ? body.retryable : res.status >= 500;
    const retryAfterRaw = res.headers.get('Retry-After');
    const retryAfterSec = retryAfterRaw ? Number(retryAfterRaw) : null;
    throw new ApiError(
      message,
      res.status,
      code,
      retryable,
      Number.isFinite(retryAfterSec) ? retryAfterSec : null
    );
  }

  return body as T;
}

export async function getHealth(): Promise<HealthStatus> {
  const res = await fetch(`${API_BASE}/api/health`);
  return parseJsonResponse<HealthStatus>(res);
}

export async function handshakeUpload(params: {
  uploadId: string;
  filename: string;
  totalSize: number;
  chunkSize: number;
  totalChunks: number;
}): Promise<UploadStatusResponse> {
  const res = await fetch(`${API_BASE}/api/uploads/handshake`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return parseJsonResponse<UploadStatusResponse>(res);
}

export async function getUploadStatus(uploadId: string): Promise<UploadStatusResponse> {
  const res = await fetch(`${API_BASE}/api/uploads/${uploadId}`);
  return parseJsonResponse<UploadStatusResponse>(res);
}

export async function listUploads(limit = 15): Promise<UploadSummaryItem[]> {
  const res = await fetch(`${API_BASE}/api/uploads?limit=${limit}`);
  const data = await parseJsonResponse<{ uploads: UploadSummaryItem[] }>(res);
  return data.uploads;
}

export async function deleteUpload(uploadId: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/uploads/${uploadId}`, {
    method: 'DELETE',
  });
  await parseJsonResponse<{ deleted: boolean }>(res);
}

export async function triggerFinalize(uploadId: string): Promise<{
  upload: UploadStatusResponse;
}> {
  const res = await fetch(`${API_BASE}/api/uploads/${uploadId}/finalize`, {
    method: 'POST',
  });
  return parseJsonResponse<{ upload: UploadStatusResponse }>(res);
}

export function uploadChunkBinary(params: {
  uploadId: string;
  chunkIndex: number;
  blob: Blob;
  chunkSha256: string;
  simulateFailureRate: number;
  signal: AbortSignal;
  onProgress: (loadedBytes: number) => void;
}): Promise<ChunkUploadResult> {
  const { uploadId, chunkIndex, blob, chunkSha256, simulateFailureRate, signal, onProgress } = params;

  return new Promise<ChunkUploadResult>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Upload aborted', 'AbortError'));
      return;
    }

    const xhr = new XMLHttpRequest();
    const url = `${API_BASE}/api/uploads/${uploadId}/chunks/${chunkIndex}`;
    xhr.open('PUT', url, true);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-Chunk-Sha256', chunkSha256);
    if (simulateFailureRate > 0) {
      xhr.setRequestHeader('X-Simulate-Failure-Rate', String(simulateFailureRate));
    }

    const abortHandler = () => {
      xhr.abort();
    };
    signal.addEventListener('abort', abortHandler, { once: true });

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable) {
        onProgress(evt.loaded);
      }
    };

    xhr.onerror = () => {
      signal.removeEventListener('abort', abortHandler);
      reject(new ApiError('Network connection lost during chunk upload.', 0, 'NETWORK_ERROR', true));
    };

    xhr.onabort = () => {
      signal.removeEventListener('abort', abortHandler);
      reject(new DOMException('Upload aborted', 'AbortError'));
    };

    xhr.onload = () => {
      signal.removeEventListener('abort', abortHandler);
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(xhr.responseText || '{}') as Record<string, unknown>;
      } catch {
        parsed = {};
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        const result = parsed as unknown as ChunkUploadResult;
        const headerPeak = xhr.getResponseHeader('X-PHP-Peak-Memory');
        if (result.peakMemoryBytes === undefined && headerPeak) {
          result.peakMemoryBytes = Number(headerPeak);
        }
        resolve(result);
        return;
      }

      const message = typeof parsed.error === 'string' ? parsed.error : `Chunk upload failed (HTTP ${xhr.status})`;
      const code = typeof parsed.code === 'string' ? parsed.code : `HTTP_${xhr.status}`;
      const retryable = typeof parsed.retryable === 'boolean' ? parsed.retryable : xhr.status >= 500 || xhr.status === 0;
      const retryAfterRaw = xhr.getResponseHeader('Retry-After');
      const retryAfterSec = retryAfterRaw ? Number(retryAfterRaw) : null;
      reject(
        new ApiError(
          message,
          xhr.status,
          code,
          retryable,
          retryAfterSec !== null && Number.isFinite(retryAfterSec) ? retryAfterSec : null
        )
      );
    };

    xhr.send(blob);
  });
}
