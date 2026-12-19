import { RefreshCw, Trash2, Database } from 'lucide-react';
import { UploadSummaryItem } from '../types/upload';
import { formatBytes } from '../utils/format';

interface RecentUploadsPanelProps {
  uploads: UploadSummaryItem[];
  activeUploadId: string | null;
  onRefresh: () => void;
  onDelete: (uploadId: string) => void;
}

const BADGE_STYLE: Record<UploadSummaryItem['status'], string> = {
  UPLOADING: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  PROCESSING: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  COMPLETED: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  FAILED: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
};

export function RecentUploadsPanel({
  uploads,
  activeUploadId,
  onRefresh,
  onDelete,
}: RecentUploadsPanelProps) {
  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Database className="h-4 w-4 text-sky-400" />
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-200">
            MySQL Upload Registry
          </h2>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {uploads.length === 0 ? (
        <p className="text-xs text-slate-400">
          No upload sessions recorded in MySQL yet.
        </p>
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
                className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-xs ${
                  isCurrent
                    ? 'border-sky-500/40 bg-sky-950/20'
                    : 'border-slate-800 bg-slate-950/60'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium text-slate-100">{item.filename}</span>
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${BADGE_STYLE[item.status]}`}>
                      {item.status}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                    <span>{formatBytes(item.totalSize)}</span>
                    <span>
                      {item.completedCount}/{item.totalChunks} chunks ({pct}%)
                    </span>
                    <span className="font-mono">ID: {item.uploadId.slice(0, 10)}...</span>
                    {item.finalHash && (
                      <span className="font-mono text-emerald-400">
                        SHA: {item.finalHash.slice(0, 12)}...
                      </span>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onDelete(item.uploadId)}
                  title="Delete upload record and storage artifacts"
                  className="rounded-md border border-slate-700/80 bg-slate-800/80 p-1.5 text-slate-400 hover:border-rose-500/40 hover:text-rose-300"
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
