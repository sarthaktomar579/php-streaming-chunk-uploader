import { memo } from 'react';
import { ChunkState } from '../types/upload';
import { formatBytes } from '../utils/format';

interface ChunkGridProps {
  chunks: ChunkState[];
  completedCount: number;
  uploadingCount: number;
  pendingCount: number;
  errorCount: number;
}

const STATUS_CLASS: Record<ChunkState['status'], string> = {
  PENDING: 'bg-zinc-800 border-zinc-700/80',
  UPLOADING: 'bg-sky-500 border-sky-400',
  SUCCESS: 'bg-emerald-600 border-emerald-500/80',
  ERROR: 'bg-rose-600 border-rose-400',
};

const ChunkCell = memo(function ChunkCell({
  index,
  status,
  attempts,
  loadedBytes,
  totalBytes,
  lastError,
}: ChunkState) {
  const pct = totalBytes > 0 ? Math.round((loadedBytes / totalBytes) * 100) : 0;
  const title = [
    `Chunk #${index}`,
    status,
    status === 'UPLOADING' ? `${pct}%` : null,
    formatBytes(totalBytes),
    attempts > 0 ? `attempts=${attempts}` : null,
    lastError ? `err=${lastError}` : null,
  ]
    .filter(Boolean)
    .join(' | ');

  return (
    <div
      title={title}
      className={`h-3 w-full rounded-[2px] border transition-colors ${STATUS_CLASS[status]}`}
    />
  );
});

export function ChunkGrid({
  chunks,
  completedCount,
  uploadingCount,
  pendingCount,
  errorCount,
}: ChunkGridProps) {
  if (chunks.length === 0) return null;

  return (
    <section className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
            Chunk Map ({chunks.length} slices)
          </h2>
          <p className="text-xs text-zinc-500">
            5 MB offsets tracked in MySQL; hover any cell for chunk telemetry
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 font-mono text-xs">
          <span className="inline-flex items-center gap-1.5 text-zinc-400">
            <span className="h-2.5 w-2.5 rounded-[2px] border border-zinc-700 bg-zinc-800" />
            Pending {pendingCount}
          </span>
          <span className="inline-flex items-center gap-1.5 text-sky-400">
            <span className="h-2.5 w-2.5 rounded-[2px] bg-sky-500" />
            Uploading {uploadingCount}
          </span>
          <span className="inline-flex items-center gap-1.5 text-emerald-400">
            <span className="h-2.5 w-2.5 rounded-[2px] bg-emerald-600" />
            Success {completedCount}
          </span>
          <span className="inline-flex items-center gap-1.5 text-rose-400">
            <span className="h-2.5 w-2.5 rounded-[2px] bg-rose-600" />
            Error {errorCount}
          </span>
        </div>
      </div>

      <div className="max-h-72 overflow-y-auto rounded border border-zinc-800 bg-zinc-950 p-2.5">
        <div
          className="grid gap-1"
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(12px, 1fr))' }}
        >
          {chunks.map((chunk) => (
            <ChunkCell
              key={chunk.index}
              index={chunk.index}
              status={chunk.status}
              attempts={chunk.attempts}
              loadedBytes={chunk.status === 'UPLOADING' ? chunk.loadedBytes : 0}
              totalBytes={chunk.totalBytes}
              lastError={chunk.lastError}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
