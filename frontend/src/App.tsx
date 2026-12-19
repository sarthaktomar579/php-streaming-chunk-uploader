import { ChangeEvent, DragEvent, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  Cpu,
  FileUp,
  Gauge,
  Pause,
  Play,
  RotateCcw,
  Timer,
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
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <div className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-5">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
              VizExperts Assessment — Resilient Large ZIP Uploader
            </div>
            <h1 className="mt-2.5 text-2xl font-bold tracking-tight text-white">
              Smart Chunked Upload & Streaming PHP Receiver
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              5 MB <code className="text-slate-300">Blob.slice()</code> chunks · Max {MAX_CONCURRENCY} concurrent workers · Exponential backoff · Streaming <code className="text-slate-300">fseek/fwrite</code> + MySQL <code className="text-slate-300">FOR UPDATE</code>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-200 hover:border-slate-600">
              <input
                type="checkbox"
                checked={simulateFlapping}
                onChange={(e) => setSimulateFlapping(e.target.checked)}
                className="accent-amber-500"
              />
              <WifiOff className="h-3.5 w-3.5 text-amber-400" />
              <span>Simulate 30% Flapping</span>
            </label>

            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-200 hover:border-slate-600">
              <input
                type="checkbox"
                checked={reverseOrder}
                onChange={(e) => setReverseOrder(e.target.checked)}
                className="accent-sky-500"
              />
              <ArrowLeftRight className="h-3.5 w-3.5 text-sky-400" />
              <span>Reverse Chunk Order</span>
            </label>
          </div>
        </header>

        {restoredHint && !selectedFile && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-950/30 px-4 py-3 text-sm text-amber-200">
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400" />
              <div>
                <span className="font-semibold">Interrupted session restored from MySQL:</span>{' '}
                <code className="text-amber-100">{restoredHint.filename}</code> ({metrics.completedCount}/
                {restoredHint.totalChunks} chunks uploaded). Re-select the same file to resume right where you left off.
              </div>
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
            >
              Re-select File to Resume
            </button>
          </div>
        )}

        {fatalError && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-sm text-rose-200">
            <strong>Error:</strong> {fatalError}
          </div>
        )}

        {/* File Dropzone + Controls */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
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
            className={`cursor-pointer rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
              isDragging
                ? 'border-sky-400 bg-sky-950/20'
                : 'border-slate-700 bg-slate-950/50 hover:border-slate-500'
            }`}
          >
            <FileUp className="mx-auto h-8 w-8 text-sky-400" />
            <p className="mt-2 text-sm font-medium text-slate-100">
              {selectedFile
                ? `Selected: ${selectedFile.name} (${formatBytes(selectedFile.size)})`
                : serverState
                ? `Restored view: ${serverState.filename} (${formatBytes(serverState.totalSize)})`
                : 'Drop a large ZIP file (>1GB) here, or click to browse'}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {uploadId
                ? `Upload ID: ${uploadId}`
                : 'Deterministic fingerprint handshake ensures instant resume across page refreshes or server restarts'}
            </p>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              {!isUploading ? (
                <button
                  type="button"
                  disabled={!canStart}
                  onClick={() => void startOrResume()}
                  className="inline-flex items-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Play className="h-4 w-4" />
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
                  className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-amber-400"
                >
                  <Pause className="h-4 w-4" />
                  Pause Upload
                </button>
              )}

              {metrics.errorCount > 0 && !isUploading && (
                <button
                  type="button"
                  onClick={() => void retryFailed()}
                  className="inline-flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-sm font-medium text-rose-200 hover:bg-rose-500/20"
                >
                  <RotateCcw className="h-4 w-4" />
                  Retry Failed ({metrics.errorCount})
                </button>
              )}
            </div>

            {serverState && (
              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-400">Server Status:</span>
                <span
                  className={`rounded-full border px-2.5 py-0.5 font-semibold ${
                    isCompleted
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                      : isProcessing
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-300 animate-pulse'
                      : isFailed
                      ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                      : 'border-sky-500/40 bg-sky-500/10 text-sky-300'
                  }`}
                >
                  {serverState.status}
                </span>
              </div>
            )}
          </div>
        </section>

        {/* Global Progress Bar & Live Metrics */}
        {chunks.length > 0 && (
          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
            <div>
              <div className="mb-2 flex items-center justify-between text-sm">
                <span className="font-medium text-slate-200">
                  Global Progress ({formatBytes(metrics.uploadedBytes)} / {formatBytes(metrics.totalBytes)})
                </span>
                <span className="font-mono font-semibold text-sky-300">
                  {metrics.percent.toFixed(1)}%
                </span>
              </div>
              <div className="h-3.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className={`h-full transition-all duration-300 ${
                    isCompleted
                      ? 'bg-emerald-500'
                      : isFailed
                      ? 'bg-rose-500'
                      : 'bg-gradient-to-r from-sky-500 to-cyan-400'
                  }`}
                  style={{ width: `${metrics.percent}%` }}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                <div className="flex items-center gap-1.5 text-xs text-slate-400">
                  <Gauge className="h-3.5 w-3.5 text-sky-400" />
                  Live Speed
                </div>
                <div className="mt-1 font-mono text-lg font-semibold text-white">
                  {formatSpeedMBps(speedBytesPerSec)}
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                <div className="flex items-center gap-1.5 text-xs text-slate-400">
                  <Timer className="h-3.5 w-3.5 text-emerald-400" />
                  Estimated Time (ETA)
                </div>
                <div className="mt-1 font-mono text-lg font-semibold text-white">
                  {isCompleted ? '00:00' : formatEta(metrics.etaSeconds)}
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                <div className="flex items-center gap-1.5 text-xs text-slate-400">
                  <Cpu className="h-3.5 w-3.5 text-cyan-400" />
                  Active Workers
                </div>
                <div className="mt-1 font-mono text-lg font-semibold text-white">
                  {metrics.uploadingCount} / {MAX_CONCURRENCY}
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                <div className="flex items-center gap-1.5 text-xs text-slate-400">
                  <RotateCcw className="h-3.5 w-3.5 text-amber-400" />
                  Backoff Retries
                </div>
                <div className="mt-1 font-mono text-lg font-semibold text-white">
                  {totalRetries}
                </div>
              </div>
            </div>

            {isFailed && serverState?.errorMessage && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3.5 py-2 text-xs text-rose-200">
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

        <div className="grid gap-6 lg:grid-cols-2">
          <RecentUploadsPanel
            uploads={recentUploads}
            activeUploadId={uploadId}
            onRefresh={() => void refreshRecentUploads()}
            onDelete={(id) => void removeRecentUpload(id)}
          />

          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="mb-3 flex items-center gap-2">
              <Activity className="h-4 w-4 text-emerald-400" />
              <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-200">
                Event & Retry Log
              </h2>
            </div>

            {logs.length === 0 ? (
              <p className="text-xs text-slate-400">
                Select a ZIP file to observe handshake, concurrent uploads, retries, and finalization events.
              </p>
            ) : (
              <div className="max-h-64 space-y-1.5 overflow-y-auto font-mono text-[11px]">
                {logs.map((log) => {
                  const color =
                    log.level === 'error'
                      ? 'text-rose-300'
                      : log.level === 'warn'
                      ? 'text-amber-300'
                      : log.level === 'success'
                      ? 'text-emerald-300'
                      : 'text-slate-300';
                  return (
                    <div key={log.id} className="flex gap-2 rounded bg-slate-950/60 px-2.5 py-1.5">
                      <span className="shrink-0 text-slate-500">[{log.timestamp}]</span>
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
