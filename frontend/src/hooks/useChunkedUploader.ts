import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  deleteUpload,
  getHealth,
  getUploadStatus,
  handshakeUpload,
  listUploads,
  triggerFinalize,
  uploadChunkBinary,
} from '../api/uploaderApi';
import {
  ActivityLogEntry,
  ChunkState,
  HealthStatus,
  PersistedUploadHint,
  UploadStatusResponse,
  UploadSummaryItem,
} from '../types/upload';
import { computeBlobSha256, computeFileUploadId } from '../utils/fingerprint';

export const CHUNK_SIZE = 5 * 1024 * 1024; // 5 MB
export const MAX_CONCURRENCY = 3;
export const MAX_RETRIES = 3;
const STORAGE_KEY = 'zip_uploader_active_session';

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
  const [serverHealth, setServerHealth] = useState<HealthStatus | null>(null);
  const [peakServerMemoryBytes, setPeakServerMemoryBytes] = useState<number | null>(null);

  const chunksRef = useRef<ChunkState[]>([]);
  const abortControllerRef = useRef<AbortController | null>(null);
  const fileRef = useRef<File | null>(null);
  const uploadIdRef = useRef<string | null>(null);
  const simulateFlappingRef = useRef(false);
  const reverseOrderRef = useRef(false);
  const speedSamplesRef = useRef<Array<{ t: number; bytes: number }>>([]);
  const pollTimerRef = useRef<number | null>(null);
  const rafSyncRef = useRef<number | null>(null);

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

  const syncChunksImmediate = useCallback(() => {
    if (rafSyncRef.current !== null) {
      window.cancelAnimationFrame(rafSyncRef.current);
      rafSyncRef.current = null;
    }
    setChunks([...chunksRef.current]);
  }, []);

  // Batch high-frequency XHR progress updates to one React render per animation frame.
  const scheduleChunksSync = useCallback(() => {
    if (rafSyncRef.current !== null) return;
    rafSyncRef.current = window.requestAnimationFrame(() => {
      rafSyncRef.current = null;
      setChunks([...chunksRef.current]);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (rafSyncRef.current !== null) {
        window.cancelAnimationFrame(rafSyncRef.current);
      }
    };
  }, []);

  const refreshRecentUploads = useCallback(async () => {
    try {
      const [items, health] = await Promise.all([listUploads(12), getHealth()]);
      setRecentUploads(items);
      setServerHealth(health);
      setPeakServerMemoryBytes((prev) =>
        prev === null ? health.memoryUsageBytes : Math.max(prev, health.memoryUsageBytes)
      );
    } catch {
      // Backend might be mid-restart during crash recovery test
    }
  }, []);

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
            addLog('success', `Restored completed session "${status.filename}" from MySQL.`);
          } else {
            setRestoredHint(hint);
            addLog(
              'info',
              `Recovered session "${status.filename}": ${status.completedChunks.length}/${status.totalChunks} chunks persisted.`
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
            addLog('success', `Finalized. SHA-256: ${updated.finalHash?.slice(0, 16)}...`);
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
        addLog('info', `Fingerprinting "${file.name}" (${file.size.toLocaleString()} B)...`);
        const computedId = await computeFileUploadId(file);
        const totalChunks = Math.ceil(file.size / CHUNK_SIZE);

        addLog('info', `Handshake -> ${computedId.slice(0, 12)} (${totalChunks} chunks)`);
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
        syncChunksImmediate();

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
            `Resuming existing session: ${status.completedChunks.length}/${status.totalChunks} chunks already committed.`
          );
        } else if (status.status === 'COMPLETED') {
          addLog('success', `Archive already verified on server (${status.finalHash?.slice(0, 16)}...).`);
        } else {
          addLog('info', `Session ready (${status.totalChunks} × 5 MB slices).`);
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
    [addLog, refreshRecentUploads, syncChunksImmediate]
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
          const chunkSha256 = await computeBlobSha256(blob);

          for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
            if (controller.signal.aborted) {
              chunksRef.current[chunkIndex] = {
                ...chunksRef.current[chunkIndex],
                status: 'PENDING',
                loadedBytes: 0,
              };
              syncChunksImmediate();
              return;
            }

            chunksRef.current[chunkIndex] = {
              ...chunksRef.current[chunkIndex],
              status: 'UPLOADING',
              attempts: attempt + 1,
              loadedBytes: 0,
              lastError: undefined,
            };
            syncChunksImmediate();

            try {
              const result = await uploadChunkBinary({
                uploadId: currentUploadId,
                chunkIndex,
                blob,
                chunkSha256,
                simulateFailureRate: simulateFlappingRef.current ? 0.3 : 0,
                signal: controller.signal,
                onProgress: (loadedBytes) => {
                  if (chunksRef.current[chunkIndex]?.status === 'UPLOADING') {
                    chunksRef.current[chunkIndex] = {
                      ...chunksRef.current[chunkIndex],
                      loadedBytes: Math.min(loadedBytes, blob.size),
                    };
                    scheduleChunksSync();
                  }
                },
              });

              if (typeof result.peakMemoryBytes === 'number' && Number.isFinite(result.peakMemoryBytes)) {
                const peak = result.peakMemoryBytes;
                setPeakServerMemoryBytes((prev) => (prev === null ? peak : Math.max(prev, peak)));
              }

              chunksRef.current[chunkIndex] = {
                ...chunksRef.current[chunkIndex],
                status: 'SUCCESS',
                loadedBytes: blob.size,
                lastError: undefined,
              };
              syncChunksImmediate();

              if (result.upload) {
                setServerState(result.upload);
                if (result.upload.status === 'COMPLETED') {
                  localStorage.removeItem(STORAGE_KEY);
                  addLog(
                    'success',
                    `Finalized on server. SHA-256: ${result.upload.finalHash?.slice(0, 16)}...`
                  );
                }
              }
              break;
            } catch (err) {
              if (err instanceof DOMException && err.name === 'AbortError') {
                chunksRef.current[chunkIndex] = {
                  ...chunksRef.current[chunkIndex],
                  status: 'PENDING',
                  loadedBytes: 0,
                };
                syncChunksImmediate();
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
                syncChunksImmediate();
                addLog(
                  'error',
                  `[w${workerNum}] chunk #${chunkIndex} permanent failure: ${errMsg}`
                );
                break;
              }

              const baseBackoff = 1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
              const serverWait = isApiErr && err.retryAfterSec ? err.retryAfterSec * 1000 : 0;
              const backoffMs = Math.max(baseBackoff, serverWait);

              setTotalRetries((n) => n + 1);
              addLog(
                'warn',
                `[w${workerNum}] chunk #${chunkIndex} failed (${errMsg}); retry ${attempt + 1}/${MAX_RETRIES} in ${(backoffMs / 1000).toFixed(2)}s`
              );

              chunksRef.current[chunkIndex] = {
                ...chunksRef.current[chunkIndex],
                status: 'PENDING',
                loadedBytes: 0,
                lastError: errMsg,
              };
              syncChunksImmediate();

              try {
                await sleepWithAbort(backoffMs, controller.signal);
              } catch {
                return;
              }
            }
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
          // ignore if server is restarting
        }
        void refreshRecentUploads();
      }
    },
    [addLog, refreshRecentUploads, scheduleChunksSync, syncChunksImmediate]
  );

  const startOrResume = useCallback(async () => {
    const file = fileRef.current;
    const currentUploadId = uploadIdRef.current;
    if (!file || !currentUploadId) return;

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
      syncChunksImmediate();

      if (latest.status === 'COMPLETED') {
        localStorage.removeItem(STORAGE_KEY);
        addLog('success', 'Server confirmed upload is already COMPLETED.');
        return;
      }

      const pendingIndices = chunksRef.current
        .filter((c) => c.status !== 'SUCCESS')
        .map((c) => c.index);

      if (pendingIndices.length === 0) {
        addLog('info', 'All chunks already committed; checking finalization...');
        const res = await triggerFinalize(currentUploadId);
        setServerState(res.upload);
        return;
      }

      addLog(
        'info',
        `Dispatching ${Math.min(MAX_CONCURRENCY, pendingIndices.length)} workers for ${pendingIndices.length} pending chunks${reverseOrderRef.current ? ' [reverse]' : ''}.`
      );
      await runWorkers(pendingIndices);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to resume upload';
      setFatalError(msg);
      addLog('error', `Resume error: ${msg}`);
    }
  }, [addLog, runWorkers, syncChunksImmediate]);

  const pause = useCallback(() => {
    abortControllerRef.current?.abort();
    setIsUploading(false);
    setIsPaused(true);
    addLog('warn', 'Paused. Committed chunks remain persisted in MySQL.');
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
    syncChunksImmediate();
    addLog('info', `Re-queueing ${failedIndices.length} failed chunks...`);
    await runWorkers(failedIndices);
  }, [addLog, runWorkers, syncChunksImmediate]);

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
    serverHealth,
    peakServerMemoryBytes,
    selectFile,
    startOrResume,
    pause,
    retryFailed,
    refreshRecentUploads,
    removeRecentUpload,
  };
}
