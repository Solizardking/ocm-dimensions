#!/usr/bin/env node
'use strict';
// Comparative GGUF profile layered over the unchanged OCM-C v1 container.
const assert=require('node:assert/strict');
const { constants,promises:fs }=require('node:fs');
const { createHash }=require('node:crypto');
const path=require('node:path');
const os=require('node:os');
const lanes=require('./gguf-lanes.js');
const v1=require('./model-compress.js');
const FORMAT='clawd/ocmc-gguf-profile/v1';
const RECEIPT='ocm-dimensions/model-receipt/v1';
const hash=b=>createHash('sha256').update(b).digest('hex');
const json=v=>Buffer.from(JSON.stringify(v)+'\n');
const max=64*1024**3;
function pin(p){
  assert.ok(p && Number.isSafeInteger(p.size)&&p.size>0&&p.size<=max&&
    typeof p.sha256==='string'&&/^[a-f0-9]{64}$/.test(p.sha256),'invalid original/intermediate pin');return p;
}
function equal(a,b,label){
  pin(a);pin(b);assert.equal(a.size,b.size,label+' size mismatch');assert.equal(a.sha256,b.sha256,label+' SHA-256 mismatch');
}
async function readSmall(p){
  assert.ok((await fs.lstat(p)).isFile(),'regular descriptor required');
  const f=await fs.open(p,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0));
  try{
    const stat=await f.stat();assert.ok(stat.isFile()&&stat.size>0&&stat.size<=16384,'invalid descriptor size');
    const b=Buffer.alloc(stat.size+1);let i=0;
    while(i<b.length){const {bytesRead}=await f.read(b,i,b.length-i,i);if(!bytesRead)break;i+=bytesRead;}
    assert.equal(i,stat.size,'descriptor length changed');return b.subarray(0,i);
  }finally{await f.close();}
}
async function trustedReceipt(file){
  assert.ok(file,'independently trusted original receipt required');
  const r=JSON.parse((await readSmall(file)).toString('utf8'));
  assert.equal(r.protocol,RECEIPT,'wrong receipt protocol');
  return {protocol:RECEIPT,artifact:pin(r.artifact)};
}
async function candidate(dir,result,mode,original){
  const inner=await readSmall(path.join(dir,'manifest.json'));
  const sidecar={protocol:FORMAT,mode,artifact:original,intermediate:result.artifact,
    innerManifestSha256:hash(inner)};
  const descriptor=json(sidecar);
  return {dir,result,sidecar,descriptor,
    total:result.payload.size+inner.length+descriptor.length};
}
async function countedManifest(dir){
  const b=await readSmall(path.join(dir,'gguf-profile.json'));
  const m=JSON.parse(b.toString('utf8'));
  assert.equal(m.protocol,FORMAT,'wrong GGUF profile protocol');
  assert.ok(['original','tensor-lanes-1mib'].includes(m.mode),'unsupported GGUF profile mode');
  pin(m.artifact);pin(m.intermediate);
  assert.equal(m.artifact.size,m.intermediate.size,'intermediate length mismatch');
  assert.ok(typeof m.innerManifestSha256==='string'&&/^[a-f0-9]{64}$/.test(m.innerManifestSha256),'invalid inner manifest pin');
  if(m.mode==='original')equal(m.artifact,m.intermediate,'original profile');
  const inner=await readSmall(path.join(dir,'manifest.json'));
  assert.equal(hash(inner),m.innerManifestSha256,'inner manifest SHA-256 mismatch');
  equal(JSON.parse(inner.toString('utf8')).artifact,m.intermediate,'inner artifact');
  return m;
}
async function restoreGGUF(dir,output,receiptFile){
  assert.ok((await fs.lstat(dir)).isDirectory(),'regular profile directory required');
  const source=await trustedReceipt(receiptFile), m=await countedManifest(dir);
  equal(m.artifact,source.artifact,'trusted original');
  const scratch=await fs.mkdtemp(path.join(path.dirname(path.resolve(output)),'.ocmc-gguf-'));
  try {
    const intermediate=path.join(scratch,'intermediate.bin');
    const innerPin=path.join(scratch,'intermediate.receipt.json');
    await fs.writeFile(innerPin,json({protocol:RECEIPT,artifact:m.intermediate}),{flag:'wx'});
    await v1.restore(dir,intermediate,innerPin);
    let final=intermediate;
    if(m.mode==='tensor-lanes-1mib'){
      final=path.join(scratch,'restored.bin');
      const inversed=await lanes.transform(intermediate,final,true);
      equal(inversed.source,m.intermediate,'decoded intermediate');
      equal(inversed.transformed,source.artifact,'restored original');
    }else equal(m.intermediate,source.artifact,'restored original');
    await fs.link(final,output); // fail if destination exists
    return {status:'restored-byte-identical',artifact:source.artifact,mode:m.mode,chainProvenanceChecked:false};
  } finally {await fs.rm(scratch,{recursive:true,force:true});}
}
async function packGGUF(input,out,receiptFile,options={}){
  const source=await trustedReceipt(receiptFile);
  // No unsupported/ambiguous layout is silently interpreted as a valid GGUF.
  const plan=await lanes.inspect(input);
  assert.equal(plan.fileSize,source.artifact.size,'trusted original size mismatch');
  await fs.mkdir(out); // exclusive; never replace existing directory
  let complete=false;
  try {
    const scratch=await fs.mkdtemp(path.join(out,'.profile-'));
    try {
      const originalDir=path.join(scratch,'original');
      const baseline=await v1.pack(input,originalDir,options);
      equal(baseline.artifact,source.artifact,'baseline original');
      const baselineCandidate=await candidate(originalDir,baseline,'original',source.artifact);
      const changed=path.join(scratch,'preconditioned.bin');
      const transform=await lanes.transform(input,changed);
      equal(transform.source,source.artifact,'transformed source');
      const laneDir=path.join(scratch,'lanes');
      const packed=await v1.pack(changed,laneDir,options);
      equal(packed.artifact,transform.transformed,'preconditioned artifact');
      const laneCandidate=await candidate(laneDir,packed,'tensor-lanes-1mib',source.artifact);
      // Test both v1 round trips before comparing complete representation sizes.
      for(const c of [baselineCandidate,laneCandidate]){
        await fs.writeFile(path.join(c.dir,'gguf-profile.json'),c.descriptor,{flag:'wx'});
        const candidateOut=path.join(scratch,'checked-'+c.sidecar.mode);
        await restoreGGUF(c.dir,candidateOut,receiptFile);
        await fs.unlink(candidateOut);
      }
      const best=laneCandidate.total<baselineCandidate.total?laneCandidate:baselineCandidate;
      // Transfer only the selected package; its inner descriptor remains OCM-C v1.
      for(const n of ['payload.ocmc','manifest.json','source-receipt.json','gguf-profile.json'])
        await fs.rename(path.join(best.dir,n),path.join(out,n));
      const raw=source.artifact.size+json(source).length;
      complete=true;
      const typeCounts={};for(const t of plan.tensors)typeCounts[t.typeName]=(typeCounts[t.typeName]||0)+1;
      return {status:'locally-verified-profile',original:source.artifact,tensors:plan.tensors.length,typeCounts,
        baseline:{payloadBytes:baseline.payload.size,totalBytes:baselineCandidate.total},
        tensorLanes:{payloadBytes:packed.payload.size,totalBytes:laneCandidate.total},
        selected:best.sidecar.mode,selectedTotalBytes:best.total,selectedPayloadSha256:best.result.payload.sha256,
        profileSha256:hash(best.descriptor),tensorProfileSavingsBytes:baselineCandidate.total-laneCandidate.total,
        storageRecommendation:best.total<raw?'compressed-profile':'original-file',
        bitcoinPayloadShards:Math.ceil(best.result.payload.size/262144),
        solanaPayloadAccountsMinimum:Math.ceil(best.result.payload.size/10485760),
        chainProvenanceChecked:false,redistributionRightsChecked:false,publicationAuthorized:false};
    }finally{await fs.rm(scratch,{recursive:true,force:true});}
  }finally{
    if(!complete){
      for(const n of ['payload.ocmc','manifest.json','source-receipt.json','gguf-profile.json'])await fs.unlink(path.join(out,n)).catch(()=>{});
      await fs.rmdir(out).catch(()=>{});
    }
  }
}
async function main(args){
  const [cmd,file,third,...tail]=args;
  if(!cmd||cmd==='--help'){
    console.log('inspect FILE | pack FILE NEW_DIR --receipt TRUSTED.json | restore DIR NEW_FILE --receipt TRUSTED.json | benchmark FILE --receipt TRUSTED.json');
    return;
  }
  let r;
  if(cmd==='inspect'&&file&&!third){
    const p=await lanes.inspect(file),types={};for(const t of p.tensors){const x=types[t.typeName]||{count:0,bytes:0};x.count++;x.bytes+=t.bytes;types[t.typeName]=x;}
    r={version:p.version,bytes:p.fileSize,tensorCount:p.tensors.length,dataOffset:p.dataStart,types,structuralOnly:true};
  }else if(cmd==='benchmark'&&file&&third==='--receipt'&&tail.length===1){
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gguf-benchmark-'));
    try{r=await packGGUF(file,path.join(dir,'pack'),tail[0]);}
    finally{await fs.rm(dir,{recursive:true,force:true});}
  }else{
    assert.ok(['pack','restore'].includes(cmd)&&file&&third&&tail.length===2&&tail[0]==='--receipt','invalid options');
    r=cmd==='pack'?await packGGUF(file,third,tail[1]):await restoreGGUF(file,third,tail[1]);
  }
  console.log(JSON.stringify(r,null,2));
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error('gguf-profile: '+e.message);process.exitCode=1;});
module.exports={packGGUF,restoreGGUF};
