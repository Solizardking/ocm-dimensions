'use strict';
// Only local bytes. Public pins from BitSOLvm's documented candidate and
// the existing ONCHAIN AI MAGNETS catalog; no downloads or rights claims.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {createReadStream}=require('node:fs');
const {createHash}=require('node:crypto');
const path=require('node:path');
const os=require('node:os');
const {packGGUF}=require('../tools/gguf-pack.js');
const targets={
  stories260k:{name:'stories260K.gguf',size:1185376,sha256:'047bf46455a544931cff6fef14d7910154c56afbc23ab1c5e56a72e69912c04b',repo:'ggml-org/tiny-llamas',revision:'99dd1a73db5a37100bd4ae633f4cfce6560e1567'},
  'lean-prover-q4':{name:'prover-q4_k_m.gguf',size:4223361792,sha256:'99f71158acc10aa5ada8b6fd66773a93703c901d9fdda92436ec9e20c3bda7ba',repo:'SolanaOS/lean-prover-7b-GGUF',revision:'1aa5f96d150e5d4aaa4cea633fe8bb79a14c1526'},
  'lean-prover-q8':{name:'prover-q8_0.gguf',size:7346987776,sha256:'e7b531ed3bd4819feafaec728211a1608f14b5c45b654e3eff1e6eeb6793c8c6',repo:'SolanaOS/lean-prover-7b-GGUF',revision:'1aa5f96d150e5d4aaa4cea633fe8bb79a14c1526'},
  hauhau:{name:'Qwen3.6-35B-A3B-Uncensored-HauhauCS-Aggressive-IQ2_M.gguf',size:11659235456,sha256:'ba3a1d47a604f17ef74d913f9a9d9a2b456acc6925e7b168bfa2e6527246011c',repo:'ordlibrary/hauhau-qwen36-uncensored',revision:'007d4f0ccbea6236d954d0079fa7c7ea03e5f111'},
};
async function main(){
  const [id,file,scratchRoot,...extra]=process.argv.slice(2);
  if(id==='--list'&&!file){console.log(JSON.stringify(targets,null,2));return;}
  assert.ok(Object.hasOwn(targets,id)&&file&&!extra.length,'usage: benchmark-pinned-model TARGET LOCAL_GGUF [SCRATCH_PARENT]; or --list');
  const t=targets[id],stat=await fs.lstat(file);
  assert.ok(stat.isFile(),'regular local model required');
  assert.equal(stat.size,t.size,'pinned model byte length mismatch');
  let size=0;const h=createHash('sha256');
  for await(const b of createReadStream(file)){size+=b.length;assert.ok(size<=t.size,'model size changed');h.update(b);}
  assert.equal(size,t.size,'model size changed');assert.equal(h.digest('hex'),t.sha256,'pinned model SHA-256 mismatch');
  const root=await fs.mkdtemp(path.join(scratchRoot||os.tmpdir(),'ocmc-known-model-'));
  try{
    const receipt=path.join(root,'trusted.json');
    await fs.writeFile(receipt,JSON.stringify({protocol:'ocm-dimensions/model-receipt/v1',artifact:{size:t.size,sha256:t.sha256}}),{flag:'wx'});
    const measured=await packGGUF(file,path.join(root,'pack'),receipt);
    console.log(JSON.stringify({target:id,pinSource:t,measurement:'local-real-model-bytes',...measured},null,2));
  }finally{await fs.rm(root,{recursive:true,force:true});}
}
main().catch(e=>{console.error('benchmark-pinned-model: '+e.message);process.exitCode=1;});
