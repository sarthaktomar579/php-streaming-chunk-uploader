import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const API = (process.env.API_BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const CHUNK_SIZE = 5 * 1024 * 1024; // 5 MB

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Build an uncompressed (STORE) ZIP buffer in memory for deterministic
 * multi-chunk integration testing without external CLI dependencies.
 */
function buildTestZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = entry.data;
    const crc = crc32(dataBuf);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // STORE
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, dataBuf);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    centralParts.push(central);
    offset += local.length + dataBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function main() {
  // 1. Health & memory ceiling check
  const healthRes = await fetch(`${API}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.status, 'ok');
  assert.equal(health.memoryLimit, '64M');
  console.log(`[ok] health: PHP ${health.phpVersion}, mem=${health.memoryUsageBytes}B / ${health.memoryLimit}`);

  // 2. Construct ~11.2 MB multi-entry ZIP (3 chunks)
  const payloadA = crypto.randomBytes(6_000_000);
  const payloadB = crypto.randomBytes(5_200_000);
  const zipBuf = buildTestZip([
    { name: 'manifest.json', data: Buffer.from('{"service":"uploader","v":1}\n') },
    { name: 'docs/notes.txt', data: Buffer.from('resumable streaming verification\n') },
    { name: 'assets/blob_a.bin', data: payloadA },
    { name: 'assets/blob_b.bin', data: payloadB },
  ]);

  const totalSize = zipBuf.length;
  const totalChunks = Math.ceil(totalSize / CHUNK_SIZE);
  assert.equal(totalChunks, 3);

  const expectedFinalHash = sha256(zipBuf);
  const uploadId = sha256(Buffer.from(`verify-${Date.now()}-${totalSize}`));

  // 3. Handshake
  const hsRes = await fetch(`${API}/api/uploads/handshake`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      uploadId,
      filename: 'integration_test.zip',
      totalSize,
      chunkSize: CHUNK_SIZE,
      totalChunks,
    }),
  });
  assert.equal(hsRes.status, 200);
  const hsBody = await hsRes.json();
  assert.equal(hsBody.status, 'UPLOADING');
  assert.deepEqual(hsBody.completedChunks, []);
  console.log(`[ok] handshake initialized (${totalChunks} chunks, ${totalSize} bytes)`);

  const sendChunk = async (idx, { simRate = 0, badSha = false } = {}) => {
    const slice = zipBuf.subarray(idx * CHUNK_SIZE, Math.min((idx + 1) * CHUNK_SIZE, totalSize));
    const headers = {
      'Content-Type': 'application/octet-stream',
      'X-Chunk-Sha256': badSha ? '0'.repeat(64) : sha256(slice),
    };
    if (simRate > 0) headers['X-Simulate-Failure-Rate'] = String(simRate);
    const res = await fetch(`${API}/api/uploads/${uploadId}/chunks/${idx}`, {
      method: 'PUT',
      headers,
      body: slice,
    });
    return {
      status: res.status,
      retryAfter: res.headers.get('Retry-After'),
      peakMem: Number(res.headers.get('X-PHP-Peak-Memory') || 0),
      body: await res.json(),
    };
  };

  // 4. Permanent error classification (out-of-bounds chunk)
  const oob = await fetch(`${API}/api/uploads/${uploadId}/chunks/999`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: Buffer.from('x'),
  });
  assert.equal(oob.status, 400);
  const oobBody = await oob.json();
  assert.equal(oobBody.retryable, false);
  console.log('[ok] permanent 400 error distinguished (retryable=false)');

  // 5. Per-chunk SHA-256 mismatch rejection (retryable=true)
  const badDigest = await sendChunk(0, { badSha: true });
  assert.equal(badDigest.status, 422);
  assert.equal(badDigest.body.code, 'CHUNK_CHECKSUM_MISMATCH');
  assert.equal(badDigest.body.retryable, true);
  console.log('[ok] streaming per-chunk SHA-256 mismatch rejected cleanly (422, retryable=true)');

  // 6. Simulated transient flapping (503 + Retry-After)
  const flap = await sendChunk(0, { simRate: 1.0 });
  assert.equal(flap.status, 503);
  assert.equal(flap.retryAfter, '1');
  assert.equal(flap.body.retryable, true);
  console.log('[ok] simulated 503 flapping returned Retry-After=1, retryable=true');

  // 7. Out-of-order upload: chunk #2 before #0
  const c2 = await sendChunk(2);
  assert.equal(c2.status, 200);
  assert.equal(c2.body.status, 'COMPLETED');
  assert.ok(c2.peakMem > 0 && c2.peakMem < 16 * 1024 * 1024, `Unexpected peak memory: ${c2.peakMem}`);
  console.log(`[ok] out-of-order chunk #2 succeeded (PHP peak mem=${c2.peakMem}B)`);

  // 8. Idempotent duplicate retry of chunk #2
  const c2Dup = await sendChunk(2);
  assert.equal(c2Dup.status, 200);
  assert.equal(c2Dup.body.status, 'ALREADY_COMPLETED');
  console.log('[ok] duplicate chunk #2 handled idempotently');

  // 9. Upload chunk #0 and verify persisted resumable state
  const c0 = await sendChunk(0);
  assert.equal(c0.status, 200);
  const midRes = await fetch(`${API}/api/uploads/${uploadId}`);
  const midBody = await midRes.json();
  assert.deepEqual(midBody.completedChunks, [0, 2]);
  console.log('[ok] MySQL resumable state verified ([0, 2])');

  // 10. Double-Finalize race on final chunk #1
  const [raceA, raceB] = await Promise.all([sendChunk(1), sendChunk(1)]);
  assert.equal(raceA.status, 200);
  assert.equal(raceB.status, 200);
  console.log(`[ok] concurrent double-finalize resolved safely (${raceA.body.status}, ${raceB.body.status})`);

  // 11. Verify final SHA-256 and ZipArchive central directory metadata
  const finalRes = await fetch(`${API}/api/uploads/${uploadId}`);
  const finalBody = await finalRes.json();
  assert.equal(finalBody.status, 'COMPLETED');
  assert.equal(finalBody.finalHash, expectedFinalHash);
  assert.equal(finalBody.totalZipEntries, 4);

  const entryMap = Object.fromEntries(finalBody.zipEntries.map((e) => [e.name, e]));
  assert.equal(entryMap['assets/'].itemCount, 2);
  assert.equal(entryMap['assets/'].size, payloadA.length + payloadB.length);
  assert.equal(entryMap['docs/'].itemCount, 1);
  assert.equal(entryMap['manifest.json'].isDir, false);
  console.log('[ok] final SHA-256 & ZipArchive central directory stat verified');

  // 12. Cleanup test artifact
  const delRes = await fetch(`${API}/api/uploads/${uploadId}`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);
  console.log('[ok] cleanup DELETE verified');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
