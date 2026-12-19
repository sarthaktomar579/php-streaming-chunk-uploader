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
  PENDING: 'bg-slate-800 border-slate-700/80',
  UPLOADING: 'bg-sky-500 border-sky-300 animate-pulse shadow-[0_0_8px_rgba(56,189,248,0.65)]',
  SUCCESS: 'bg-emerald-500 border-emerald-400/70',
  ERROR: 'bg-rose-500 border-rose-300',
};

export function ChunkGrid({
  chunks,
  completedCount,
  uploadingCount,
  pendingCount,
  errorCount,
}: ChunkGridProps) {
  if (chunks.length === 0) return null;

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-200">
            Chunk Status Grid ({chunks.length} chunks)
          </h2>
          <p className="text-xs text-slate-400">
            Real-time distributed state across 5 MB slices (hover any cell for chunk details)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="inline-flex items-center gap-1.5 text-slate-300">
            <span className="h-2.5 w-2.5 rounded-sm bg-slate-700 border border-slate-600" />
            Pending: <strong>{pendingCount}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 text-sky-300">
            <span className="h-2.5 w-2.5 rounded-sm bg-sky-500" />
            Uploading: <strong>{uploadingCount}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 text-emerald-300">
            <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" />
            Success: <strong>{completedCount}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 text-rose-300">
            <span className="h-2.5 w-2.5 rounded-sm bg-rose-500" />
            Error: <strong>{errorCount}</strong>
          </span>
        </div>
      </div>

      <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-800/80 bg-slate-950/70 p-3">
        <div
          className="grid gap-1"
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(14px, 1fr))' }}
        >
          {chunks.map((chunk) => {
            const pct =
              chunk.totalBytes > 0
                ? Math.round((chunk.loadedBytes / chunk.totalBytes) * 100)
                : 0;
            const title = [
              `Chunk #${chunk.index}`,
              `Status: ${chunk.status}`,
              chunk.status === 'UPLOADING' ? `Progress: ${pct}%` : null,
              `Size: ${formatBytes(chunk.totalBytes)}`,
              chunk.attempts > 0 ? `Attempts: ${chunk.attempts}` : null,
              chunk.lastError ? `Error: ${chunk.lastError}` : null,
            ]
              .filter(Boolean)
              .join(' | ');

            return (
              <div
                key={chunk.index}
                title={title}
                className={`h-3.5 w-full rounded-[3px] border transition-colors ${STATUS_CLASS[chunk.status]}`}
              />
            );
          })}
        </div>
      </div>
    </section>
  );
}
