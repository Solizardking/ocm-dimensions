'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { gzipSync, brotliCompressSync } = require('node:zlib');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pack, restore, encodeBlock, decodeBlock, shuffle4, planStorage } = require('../tools/model-compress.js');

const receipt = bytes => ({
  protocol: 'ocm-dimensions/model-receipt/v1',
  artifact: { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
});
async function fixture(bytes, callback) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ocmc-test-'));
  const input = path.join(dir, 'model.bin'), out = path.join(dir, 'pack'),
    output = path.join(dir, 'restored.bin'), pin = path.join(dir, 'trusted.json');
  try {
    await fs.writeFile(input, bytes);
    await fs.writeFile(pin, JSON.stringify(receipt(bytes)));
    await callback({ dir, input, out, output, pin });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
const blockBytes = 65536;
const readManifest = async out => JSON.parse(await fs.readFile(path.join(out, 'manifest.json'), 'utf8'));
const setManifest = (out, m) => fs.writeFile(path.join(out, 'manifest.json'), JSON.stringify(m));
const payload = out => path.join(out, 'payload.ocmc');

test('byte shuffle is exact for all partial groups', () => {
  for (let n = 1; n < 20; n++) {
    const raw = randomBytes(n);
    assert.deepEqual(shuffle4(shuffle4(raw), true), raw);
  }
});
test('every codec decodes exactly, including shuffled tail', () => {
  const raw = Buffer.from('OCM '.repeat(16000) + 'tail!');
  for (const [i,data] of [[0,raw],[1,gzipSync(raw)],[2,brotliCompressSync(raw)],[3,brotliCompressSync(shuffle4(raw))]]) {
    assert.deepEqual(decodeBlock(i,data,raw.length),raw);
  }
  assert.throws(() => decodeBlock(99,raw,raw.length), /unsupported/);
});
test('bounded decompression refuses inflated lengths', () => {
  const big = Buffer.alloc(4*65536);
  assert.throws(() => decodeBlock(1,gzipSync(big),65536));
  assert.throws(() => decodeBlock(2,brotliCompressSync(big),65536));
});
test('fast and model profiles pick only smaller blocks, raw fallback', () => {
  const random = randomBytes(blockBytes);
  for (const profile of ['fast','model']) {
    const a = encodeBlock(random,profile), b = encodeBlock(Buffer.alloc(blockBytes),profile);
    assert.equal(a.codec,0);
    assert.ok(b.data.length < blockBytes);
  }
});
test('mixed multi-frame file round trips with independently trusted receipt', async () => {
  const bytes = Buffer.concat([Buffer.alloc(blockBytes, 3), randomBytes(blockBytes), Buffer.from('abc')]);
  await fixture(bytes, async ({input,out,output,pin}) => {
    const p = await pack(input,out,{blockBytes});
    assert.equal(Object.values(p.frames).reduce((a,b)=>a+b),3);
    assert.ok(p.frames.raw >= 1);
    const r = await restore(out,output,pin);
    assert.equal(r.status,'restored-byte-identical');
    assert.deepEqual(await fs.readFile(output),bytes);
    assert.equal(r.chainProvenanceChecked,false);
  });
});
test('one byte is supported, no savings recommends raw', async () => {
  await fixture(Buffer.from([7]), async ({input,out,output,pin}) => {
    const p = await pack(input,out);
    assert.equal(p.plan.recommendation,'original-payload');
    await restore(out,output,pin);
    assert.deepEqual(await fs.readFile(output),Buffer.from([7]));
  });
});
test('input larger than legacy 16 MiB pack works with bounded frames', async () => {
  const bytes = Buffer.alloc(17 * 1024 * 1024 + 17, 17);
  await fixture(bytes, async ({input,out,output,pin}) => {
    const p = await pack(input,out,{profile:'fast'});
    assert.equal(Object.values(p.frames).reduce((a,b)=>a+b),5);
    assert.ok(p.payload.size < bytes.length);
    await restore(out,output,pin);
    assert.deepEqual(await fs.readFile(output),bytes);
  });
});
test('corrupt payload refuses output, temporary file removed', async () => {
  await fixture(Buffer.alloc(blockBytes,2),async ({dir,input,out,output,pin}) => {
    await pack(input,out,{blockBytes});
    const b = await fs.readFile(payload(out)); b[b.length-1]^=1;
    await fs.writeFile(payload(out),b);
    await assert.rejects(restore(out,output,pin));
    await assert.rejects(fs.stat(output),{code:'ENOENT'});
    assert.equal((await fs.readdir(dir)).filter(n=>n.startsWith('.ocmc-')).length,0);
  });
});
test('truncation, trailing bytes, bad descriptor and missing receipt rejected', async () => {
  await fixture(Buffer.alloc(100000),async ({input,out,output,pin}) => {
    await pack(input,out,{blockBytes});
    await assert.rejects(restore(out,output),/trusted original receipt/);
    const b=await fs.readFile(payload(out));
    await fs.writeFile(payload(out),b.subarray(0,-1));
    await assert.rejects(restore(out,output,pin),/payload size mismatch/);
    await fs.writeFile(payload(out),Buffer.concat([b,Buffer.from([0])]));
    await assert.rejects(restore(out,output,pin),/payload size mismatch/);
    await fs.writeFile(payload(out),b);
    const m=await readManifest(out); m.artifact.sha256='0'.repeat(64); await setManifest(out,m);
    await assert.rejects(restore(out,output,pin),/trusted original SHA-256 mismatch/);
  });
});
test('unknown codec and malicious frame length are rejected', async () => {
  await fixture(Buffer.alloc(blockBytes,5),async ({input,out,output,pin}) => {
    await pack(input,out,{blockBytes});
    const b=await fs.readFile(payload(out)), c=Buffer.from(b); c[20]=99;
    await fs.writeFile(payload(out),c);
    await assert.rejects(restore(out,output,pin),/unsupported frame codec/);
    b.writeUInt32LE(0xffffffff,25);
    await fs.writeFile(payload(out),b);
    await assert.rejects(restore(out,output,pin),/invalid stored frame size/);
  });
});
test('payload hash mismatch rejects otherwise valid frames', async () => {
  await fixture(Buffer.alloc(100000,9),async ({input,out,output,pin}) => {
    await pack(input,out,{blockBytes});
    const m=await readManifest(out); m.payload.sha256='0'.repeat(64); await setManifest(out,m);
    await assert.rejects(restore(out,output,pin),/payload SHA-256 mismatch/);
  });
});
test('existing pack and output remain untouched', async () => {
  await fixture(Buffer.alloc(10000,7),async ({input,out,output,pin}) => {
    await pack(input,out);
    await assert.rejects(pack(input,out),{code:'EEXIST'});
    await fs.writeFile(output,'do not replace');
    await assert.rejects(restore(out,output,pin),{code:'EEXIST'});
    assert.equal(await fs.readFile(output,'utf8'),'do not replace');
  });
});
test('payload layout counts include metadata separately and avoid live fee claims', () => {
  const p=planStorage(1200000,200000,400,150);
  assert.equal(p.recommendation,'compressed-payload');
  assert.equal(p.raw.bitcoinPayloadShards,5);
  assert.equal(p.compressed.bitcoinPayloadShards,1);
  assert.equal(p.compressed.totalBytes,200400);
  assert.equal(p.actualChainCostChecked,false);
});
