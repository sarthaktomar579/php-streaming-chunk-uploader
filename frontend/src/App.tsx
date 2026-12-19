import { ChangeEvent, DragEvent, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  FileUp,
  Pause,
  Play,
  RotateCcw,
  WifiOff,
} from 'lucide-react';
import { ChunkGrid } from './components/ChunkGrid';
import { RecentUploadsPanel } from './components/RecentUploadsPanel';
import { ZipPeekCard } from './components/ZipPeekCard';
import { MAX_CONCURRENCY, useChunkedUploader } from './hooks/useChunkedUploader';
import { formatBytes, formatEta, formatSpeedMBps } from './utils/format';

export function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const {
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
  } = useChunkedUploader();

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void selectFile(file);
    }
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void selectFile(file);
    }
  };

  const isCompleted = serverState?.status === 'COMPLETED';
  const isProcessing = serverState?.status === 'PROCESSING';
  const isFailed = serverState?.status === 'FAILED';
  const canStart = Boolean(selectedFile) && !isHandshaking && !isUploading && !isCompleted && !isProcessing;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <div className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-6">
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-800 pb-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
              Chunked ZIP Upload Pipeline
            </h1>
            <p className="mt-1 font-mono text-xs text-zinc-400">
              5 MB slices · pool={MAX_CONCURRENCY} · per-chunk SHA-256 · streaming fseek/fwrite · InnoDB FOR UPDATE
            </p>
            {serverHealth && (
              <p className="mt-1 font-mono text-[11px] text-zinc-500">
                PHP {serverHealth.phpVersion} · Peak Worker RAM:{' '}
                <span className="text-emerald-400">
                  {formatBytes(peakServerMemoryBytes ?? serverHealth.memoryUsageBytes)}
                </span>{' '}
                / {serverHealth.memoryLimit} limit
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 hover:border-zinc-700">
              <input
                type="checkbox"
                checked={simulateFlapping}
                onChange={(e) => setSimulateFlapping(e.target.checked)}
                className="accent-amber-500"
              />
              <WifiOff className="h-3.5 w-3.5 text-amber-400" />
              <span>30% Flapping</span>
            </label>

            <label className="inline-flex cursor-pointer items-center gap-2 rounded border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 hover:border-zinc-700">
              <input
                type="checkbox"
                checked={reverseOrder}
                onChange={(e) => setReverseOrder(e.target.checked)}
                className="accent-sky-500"
              />
              <ArrowLeftRight className="h-3.5 w-3.5 text-sky-400" />
              <span>Reverse Order</span>
            </label>
          </div>
        </header>

        {restoredHint && !selectedFile && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-800/70 bg-amber-950/25 px-4 py-3 text-xs text-amber-200">
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              <div>
                <span className="font-semibold">Session restored from MySQL:</span>{' '}
                <code className="text-amber-100">{restoredHint.filename}</code> ({metrics.completedCount}/
                {restoredHint.totalChunks} chunks committed). Re-select the local file to resume.
              </div>
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded bg-amber-500 px-3 py-1.5 font-semibold text-zinc-950 hover:bg-amber-400"
            >
              Select File
            </button>
          </div>
        )}

        {fatalError && (
          <div className="rounded-lg border border-rose-800 bg-rose-950/30 px-4 py-3 text-xs text-rose-200">
            <strong>Error:</strong> {fatalError}
          </div>
        )}

        <section className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            onChange={handleFileChange}
            className="hidden"
          />

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`cursor-pointer rounded-lg border border-dashed p-5 text-center transition-colors ${
              isDragging
                ? 'border-sky-500 bg-sky-950/20'
                : 'border-zinc-700 bg-zinc-950 hover:border-zinc-500'
            }`}
          >
            <FileUp className="mx-auto h-6 w-6 text-zinc-400" />
            <p className="mt-2 text-sm font-medium text-zinc-100">
              {selectedFile
                ? `${selectedFile.name} (${formatBytes(selectedFile.size)})`
                : serverState
                ? `Restored: ${serverState.filename} (${formatBytes(serverState.totalSize)})`
                : 'Drop a .zip archive (>1 GB) here or click to select'}
            </p>
            <p className="mt-1 font-mono text-[11px] text-zinc-500">
              {uploadId ? `upload_id=${uploadId}` : 'Deterministic head/tail SHA-256 handshake'}
            </p>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {!isUploading ? (
                <button
                  type="button"
                  disabled={!canStart}
                  onClick={() => void startOrResume()}
                  className="inline-flex items-center gap-1.5 rounded bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Play className="h-3.5 w-3.5" />
                  {isHandshaking
                    ? 'Handshaking...'
                    : isPaused || metrics.completedCount > 0
                    ? 'Resume Upload'
                    : 'Start Upload'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={pause}
                  className="inline-flex items-center gap-1.5 rounded bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
                >
                  <Pause className="h-3.5 w-3.5" />
                  Pause
                </button>
              )}

              {metrics.errorCount > 0 && !isUploading && (
                <button
                  type="button"
                  onClick={() => void retryFailed()}
                  className="inline-flex items-center gap-1.5 rounded border border-rose-800 bg-rose-950/40 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-900/40"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Retry Failed ({metrics.errorCount})
                </button>
              )}
            </div>

            {serverState && (
              <div className="flex items-center gap-2 font-mono text-xs">
                <span className="text-zinc-500">state=</span>
                <span
                  className={`rounded border px-2 py-0.5 font-semibold ${
                    isCompleted
                      ? 'border-emerald-800 bg-emerald-950/60 text-emerald-300'
                      : isProcessing
                      ? 'border-amber-800 bg-amber-950/60 text-amber-300'
                      : isFailed
                      ? 'border-rose-800 bg-rose-950/60 text-rose-300'
                      : 'border-sky-800 bg-sky-950/60 text-sky-300'
                  }`}
                >
                  {serverState.status}
                </span>
              </div>
            )}
          </div>
        </section>

        {chunks.length > 0 && (
          <section className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
            <div>
              <div className="mb-1.5 flex items-center justify-between font-mono text-xs">
                <span className="text-zinc-300">
                  {formatBytes(metrics.uploadedBytes)} / {formatBytes(metrics.totalBytes)}
                </span>
                <span className="font-semibold text-zinc-100">{metrics.percent.toFixed(1)}%</span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded bg-zinc-800">
                <div
                  className={`h-full transition-all duration-200 ${
                    isCompleted
                      ? 'bg-emerald-500'
                      : isFailed
                      ? 'bg-rose-500'
                      : 'bg-sky-500'
                  }`}
                  style={{ width: `${metrics.percent}%` }}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded border border-zinc-800 bg-zinc-950 px-3 py-2">
                <div className="text-[11px] uppercase text-zinc-500">Throughput</div>
                <div className="mt-0.5 font-mono text-base font-semibold text-zinc-100">
                  {formatSpeedMBps(speedBytesPerSec)}
                </div>
              </div>

              <div className="rounded border border-zinc-800 bg-zinc-950 px-3 py-2">
                <div className="text-[11px] uppercase text-zinc-500">ETA</div>
                <div className="mt-0.5 font-mono text-base font-semibold text-zinc-100">
                  {isCompleted ? '00:00' : formatEta(metrics.etaSeconds)}
                </div>
              </div>

              <div className="rounded border border-zinc-800 bg-zinc-950 px-3 py-2">
                <div className="text-[11px] uppercase text-zinc-500">Workers</div>
                <div className="mt-0.5 font-mono text-base font-semibold text-zinc-100">
                  {metrics.uploadingCount} / {MAX_CONCURRENCY}
                </div>
              </div>

              <div className="rounded border border-zinc-800 bg-zinc-950 px-3 py-2">
                <div className="text-[11px] uppercase text-zinc-500">Retries</div>
                <div className="mt-0.5 font-mono text-base font-semibold text-zinc-100">
                  {totalRetries}
                </div>
              </div>
            </div>

            {isFailed && serverState?.errorMessage && (
              <div className="rounded border border-rose-800 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
                <strong>Finalization Error:</strong> {serverState.errorMessage}
              </div>
            )}
          </section>
        )}

        {serverState && <ZipPeekCard serverState={serverState} />}

        <ChunkGrid
          chunks={chunks}
          completedCount={metrics.completedCount}
          uploadingCount={metrics.uploadingCount}
          pendingCount={metrics.pendingCount}
          errorCount={metrics.errorCount}
        />

        <div className="grid gap-5 lg:grid-cols-2">
          <RecentUploadsPanel
            uploads={recentUploads}
            activeUploadId={uploadId}
            onRefresh={() => void refreshRecentUploads()}
            onDelete={(id) => void removeRecentUpload(id)}
          />

          <section className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
            <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-200">
              Worker & Retry Log
            </h2>

            {logs.length === 0 ? (
              <p className="text-xs text-zinc-500">
                Waiting for file selection.
              </p>
            ) : (
              <div className="max-h-64 space-y-1 overflow-y-auto font-mono text-[11px]">
                {logs.map((log) => {
                  const color =
                    log.level === 'error'
                      ? 'text-rose-300'
                      : log.level === 'warn'
                      ? 'text-amber-300'
                      : log.level === 'success'
                      ? 'text-emerald-300'
                      : 'text-zinc-300';
                  return (
                    <div key={log.id} className="flex gap-2 rounded bg-zinc-950 px-2.5 py-1">
                      <span className="shrink-0 text-zinc-600">{log.timestamp}</span>
                      <span className={color}>{log.message}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

export default App;
