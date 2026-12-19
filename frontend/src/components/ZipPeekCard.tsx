import { useState } from 'react';
import { Check, Copy, FileArchive, Folder, File, ShieldCheck } from 'lucide-react';
import { UploadStatusResponse } from '../types/upload';

interface ZipPeekCardProps {
  serverState: UploadStatusResponse;
}

export function ZipPeekCard({ serverState }: ZipPeekCardProps) {
  const [copied, setCopied] = useState(false);

  if (serverState.status !== 'COMPLETED') return null;

  const entries = serverState.zipEntries ?? [];

  const handleCopyHash = async () => {
    if (!serverState.finalHash) return;
    await navigator.clipboard.writeText(serverState.finalHash);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <section className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="h-5 w-5 text-emerald-400" />
          <div>
            <h2 className="text-sm font-semibold uppercase tracking-wider text-emerald-200">
              Atomic Finalization & ZIP Central Directory Peek
            </h2>
            <p className="text-xs text-emerald-300/80">
              Stream-hashed with SHA-256 and inspected via ZipArchive without extracting to disk
            </p>
          </div>
        </div>
        {serverState.totalZipEntries !== null && (
          <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
            {serverState.totalZipEntries.toLocaleString()} total entries in archive
          </span>
        )}
      </div>

      <div className="mb-4 rounded-lg border border-slate-800 bg-slate-950/80 p-3">
        <div className="mb-1 text-[11px] font-medium uppercase tracking-wider text-slate-400">
          Assembled File SHA-256 Checksum
        </div>
        <div className="flex items-center justify-between gap-2">
          <code className="break-all font-mono text-xs text-emerald-300">
            {serverState.finalHash}
          </code>
          <button
            type="button"
            onClick={() => void handleCopyHash()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>

      <div>
        <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-slate-300">
          <FileArchive className="h-4 w-4 text-emerald-400" />
          Top-Level ZIP Contents ({entries.length})
        </div>
        {entries.length === 0 ? (
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-400">
            Archive is empty (0 top-level entries).
          </div>
        ) : (
          <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/60 divide-y divide-slate-800/70">
            {entries.map((entry) => {
              const isDir = entry.endsWith('/');
              return (
                <div key={entry} className="flex items-center gap-2.5 px-3 py-2 text-xs">
                  {isDir ? (
                    <Folder className="h-4 w-4 shrink-0 text-amber-400" />
                  ) : (
                    <File className="h-4 w-4 shrink-0 text-sky-400" />
                  )}
                  <span className="truncate font-mono text-slate-200">{entry}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
