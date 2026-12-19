/**
 * Compute a deterministic 64-char SHA-256 upload ID for a File without
 * reading the entire archive into browser memory (head/tail 64KB + metadata).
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
  return toHex(digest);
}

/**
 * Compute SHA-256 for a single 5MB slice before transmission so the PHP
 * stream receiver can verify chunk integrity in-flight.
 */
export async function computeBlobSha256(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return toHex(digest);
}

function toHex(digest: ArrayBuffer): string {
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
