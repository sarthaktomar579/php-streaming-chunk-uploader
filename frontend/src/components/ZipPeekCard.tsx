import { useState } from 'react';
import { Check, Copy, File, Folder } from 'lucide-react';
import { UploadStatusResponse, ZipEntryItem } from '../types/upload';
import { formatBytes } from '../utils/format';

interface ZipPeekCardProps {
  serverState: UploadStatusResponse;
}

function normalizeEntry(raw: string | ZipEntryItem): ZipEntryItem {
  if (typeof raw === 'string') {
    return {
      name: raw,
      isDir: raw.endsWith('/'),
      size: 0,
      compressedSize: 0,
      itemCount: raw.endsWith('/') ? 0 : 1,
    };
  }
  return raw;
}

export function ZipPeekCard({ serverState }: ZipPeekCardProps) {
  const [copied, setCopied] = useState(false);

  if (serverState.status !== 'COMPLETED') return null;

  const entries = (serverState.zipEntries ?? []).map(normalizeEntry);

  const handleCopyHash = async () => {
    if (!serverState.finalHash) return;
    await navigator.clipboard.writeText(serverState.finalHash);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <section className="rounded-lg border border-emerald-800/60 bg-emerald-950/15 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
            Finalization & ZIP Central Directory Peek
          </h2>
          <p className="text-xs text-zinc-400">
            Verified via streaming SHA-256 and ZipArchive central directory metadata (no disk extraction)
          </p>
        </div>
        {serverState.totalZipEntries !== null && (
          <span className="rounded border border-emerald-800 bg-emerald-950/60 px-2.5 py-0.5 font-mono text-xs text-emerald-300">
            {serverState.totalZipEntries.toLocaleString()} archive entries
          </span>
        )}
      </div>

      <div className="rounded border border-zinc-800 bg-zinc-950 p-3">
        <div className="mb-1 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
          SHA-256 Digest
        </div>
        <div className="flex items-center justify-between gap-2">
          <code className="break-all font-mono text-xs text-emerald-300">
            {serverState.finalHash}
          </code>
          <button
            type="button"
            onClick={() => void handleCopyHash()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>

      <div>
        <div className="mb-2 text-xs font-medium text-zinc-300">
          Top-Level Entries ({entries.length})
        </div>
        {entries.length === 0 ? (
          <div className="rounded border border-zinc-800 bg-zinc-950 p-3 text-xs text-zinc-500">
            Empty archive (0 top-level entries).
          </div>
        ) : (
          <div className="max-h-60 overflow-y-auto rounded border border-zinc-800 bg-zinc-950">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 border-b border-zinc-800 bg-zinc-900 text-[11px] uppercase text-zinc-400">
                <tr>
                  <th className="px-3 py-2 font-medium">Name</th>
                  <th className="px-3 py-2 font-medium text-right">Items</th>
                  <th className="px-3 py-2 font-medium text-right">Compressed</th>
                  <th className="px-3 py-2 font-medium text-right">Uncompressed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70 font-mono">
                {entries.map((entry) => (
                  <tr key={entry.name} className="hover:bg-zinc-900/50">
                    <td className="flex items-center gap-2 px-3 py-1.5 text-zinc-200">
                      {entry.isDir ? (
                        <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                      ) : (
                        <File className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                      )}
                      <span className="truncate">{entry.name}</span>
                    </td>
                    <td className="px-3 py-1.5 text-right text-zinc-400">
                      {entry.itemCount > 0 ? entry.itemCount.toLocaleString() : '-'}
                    </td>
                    <td className="px-3 py-1.5 text-right text-zinc-400">
                      {entry.compressedSize > 0 ? formatBytes(entry.compressedSize) : '-'}
                    </td>
                    <td className="px-3 py-1.5 text-right text-zinc-300">
                      {entry.size > 0 ? formatBytes(entry.size) : '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
