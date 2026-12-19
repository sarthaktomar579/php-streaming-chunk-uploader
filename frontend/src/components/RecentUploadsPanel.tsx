import { RefreshCw, Trash2 } from 'lucide-react';
import { UploadSummaryItem } from '../types/upload';
import { formatBytes } from '../utils/format';

interface RecentUploadsPanelProps {
  uploads: UploadSummaryItem[];
  activeUploadId: string | null;
  onRefresh: () => void;
  onDelete: (uploadId: string) => void;
}

const BADGE_STYLE: Record<UploadSummaryItem['status'], string> = {
  UPLOADING: 'border-sky-800 bg-sky-950/60 text-sky-300',
  PROCESSING: 'border-amber-800 bg-amber-950/60 text-amber-300',
  COMPLETED: 'border-emerald-800 bg-emerald-950/60 text-emerald-300',
  FAILED: 'border-rose-800 bg-rose-950/60 text-rose-300',
};

export function RecentUploadsPanel({
  uploads,
  activeUploadId,
  onRefresh,
  onDelete,
}: RecentUploadsPanelProps) {
  return (
    <section className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
          Server Upload State (MySQL)
        </h2>
        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
        >
          <RefreshCw className="h-3 w-3" />
          Refresh
        </button>
      </div>

      {uploads.length === 0 ? (
        <p className="text-xs text-zinc-500">No uploads persisted in MySQL.</p>
      ) : (
        <div className="space-y-2">
          {uploads.map((item) => {
            const pct =
              item.totalChunks > 0
                ? Math.round((item.completedCount / item.totalChunks) * 100)
                : 0;
            const isCurrent = item.uploadId === activeUploadId;

            return (
              <div
                key={item.uploadId}
                className={`flex items-center justify-between gap-3 rounded border px-3 py-2 text-xs ${
                  isCurrent
                    ? 'border-sky-800/80 bg-sky-950/20'
                    : 'border-zinc-800 bg-zinc-950'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium text-zinc-100">{item.filename}</span>
                    <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${BADGE_STYLE[item.status]}`}>
                      {item.status}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] text-zinc-400">
                    <span>{formatBytes(item.totalSize)}</span>
                    <span>
                      {item.completedCount}/{item.totalChunks} ({pct}%)
                    </span>
                    <span>id:{item.uploadId.slice(0, 10)}</span>
                    {item.finalHash && (
                      <span className="text-emerald-400">sha:{item.finalHash.slice(0, 12)}</span>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onDelete(item.uploadId)}
                  title="Delete upload record and storage artifacts"
                  className="rounded border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 hover:border-rose-800 hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
