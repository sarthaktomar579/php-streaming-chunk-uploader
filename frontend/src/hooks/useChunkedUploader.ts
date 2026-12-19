import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  deleteUpload,
  getUploadStatus,
  handshakeUpload,
  listUploads,
  triggerFinalize,
  uploadChunkBinary,
} from '../api/uploaderApi';
import {
  ActivityLogEntry,
  ChunkState,
  PersistedUploadHint,
  UploadStatusResponse,
  UploadSummaryItem,
} from '../types/upload';
import { computeFileUploadId } from '../utils/fingerprint';

export const CHUNK_SIZE = 5 * 1024 * 1024; // 5 MB
export const MAX_CONCURRENCY = 3;
export const MAX_RETRIES = 3;
const STORAGE_KEY = 'vizexperts_active_upload';

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };

    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function buildInitialChunks(
  totalSize: number,
  chunkSize: number,
  totalChunks: number,
  completedSet: Set<number>
): ChunkState[] {
  const result: ChunkState[] = new Array(totalChunks);
  for (let i = 0; i < totalChunks; i++) {
    const start = i * chunkSize;
    const size = Math.min(chunkSize, totalSize - start);
    const done = completedSet.has(i);
    result[i] = {
      index: i,
      status: done ? 'SUCCESS' : 'PENDING',
      attempts: done ? 1 : 0,
      loadedBytes: done ? size : 0,
      totalBytes: size,
    };
  }
  return result;
}

export function useChunkedUploader() {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadId, setUploadId] = useState<string | null>(null);
  const [serverState, setServerState] = useState<UploadStatusResponse | null>(null);
  const [chunks, setChunks] = useState<ChunkState[]>([]);
  const [isHandshaking, setIsHandshaking] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [simulateFlapping, setSimulateFlapping] = useState(false);
  const [reverseOrder, setReverseOrder] = useState(false);
  const [speedBytesPerSec, setSpeedBytesPerSec] = useState(0);
  const [totalRetries, setTotalRetries] = useState(0);
  const [recentUploads, setRecentUploads] = useState<UploadSummaryItem[]>([]);
  const [restoredHint, setRestoredHint] = useState<PersistedUploadHint | null>(null);
  const [logs, setLogs] = useState<ActivityLogEntry[]>([]);
  const [fatalError, setFatalError] = useState<string | null>(null);

  const chunksRef = useRef<ChunkState[]>([]);
  const abortControllerRef = useRef<AbortController | null>(null);
  const fileRef = useRef<File | null>(null);
  const uploadIdRef = useRef<string | null>(null);
  const simulateFlappingRef = useRef(false);
  const reverseOrderRef = useRef(false);
  const speedSamplesRef = useRef<Array<{ t: number; bytes: number }>>([]);
  const pollTimerRef = useRef<number | null>(null);

  simulateFlappingRef.current = simulateFlapping;
  reverseOrderRef.current = reverseOrder;

  const addLog = useCallback((level: ActivityLogEntry['level'], message: string) => {
    const entry: ActivityLogEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toLocaleTimeString(),
      level,
      message,
    };
    setLogs((prev) => [entry, ...prev].slice(0, 80));
  }, []);

  const syncChunksState = useCallback(() => {
    setChunks([...chunksRef.current]);
  }, []);

  const refreshRecentUploads = useCallback(async () => {
    try {
      const items = await listUploads(12);
      setRecentUploads(items);
    } catch {
      // Backend might be restarting during Server Crash simulation; ignore silently
    }
  }, []);

  // Restore interrupted session after browser refresh
  useEffect(() => {
    void refreshRecentUploads();

    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;

    try {
      const hint = JSON.parse(raw) as PersistedUploadHint;
      if (!hint?.uploadId) return;

      void (async () => {
        try {
          const status = await getUploadStatus(hint.uploadId);
          setUploadId(status.uploadId);
          uploadIdRef.current = status.uploadId;
          setServerState(status);
          const completedSet = new Set(status.completedChunks);
          const restoredChunks = buildInitialChunks(
            status.totalSize,
            status.chunkSize,
            status.totalChunks,
            completedSet
          );
          chunksRef.current = restoredChunks;
          setChunks(restoredChunks);

          if (status.status === 'COMPLETED') {
            localStorage.removeItem(STORAGE_KEY);
            setRestoredHint(null);
            addLog('success', `Restored completed upload "${status.filename}" from server.`);
          } else {
            setRestoredHint(hint);
            addLog(
              'info',
              `Page refresh recovery: "${status.filename}" has ${status.completedChunks.length}/${status.totalChunks} chunks saved in MySQL.`
            );
          }
        } catch {
          localStorage.removeItem(STORAGE_KEY);
        }
      })();
    } catch {
      localStorage.removeItem(STORAGE_KEY);
    }
  }, [addLog, refreshRecentUploads]);

  // Poll server if finalization is in PROCESSING state
  useEffect(() => {
    if (serverState?.status !== 'PROCESSING' || !uploadId) {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }

    pollTimerRef.current = window.setInterval(() => {
      void (async () => {
        try {
          const updated = await getUploadStatus(uploadId);
          setServerState(updated);
          if (updated.status === 'COMPLETED') {
            localStorage.removeItem(STORAGE_KEY);
            addLog('success', `Finalization complete! SHA-256: ${updated.finalHash?.slice(0, 16)}...`);
            void refreshRecentUploads();
          } else if (updated.status === 'FAILED') {
            addLog('error', `Finalization failed: ${updated.errorMessage ?? 'Unknown error'}`);
            void refreshRecentUploads();
          }
        } catch {
          // ignore transient poll failure
        }
      })();
    }, 1500);

    return () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [serverState?.status, uploadId, addLog, refreshRecentUploads]);

  // Rolling throughput (MB/s) sampler
  useEffect(() => {
    if (!isUploading) {
      setSpeedBytesPerSec(0);
      speedSamplesRef.current = [];
      return;
    }

    const interval = window.setInterval(() => {
      const now = performance.now();
      const uploadedBytes = chunksRef.current.reduce((acc, c) => {
        if (c.status === 'SUCCESS') return acc + c.totalBytes;
        if (c.status === 'UPLOADING') return acc + c.loadedBytes;
        return acc;
      }, 0);

      const samples = speedSamplesRef.current;
      samples.push({ t: now, bytes: uploadedBytes });
      const cutoff = now - 4000;
      while (samples.length > 2 && samples[0].t < cutoff) {
        samples.shift();
      }

      if (samples.length >= 2) {
        const first = samples[0];
        const last = samples[samples.length - 1];
        const dt = (last.t - first.t) / 1000;
        const db = Math.max(0, last.bytes - first.bytes);
        setSpeedBytesPerSec(dt > 0.1 ? db / dt : 0);
      }
    }, 400);

    return () => window.clearInterval(interval);
  }, [isUploading]);

  const selectFile = useCallback(
    async (file: File) => {
      abortControllerRef.current?.abort();
      setIsUploading(false);
      setIsPaused(false);
      setFatalError(null);
      setIsHandshaking(true);
      setSelectedFile(file);
      fileRef.current = file;

      try {
        addLog('info', `Computing fingerprint for "${file.name}" (${file.size.toLocaleString()} bytes)...`);
        const computedId = await computeFileUploadId(file);
        const totalChunks = Math.ceil(file.size / CHUNK_SIZE);

        addLog('info', `Performing handshake with backend (ID: ${computedId.slice(0, 12)}...)`);
        const status = await handshakeUpload({
          uploadId: computedId,
          filename: file.name,
          totalSize: file.size,
          chunkSize: CHUNK_SIZE,
          totalChunks,
        });

        setUploadId(status.uploadId);
        uploadIdRef.current = status.uploadId;
        setServerState(status);
        setRestoredHint(null);

        const completedSet = new Set(status.completedChunks);
        const initialChunks = buildInitialChunks(
          status.totalSize,
          status.chunkSize,
          status.totalChunks,
          completedSet
        );
        chunksRef.current = initialChunks;
        setChunks(initialChunks);

        if (status.status !== 'COMPLETED') {
          const hint: PersistedUploadHint = {
            uploadId: status.uploadId,
            filename: status.filename,
            totalSize: status.totalSize,
            totalChunks: status.totalChunks,
          };
          localStorage.setItem(STORAGE_KEY, JSON.stringify(hint));
        } else {
          localStorage.removeItem(STORAGE_KEY);
        }

        if (status.completedChunks.length > 0 && status.status !== 'COMPLETED') {
          addLog(
            'success',
            `Resumable session matched! ${status.completedChunks.length}/${status.totalChunks} chunks already on server.`
          );
        } else if (status.status === 'COMPLETED') {
          addLog('success', `File already uploaded and verified (SHA-256: ${status.finalHash?.slice(0, 16)}...).`);
        } else {
          addLog('info', `Initialized ${status.totalChunks} chunks (${CHUNK_SIZE / (1024 * 1024)} MB each).`);
        }

        void refreshRecentUploads();
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Handshake failed';
        setFatalError(msg);
        addLog('error', `Handshake error: ${msg}`);
      } finally {
        setIsHandshaking(false);
      }
    },
    [addLog, refreshRecentUploads]
  );

  const runWorkers = useCallback(
    async (targetIndices: number[]) => {
      const file = fileRef.current;
      const currentUploadId = uploadIdRef.current;
      if (!file || !currentUploadId) return;

      const controller = new AbortController();
      abortControllerRef.current = controller;

      setIsUploading(true);
      setIsPaused(false);
      setFatalError(null);

      const queue = reverseOrderRef.current ? [...targetIndices].reverse() : [...targetIndices];
      let queueCursor = 0;

      const worker = async (workerNum: number) => {
        while (!controller.signal.aborted) {
          const nextPos = queueCursor++;
          if (nextPos >= queue.length) {
            return;
          }

          const chunkIndex = queue[nextPos];
          const chunkMeta = chunksRef.current[chunkIndex];
          if (!chunkMeta || chunkMeta.status === 'SUCCESS') {
            continue;
          }

          const start = chunkIndex * CHUNK_SIZE;
          const end = Math.min(start + CHUNK_SIZE, file.size);
          const blob = file.slice(start, end);

          let succeeded = false;
          for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
            if (controller.signal.aborted) {
              chunksRef.current[chunkIndex] = {
                ...chunksRef.current[chunkIndex],
                status: 'PENDING',
                loadedBytes: 0,
              };
              syncChunksState();
              return;
            }

            chunksRef.current[chunkIndex] = {
              ...chunksRef.current[chunkIndex],
              status: 'UPLOADING',
              attempts: attempt + 1,
              loadedBytes: 0,
              lastError: undefined,
            };
            syncChunksState();

            try {
              const result = await uploadChunkBinary({
                uploadId: currentUploadId,
                chunkIndex,
                blob,
                simulateFailureRate: simulateFlappingRef.current ? 0.3 : 0,
                signal: controller.signal,
                onProgress: (loadedBytes) => {
                  if (chunksRef.current[chunkIndex]?.status === 'UPLOADING') {
                    chunksRef.current[chunkIndex] = {
                      ...chunksRef.current[chunkIndex],
                      loadedBytes: Math.min(loadedBytes, blob.size),
                    };
                    syncChunksState();
                  }
                },
              });

              chunksRef.current[chunkIndex] = {
                ...chunksRef.current[chunkIndex],
                status: 'SUCCESS',
                loadedBytes: blob.size,
                lastError: undefined,
              };
              syncChunksState();

              if (result.upload) {
                setServerState(result.upload);
                if (result.upload.status === 'COMPLETED') {
                  localStorage.removeItem(STORAGE_KEY);
                  addLog(
                    'success',
                    `Upload completed & finalized! SHA-256: ${result.upload.finalHash?.slice(0, 16)}...`
                  );
                }
              }

              succeeded = true;
              break;
            } catch (err) {
              if (err instanceof DOMException && err.name === 'AbortError') {
                chunksRef.current[chunkIndex] = {
                  ...chunksRef.current[chunkIndex],
                  status: 'PENDING',
                  loadedBytes: 0,
                };
                syncChunksState();
                return;
              }

              const isApiErr = err instanceof ApiError;
              const retryable = isApiErr ? err.retryable : true;
              const errMsg = err instanceof Error ? err.message : 'Unknown error';

              if (!retryable || attempt >= MAX_RETRIES) {
                chunksRef.current[chunkIndex] = {
                  ...chunksRef.current[chunkIndex],
                  status: 'ERROR',
                  loadedBytes: 0,
                  lastError: errMsg,
                };
                syncChunksState();
                addLog(
                  'error',
                  `[Worker ${workerNum}] Chunk #${chunkIndex} failed permanently: ${errMsg}`
                );
                break;
              }

              const backoffMs = 1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
              setTotalRetries((n) => n + 1);
              addLog(
                'warn',
                `[Worker ${workerNum}] Chunk #${chunkIndex} transient failure (${errMsg}). Retry ${attempt + 1}/${MAX_RETRIES} in ${(backoffMs / 1000).toFixed(2)}s`
              );

              chunksRef.current[chunkIndex] = {
                ...chunksRef.current[chunkIndex],
                status: 'PENDING',
                loadedBytes: 0,
                lastError: errMsg,
              };
              syncChunksState();

              try {
                await sleepWithAbort(backoffMs, controller.signal);
              } catch {
                return;
              }
            }
          }

          if (!succeeded && controller.signal.aborted) {
            return;
          }
        }
      };

      const workerCount = Math.min(MAX_CONCURRENCY, queue.length);
      await Promise.all(Array.from({ length: workerCount }, (_, idx) => worker(idx + 1)));

      if (!controller.signal.aborted) {
        setIsUploading(false);
        try {
          const latest = await getUploadStatus(currentUploadId);
          setServerState(latest);
          if (latest.status === 'COMPLETED') {
            localStorage.removeItem(STORAGE_KEY);
          }
        } catch {
          // ignore if server is unreachable
        }
        void refreshRecentUploads();
      }
    },
    [addLog, refreshRecentUploads, syncChunksState]
  );

  const startOrResume = useCallback(async () => {
    const file = fileRef.current;
    const currentUploadId = uploadIdRef.current;
    if (!file || !currentUploadId) return;

    // Re-handshake before resuming so server restarts/crashes sync cleanly
    try {
      const latest = await handshakeUpload({
        uploadId: currentUploadId,
        filename: file.name,
        totalSize: file.size,
        chunkSize: CHUNK_SIZE,
        totalChunks: Math.ceil(file.size / CHUNK_SIZE),
      });
      setServerState(latest);

      const completedSet = new Set(latest.completedChunks);
      chunksRef.current = chunksRef.current.map((c) => {
        if (completedSet.has(c.index)) {
          return { ...c, status: 'SUCCESS', loadedBytes: c.totalBytes, lastError: undefined };
        }
        return { ...c, status: 'PENDING', loadedBytes: 0, lastError: undefined };
      });
      syncChunksState();

      if (latest.status === 'COMPLETED') {
        localStorage.removeItem(STORAGE_KEY);
        addLog('success', 'Server reports upload is already COMPLETED.');
        return;
      }

      const pendingIndices = chunksRef.current
        .filter((c) => c.status !== 'SUCCESS')
        .map((c) => c.index);

      if (pendingIndices.length === 0) {
        addLog('info', 'All chunks present on server; triggering finalization check...');
        const res = await triggerFinalize(currentUploadId);
        setServerState(res.upload);
        return;
      }

      addLog(
        'info',
        `Starting ${Math.min(MAX_CONCURRENCY, pendingIndices.length)} concurrent workers for ${pendingIndices.length} remaining chunks${reverseOrderRef.current ? ' (reverse order)' : ''}.`
      );
      await runWorkers(pendingIndices);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to resume upload';
      setFatalError(msg);
      addLog('error', `Resume failed: ${msg}`);
    }
  }, [addLog, runWorkers, syncChunksState]);

  const pause = useCallback(() => {
    abortControllerRef.current?.abort();
    setIsUploading(false);
    setIsPaused(true);
    addLog('warn', 'Upload paused by user. Remaining chunks preserved on server.');
  }, [addLog]);

  const retryFailed = useCallback(async () => {
    const failedIndices = chunksRef.current
      .filter((c) => c.status === 'ERROR')
      .map((c) => c.index);

    if (failedIndices.length === 0) return;

    failedIndices.forEach((idx) => {
      chunksRef.current[idx] = {
        ...chunksRef.current[idx],
        status: 'PENDING',
        loadedBytes: 0,
        lastError: undefined,
      };
    });
    syncChunksState();
    addLog('info', `Retrying ${failedIndices.length} failed chunks...`);
    await runWorkers(failedIndices);
  }, [addLog, runWorkers, syncChunksState]);

  const removeRecentUpload = useCallback(
    async (id: string) => {
      await deleteUpload(id);
      if (uploadIdRef.current === id) {
        localStorage.removeItem(STORAGE_KEY);
      }
      void refreshRecentUploads();
    },
    [refreshRecentUploads]
  );

  const metrics = useMemo(() => {
    const totalBytes = chunks.reduce((acc, c) => acc + c.totalBytes, 0);
    const uploadedBytes = chunks.reduce((acc, c) => {
      if (c.status === 'SUCCESS') return acc + c.totalBytes;
      if (c.status === 'UPLOADING') return acc + c.loadedBytes;
      return acc;
    }, 0);

    const completedCount = chunks.filter((c) => c.status === 'SUCCESS').length;
    const uploadingCount = chunks.filter((c) => c.status === 'UPLOADING').length;
    const errorCount = chunks.filter((c) => c.status === 'ERROR').length;
    const pendingCount = chunks.length - completedCount - uploadingCount - errorCount;

    const percent = totalBytes > 0 ? Math.min(100, (uploadedBytes / totalBytes) * 100) : 0;
    const remainingBytes = Math.max(0, totalBytes - uploadedBytes);
    const etaSeconds =
      isUploading && speedBytesPerSec > 1024 ? remainingBytes / speedBytesPerSec : null;

    return {
      totalBytes,
      uploadedBytes,
      percent,
      completedCount,
      uploadingCount,
      errorCount,
      pendingCount,
      etaSeconds,
    };
  }, [chunks, isUploading, speedBytesPerSec]);

  return {
    selectedFile,
    uploadId,
    serverState,
    chunks,
    metrics,
    isHandshaking,
    isUploading,
    isPaused,
    simulateFlapping,
    setSimulateFlapping,
    reverseOrder,
    setReverseOrder,
    speedBytesPerSec,
    totalRetries,
    recentUploads,
    restoredHint,
    logs,
    fatalError,
    selectFile,
    startOrResume,
    pause,
    retryFailed,
    refreshRecentUploads,
    removeRecentUpload,
  };
}
