'use strict';
// This local integration rehearsal deliberately exercises the existing
// public BitSOLfs and Magnet Service modules, not reimplementations.
// Pass a trusted local checkout of onchainai-magnets. No network or chain.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pack, restore } = require('../tools/model-compress.js');
const sha = b => createHash('sha256').update(b).digest('hex');

async function main() {
  const repo = process.argv[2];
  assert.ok(repo && process.argv.length === 3, 'usage: rehearse-bitsolfs TRUSTED_LOCAL_MAGNETS_CHECKOUT');
  const load = p => import(pathToFileURL(path.resolve(repo, p)).href);
  const { buildManifest, chunkBytes } = await load('bitsolfs/core.mjs');
  const { reassemble } = await load('bitsolfs/reconstruct.mjs');
  const { torrentFromBytes } = await load('sord/onchain-magnet.mjs');
  const { verifyRecoveredPayload } = await load('service/payload-admission.mjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ocmc-bitsolfs-'));
  try {
    const original = Buffer.alloc(1185376);
    for (let i=0; i<original.length; i+=64) {
      const entropy = createHash('sha256').update('ocmc integration ' + i).digest();
      for (let j=0; j<16 && i+j*4+3<original.length; j++) {
        original[i+j*4]=entropy[j*2]; original[i+j*4+1]=entropy[j*2+1];
        original[i+j*4+2]=128; original[i+j*4+3]=63;
      }
    }
    // Synthetic GGUF-shaped data; deliberately not valid weights or inference.
    original.write('GGUF');
    const name='synthetic.gguf', file=path.join(dir,name), pin=path.join(dir,'trusted-source.json');
    const t=torrentFromBytes(name, original);
    const entry={ id:t.btmh,name,bytes:t.length,sha256:t.sha256,btih:t.btih,btmh:t.btmh,pieceLength:t.pieceLength };
    await fs.writeFile(file,original);
    await fs.writeFile(pin, JSON.stringify({protocol:'ocm-dimensions/model-receipt/v1',
      artifact:{size:original.length,sha256:sha(original)}}));
    const packDir=path.join(dir,'pack'), result=await pack(file,packDir);
    assert.equal(result.plan.recommendation,'compressed-payload');
    const packed=await fs.readFile(path.join(packDir,'payload.ocmc')),
      descriptor=await fs.readFile(path.join(packDir,'manifest.json'));
    assert.equal(sha(descriptor),result.manifestSha256);
    const manifest=buildManifest({name:'payload.ocmc',data:packed});
    assert.equal(manifest.file.sha256,result.payload.sha256);

    const checks=[];
    for (const chain of ['bitcoin','solana']) {
      const shardDir=path.join(dir,chain+'-shards'), recovered=path.join(dir,chain+'-recovery');
      await fs.mkdir(shardDir);
      for (const shard of chunkBytes(packed,manifest[chain].chunkSize)) {
        await fs.writeFile(path.join(shardDir,String(shard.index)),shard.data,{flag:'wx'});
      }
      const reconstructed=await reassemble({manifest,chain,
        readShard:(_chain,index)=>fs.readFile(path.join(shardDir,String(index)))});
      await fs.mkdir(recovered);
      await fs.writeFile(path.join(recovered,'payload.ocmc'),reconstructed,{flag:'wx'});
      await fs.writeFile(path.join(recovered,'manifest.json'),descriptor,{flag:'wx'});
      assert.equal(sha(await fs.readFile(path.join(recovered,'manifest.json'))),result.manifestSha256);
      const output=path.join(recovered,'restored.gguf');
      await restore(recovered,output,pin);
      const admission=verifyRecoveredPayload(entry,output);
      assert.equal(admission.status,'local-bytes-match');
      assert.equal(admission.chainProvenanceChecked,false);
      checks.push({layout:chain,shards:manifest[chain].shards.length,verified:true,
        sha256:admission.sha256,btih:admission.btih,btmh:admission.btmh});
    }
    console.log(JSON.stringify({status:'local-synthetic-layouts-only',originalBytes:original.length,
      packedBytes:packed.length,descriptorBytes:descriptor.length,checks,chainProvenanceChecked:false},null,2));
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
}
main().catch(err=>{console.error(err.message);process.exitCode=1;});
