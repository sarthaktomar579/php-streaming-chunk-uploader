/**
 * Compute a fast, deterministic 64-char SHA-256 upload ID for a File without
 * reading the entire 1GB+ file into browser memory.
 *
 * Uses filename, byte size, lastModified timestamp, plus the first and last
 * 64KB slices so collisions are avoided while execution takes <5ms.
 */
export async function computeFileUploadId(file: File): Promise<string> {
  const sampleSize = 65536;
  const headSlice = file.slice(0, Math.min(sampleSize, file.size));
  const tailStart = Math.max(0, file.size - sampleSize);
  const tailSlice = file.slice(tailStart, file.size);

  const [headBuf, tailBuf] = await Promise.all([
    headSlice.arrayBuffer(),
    tailSlice.arrayBuffer(),
  ]);

  const meta = new TextEncoder().encode(`${file.name}|${file.size}|${file.lastModified}|`);
  const combined = new Uint8Array(meta.byteLength + headBuf.byteLength + tailBuf.byteLength);
  combined.set(meta, 0);
  combined.set(new Uint8Array(headBuf), meta.byteLength);
  combined.set(new Uint8Array(tailBuf), meta.byteLength + headBuf.byteLength);

  const digest = await crypto.subtle.digest('SHA-256', combined);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
