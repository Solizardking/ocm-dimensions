#!/usr/bin/env node
'use strict';

// OCM-C/1: bounded, streaming lossless transport for arbitrary binary data.
// No model execution, network calls, publishing, or wallet access.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { constants, promises: fs } = require('node:fs');
const path = require('node:path');
const { gzipSync, gunzipSync, brotliCompressSync, brotliDecompressSync,
  constants: z } = require('node:zlib');

const FORMAT = 'clawd/ocm-compression/v1';
const MAGIC = Buffer.from('OCMC0001');
const HEADER = 20, FRAME = 41;
const MIN_BLOCK = 64 * 1024, MAX_BLOCK = 4 * 1024 * 1024;
const MAX_BYTES = 64 * 1024 ** 3, MAX_DESCRIPTOR = 16 * 1024;
const CODECS = ['raw', 'gzip', 'brotli', 'shuffle4+brotli'];
const hash = b => createHash('sha256').update(b).digest('hex');
const pin = (size, sha256) => ({ size, sha256 });
const validSize = (x, min, max) => Number.isSafeInteger(x) && x >= min && x <= max;
const hex = /^[0-9a-f]{64}$/;

function validatePin(p, max = MAX_BYTES) {
  assert.ok(p && validSize(p.size, 1, max) && typeof p.sha256 === 'string' &&
    hex.test(p.sha256), 'invalid artifact pin');
}
function equalPin(a, b, label) {
  assert.equal(a.size, b.size, label + ' size mismatch');
  assert.equal(a.sha256, b.sha256, label + ' SHA-256 mismatch');
}
function validBlock(n) {
  assert.ok(validSize(n, MIN_BLOCK, MAX_BLOCK) && (n & (n - 1)) === 0,
    'block bytes must be a power of two between 65536 and 4194304');
  return n;
}

// Byte-lane shuffle is reversible even when the length is not a multiple of 4.
// It can expose repeated lanes in scalar/tensor data without changing weights.
function shuffle4(input, inverse = false) {
  const out = Buffer.allocUnsafe(input.length);
  const groups = Math.floor(input.length / 4);
  for (let lane = 0; lane < 4; lane++) {
    for (let i = 0; i < groups; i++) {
      const a = 4 * i + lane, b = lane * groups + i;
      out[inverse ? a : b] = input[inverse ? b : a];
    }
  }
  input.copy(out, groups * 4, groups * 4);
  return out;
}
const brotli = b => brotliCompressSync(b, { params: { [z.BROTLI_PARAM_QUALITY]: 5 } });

function encodeBlock(raw, profile) {
  assert.ok(Buffer.isBuffer(raw) && raw.length > 0 && raw.length <= MAX_BLOCK, 'invalid block');
  assert.ok(['fast', 'model'].includes(profile), 'unknown profile');
  let best = { codec: 0, data: raw };
  const consider = (codec, data) => { if (data.length < best.data.length) best = { codec, data }; };
  consider(1, gzipSync(raw, { level: 6 }));
  if (profile === 'model') {
    consider(2, brotli(raw));
    consider(3, brotli(shuffle4(raw)));
  }
  return best;
}

function decodeBlock(codec, stored, rawLen) {
  assert.ok(validSize(rawLen, 1, MAX_BLOCK) && Buffer.isBuffer(stored) &&
    validSize(stored.length, 1, rawLen), 'invalid frame lengths');
  let plain;
  switch (codec) {
    case 0:
      assert.equal(stored.length, rawLen, 'raw frame size mismatch');
      plain = stored; break;
    case 1: plain = gunzipSync(stored, { maxOutputLength: rawLen }); break;
    case 2: plain = brotliDecompressSync(stored, { maxOutputLength: rawLen }); break;
    case 3: plain = shuffle4(brotliDecompressSync(stored, { maxOutputLength: rawLen }), true); break;
    default: throw new Error('unsupported frame codec');
  }
  assert.equal(plain.length, rawLen, 'decoded frame size mismatch');
  return plain;
}

async function openRegular(file) {
  assert.ok((await fs.lstat(file)).isFile(), 'regular local file required');
  const h = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) |
    (constants.O_NONBLOCK || 0));
  try { const info = await h.stat(); assert.ok(info.isFile(), 'regular local file required'); return h; }
  catch (err) { await h.close(); throw err; }
}

async function readExact(h, length, offset) {
  const b = Buffer.allocUnsafe(length);
  let got = 0;
  while (got < length) {
    const { bytesRead } = await h.read(b, got, length - got, offset + got);
    assert.ok(bytesRead > 0, 'truncated input');
    got += bytesRead;
  }
  return b;
}
async function writeAll(h, b, offset) {
  let done = 0;
  while (done < b.length) {
    const { bytesWritten } = await h.write(b, done, b.length - done, offset + done);
    assert.ok(bytesWritten > 0, 'short write');
    done += bytesWritten;
  }
}
async function assertEOF(h, offset) {
  assert.equal((await h.read(Buffer.alloc(1), 0, 1, offset)).bytesRead, 0, 'unexpected trailing bytes');
}
async function readJson(file) {
  const h = await openRegular(file);
  try {
    const { size } = await h.stat();
    assert.ok(validSize(size, 1, MAX_DESCRIPTOR), 'descriptor size out of range');
    const data = await readExact(h, size, 0);
    await assertEOF(h, size);
    return JSON.parse(data.toString('utf8'));
  } finally { await h.close(); }
}
function header(blockBytes, size) {
  const b = Buffer.alloc(HEADER);
  MAGIC.copy(b); b.writeUInt32LE(blockBytes, 8); b.writeBigUInt64LE(BigInt(size), 12);
  return b;
}
function frameHeader(codec, raw, stored) {
  const b = Buffer.alloc(FRAME);
  b[0] = codec; b.writeUInt32LE(raw.length, 1); b.writeUInt32LE(stored.length, 5);
  Buffer.from(hash(raw), 'hex').copy(b, 9);
  return b;
}

function planStorage(originalBytes, packedBytes, descriptorBytes, rawReceiptBytes) {
  // Layout only: metadata for chain manifests/account headers and fees is excluded.
  const compressedTotal = packedBytes + descriptorBytes;
  const rawTotal = originalBytes + rawReceiptBytes;
  const useCompressed = compressedTotal < rawTotal;
  const layout = (bytes, metadata) => ({
    bytes, metadataBytes: metadata, totalBytes: bytes + metadata,
    bitcoinPayloadShards: Math.ceil(bytes / 262144),
    solanaPayloadAccountsMinimum: Math.ceil(bytes / 10485760),
  });
  return {
    recommendation: useCompressed ? 'compressed-payload' : 'original-payload',
    raw: layout(originalBytes, rawReceiptBytes),
    compressed: layout(packedBytes, descriptorBytes),
    estimatedMetadataInclusiveSavingsBytes: rawTotal - compressedTotal,
    actualChainCostChecked: false,
  };
}
function rawReceipt(artifact) {
  return Buffer.from(JSON.stringify({ protocol: 'ocm-dimensions/model-receipt/v1', artifact }) + '\n');
}

async function pack(input, outDir, { profile = 'model', blockBytes = MAX_BLOCK } = {}) {
  validBlock(blockBytes);
  assert.ok(['fast', 'model'].includes(profile), 'unknown profile');
  const source = await openRegular(input);
  let dest, h, madeDir = false;
  try {
    const size = (await source.stat()).size;
    assert.ok(validSize(size, 1, MAX_BYTES), 'input must be 1 byte to 64 GiB');
    // Exclusive output directory; never overwrite an existing project or pack.
    await fs.mkdir(outDir); madeDir = true;
    dest = path.join(outDir, 'payload.ocmc');
    h = await fs.open(dest, 'wx');
    const rawHash = createHash('sha256'), packedHash = createHash('sha256');
    let storedPos = 0;
    const append = async b => { await writeAll(h, b, storedPos); packedHash.update(b); storedPos += b.length; };
    const frames = Object.fromEntries(CODECS.map(k => [k, 0]));
    await append(header(blockBytes, size));
    for (let pos = 0; pos < size; pos += blockBytes) {
      const raw = await readExact(source, Math.min(blockBytes, size - pos), pos);
      const { codec, data } = encodeBlock(raw, profile);
      assert.ok(decodeBlock(codec, data, raw.length).equals(raw), 'encoder round-trip mismatch');
      rawHash.update(raw); frames[CODECS[codec]]++;
      await append(frameHeader(codec, raw, data)); await append(data);
    }
    await assertEOF(source, size);
    await h.close(); h = undefined;
    const descriptor = {
      protocol: FORMAT, artifact: pin(size, rawHash.digest('hex')),
      payload: pin(storedPos, packedHash.digest('hex')), blockBytes, profile, frames,
    };
    const json = Buffer.from(JSON.stringify(descriptor) + '\n');
    const receipt = rawReceipt(descriptor.artifact);
    // Descriptor is the completion marker, created only after the payload.
    await fs.writeFile(path.join(outDir, 'source-receipt.json'), receipt, { flag: 'wx' });
    await fs.writeFile(path.join(outDir, 'manifest.json'), json, { flag: 'wx' });
    return { ...descriptor, manifestSha256: hash(json),
      plan: planStorage(size, storedPos, json.length, receipt.length),
      measuredSavingsPercent: (1 - storedPos / size) * 100,
      chainPublicationAuthorized: false };
  } catch (err) {
    if (h) { await h.close().catch(() => {}); h = undefined; }
    if (madeDir) {
      for (const name of ['manifest.json', 'source-receipt.json', 'payload.ocmc'])
        await fs.unlink(path.join(outDir, name)).catch(() => {});
      await fs.rmdir(outDir).catch(() => {});
    }
    throw err;
  } finally { await source.close(); }
}

function validateManifest(m) {
  assert.ok(m && m.protocol === FORMAT, 'invalid pack protocol');
  validatePin(m.artifact); validBlock(m.blockBytes);
  const maxPayload = HEADER + Math.ceil(m.artifact.size / m.blockBytes) * FRAME + m.artifact.size;
  validatePin(m.payload, maxPayload);
  assert.ok(validSize(m.payload.size, HEADER + FRAME + 1, maxPayload), 'invalid payload size');
  assert.ok(['fast', 'model'].includes(m.profile), 'invalid profile');
  assert.ok(m.frames && Object.keys(m.frames).length === CODECS.length &&
    CODECS.every(k => validSize(m.frames[k], 0, Math.ceil(m.artifact.size / m.blockBytes))) &&
    CODECS.reduce((n,k) => n + m.frames[k], 0) === Math.ceil(m.artifact.size / m.blockBytes),
    'invalid frame counts');
}

async function restore(packDir, output, receiptFile) {
  // The caller must provide an independently trusted, original-file pin.
  // The pack's generated receipt is convenient but is not independent evidence.
  assert.ok(receiptFile, 'a trusted original receipt is required');
  assert.ok((await fs.lstat(packDir)).isDirectory(), 'regular pack directory required');
  const m = await readJson(path.join(packDir, 'manifest.json'));
  validateManifest(m);
  const receipt = await readJson(receiptFile);
  assert.equal(receipt.protocol, 'ocm-dimensions/model-receipt/v1', 'invalid trusted receipt');
  validatePin(receipt.artifact);
  equalPin(m.artifact, receipt.artifact, 'trusted original');
  const source = await openRegular(path.join(packDir, 'payload.ocmc'));
  let tempDir, h;
  try {
    assert.equal((await source.stat()).size, m.payload.size, 'payload size mismatch');
    // Use a private temporary file in the destination filesystem. Publish with
    // a no-overwrite hard link only after all verification succeeds.
    tempDir = await fs.mkdtemp(path.join(path.dirname(path.resolve(output)), '.ocmc-'));
    const temp = path.join(tempDir, 'restored');
    h = await fs.open(temp, 'wx');
    let readPos = 0;
    const rawHash = createHash('sha256'), packedHash = createHash('sha256');
    const counts = Object.fromEntries(CODECS.map(k => [k, 0]));
    const next = async n => {
      assert.ok(n <= m.payload.size - readPos, 'truncated payload');
      const b = await readExact(source, n, readPos); readPos += n; packedHash.update(b); return b;
    };
    const hdr = await next(HEADER);
    assert.ok(hdr.equals(header(m.blockBytes, m.artifact.size)), 'header mismatch');
    for (let pos = 0; pos < m.artifact.size; pos += m.blockBytes) {
      const f = await next(FRAME);
      const codec = f[0], rawLen = f.readUInt32LE(1), storedLen = f.readUInt32LE(5);
      assert.ok(codec < CODECS.length && (m.profile !== 'fast' || codec <= 1), 'unsupported frame codec');
      assert.equal(rawLen, Math.min(m.blockBytes, m.artifact.size - pos), 'frame size mismatch');
      assert.ok(validSize(storedLen, 1, rawLen), 'invalid stored frame size');
      const raw = decodeBlock(codec, await next(storedLen), rawLen);
      assert.equal(hash(raw), f.subarray(9).toString('hex'), 'frame SHA-256 mismatch');
      counts[CODECS[codec]]++; rawHash.update(raw); await writeAll(h, raw, pos);
    }
    assert.equal(readPos, m.payload.size, 'trailing payload data');
    await assertEOF(source, readPos);
    equalPin(pin(readPos, packedHash.digest('hex')), m.payload, 'payload');
    equalPin(pin(m.artifact.size, rawHash.digest('hex')), receipt.artifact, 'restored original');
    for (const k of CODECS) assert.equal(counts[k], m.frames[k], 'frame count mismatch');
    await h.close(); h = undefined;
    await fs.link(temp, output); // EEXIST: never overwrite.
    return { status: 'restored-byte-identical', artifact: receipt.artifact,
      payload: m.payload, chainProvenanceChecked: false, redistributionRightsChecked: false };
  } finally {
    if (h) await h.close().catch(() => {});
    if (tempDir) {
      await fs.unlink(path.join(tempDir, 'restored')).catch(() => {});
      await fs.rmdir(tempDir).catch(() => {});
    }
    await source.close();
  }
}

async function main(args) {
  const [cmd, first, second, ...flags] = args;
  if (!cmd || cmd === '--help') {
    console.log('pack FILE NEW_DIR [--profile fast|model] [--block-bytes N]\nrestore PACK_DIR NEW_FILE --receipt TRUSTED_RECEIPT.json');
    return;
  }
  assert.ok(first && second && flags.length % 2 === 0, 'invalid arguments');
  const opts = {};
  const allowed = cmd === 'pack' ? ['--profile', '--block-bytes'] : cmd === 'restore' ? ['--receipt'] : [];
  assert.ok(allowed.length > 0, 'unknown command');
  for (let i = 0; i < flags.length; i += 2) {
    const k = flags[i], v = flags[i+1];
    assert.ok(allowed.includes(k) && !Object.hasOwn(opts,k) && v && !v.startsWith('--'), 'invalid option');
    opts[k] = v;
  }
  const result = cmd === 'pack'
    ? await pack(first, second, { profile: opts['--profile'], blockBytes: opts['--block-bytes'] === undefined ? undefined : Number(opts['--block-bytes']) })
    : await restore(first, second, opts['--receipt']);
  console.log(JSON.stringify(result, null, 2));
}
if (require.main === module) main(process.argv.slice(2)).catch(err => { console.error('compress-model: ' + err.message); process.exitCode = 1; });
module.exports = { encodeBlock, decodeBlock, shuffle4, pack, restore, planStorage };
