'use strict';
// Deterministic synthetic data only. No model weights or downloads.
const { createHash } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { pack, restore } = require('../tools/model-compress.js');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const n = 1185376;
function entropy(size) {
  const out = Buffer.alloc(size);
  for (let i = 0; i * 32 < size; i++) {
    const d = createHash('sha256').update('ocmc synthetic block ' + i).digest();
    d.copy(out, i*32);
  }
  return out;
}
const high = entropy(n);
const text = Buffer.alloc(n);
text.fill(Buffer.from('synthetic tokenizer and repeated metadata\n'));
const lanes = Buffer.alloc(n);
for (let i = 0; i + 3 < n; i += 4) {
  // Two variable bytes plus two repeated lanes, not trained parameters.
  lanes[i] = high[i]; lanes[i+1] = high[i+1]; lanes[i+2] = 0x80; lanes[i+3] = 0x3f;
}
(async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ocmc-bench-'));
  try {
    for (const [name,bytes] of Object.entries({ repeatedText:text, numericLanes:lanes, highEntropy:high })) {
      const input=path.join(dir,name), out=input+'-pack', restored=input+'-restored';
      await fs.writeFile(input,bytes);
      // Independent source pin created from the synthetic fixture.
      const receipt=input+'.receipt.json';
      await fs.writeFile(receipt,JSON.stringify({ protocol:'ocm-dimensions/model-receipt/v1',
        artifact:{size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')} }));
      const p=await pack(input,out);
      await restore(out,restored,receipt);
      console.log(JSON.stringify({fixture:name, originalBytes:bytes.length,
        singleGzipBytes:gzipSync(bytes,{level:9}).length, ocmPayloadBytes:p.payload.size,
        descriptorBytes:p.plan.compressed.metadataBytes, measuredSavingsPercent:p.measuredSavingsPercent,
        recommended:p.plan.recommendation, codecs:p.frames, restored:true}));
    }
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
})().catch(err => { console.error(err.message); process.exitCode=1; });
