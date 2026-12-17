'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash,randomBytes}=require('node:crypto');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {parseHeader,inspect,transform,permute}=require('../tools/gguf-lanes.js');
const {packGGUF,restoreGGUF}=require('../tools/gguf-pack.js');
const le32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const le64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
const str=s=>{const b=Buffer.from(s);return Buffer.concat([le64(b.length),b]);};
const sha=b=>createHash('sha256').update(b).digest('hex');
const receipt=b=>({protocol:'ocm-dimensions/model-receipt/v1',artifact:{size:b.length,sha256:sha(b)}});
function fixture(specs,metadata=[],align=32){
  const records=[str('general.alignment'),le32(4),le32(align),...metadata.flat()];
  const parts=[Buffer.from('GGUF'),le32(3),le64(specs.length),le64(metadata.length+1),...records];
  for(const t of specs)parts.push(str(t.name),le32(1),le64(t.elements),le32(t.type),le64(t.offset));
  const h=Buffer.concat(parts),start=Math.ceil(h.length/align)*align;
  let size=start;for(const t of specs)size=Math.max(size,start+t.offset+t.bytes.length);
  const result=Buffer.alloc(size+11,0x7b);h.copy(result);
  for(const t of specs)t.bytes.copy(result,start+t.offset);
  return result;
}
function quantFixture(blocks=70000){
  const bytes=Buffer.alloc(blocks*18);
  // Synthetic Q4_0 block geometry: repeated scale lanes with pseudorandom
  // nibble bytes. Not trained parameters, not a model quality test.
  for(let i=0;i<blocks;i++){
    const h=createHash('sha256').update('fixture-'+i).digest();
    bytes[i*18]=0;bytes[i*18+1]=0x3c;h.copy(bytes,i*18+2,0,16);
  }
  const next=Math.ceil(bytes.length/32)*32;
  const f32=Buffer.alloc(128,0x32);
  return fixture([{name:'b',type:0,elements:32,offset:next,bytes:f32},
    {name:'a',type:2,elements:blocks*32,offset:0,bytes}],
    [[str('tokenizer.test'),le32(9),le32(8),le64(2),str('a'),str('b')]]);
}
async function local(bytes,fn){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'gguf-profile-test-'));
  try{
    const file=path.join(dir,'source.gguf'),pin=path.join(dir,'trusted.json');
    await fs.writeFile(file,bytes);await fs.writeFile(pin,JSON.stringify(receipt(bytes)));
    await fn({dir,file,pin});
  }finally{await fs.rm(dir,{recursive:true,force:true});}
}
test('parser understands aligned metadata, string array and unsorted tensor table',()=>{
  const b=quantFixture(256),p=parseHeader(b,b.length);
  assert.equal(p.version,3);assert.equal(p.alignment,32);
  assert.deepEqual(p.tensors.map(t=>t.typeName),['Q4_0','F32']);
  assert.equal(p.tensors[0].bytes,256*18);
  assert.equal(p.tensors[1].offset%32,0);
});
test('known K and IQ block geometry',()=>{
  const types=[[12,144],[14,210],[17,74],[22,82],[23,136]];
  const specs=types.map(([type,len],i)=>({name:'t'+i,type,elements:256,offset:i*256,bytes:Buffer.alloc(len)}));
  const b=fixture(specs);assert.deepEqual(parseHeader(b,b.length).tensors.map(t=>t.bytes),types.map(t=>t[1]));
});
test('rejects unsupported types, misaligned/overlapping tensor data, invalid row',()=>{
  const item={name:'t',type:2,elements:32,offset:0,bytes:Buffer.alloc(18)};
  for(const patch of [{type:999},{offset:1},{elements:31},{elements:999999}]){
    const b=fixture([{...item,...patch}]);assert.throws(()=>parseHeader(b,b.length));
  }
  const overlap=fixture([{...item,elements:64,bytes:Buffer.alloc(36)},{...item,name:'t2',offset:32}]);
  assert.throws(()=>parseHeader(overlap,overlap.length),/overlapping/);
  const good=fixture([item]);assert.throws(()=>parseHeader(good.subarray(0,20),good.length));
  good[0]=0xc7;assert.throws(()=>parseHeader(good,good.length),/magic/);
});
test('lane permutation is bijective for all supported widths and partial groups',()=>{
  for(const w of [1,2,4,8,18,34,74,82,144,176,210,292]){
    for(const count of [1,3,17]){
      const b=randomBytes(w*count);
      assert.deepEqual(permute(permute(b,w),w,true),b);
    }
  }
  assert.throws(()=>permute(Buffer.alloc(17),18));
});
test('multi-group transform preserves header padding, gap, trailer and exact inverse',async()=>{
  const b=quantFixture();
  await local(b,async({dir,file})=>{
    const compressed=path.join(dir,'intermediate'),out=path.join(dir,'inverse');
    const p=await inspect(file);
    await transform(file,compressed);
    const c=await fs.readFile(compressed);
    assert.equal(c.length,b.length);
    assert.deepEqual(c.subarray(0,p.dataStart),b.subarray(0,p.dataStart));
    assert.deepEqual(c.subarray(-11),b.subarray(-11));
    assert.notDeepEqual(c,b);
    const back=await transform(compressed,out,true);
    assert.equal(back.transformed.sha256,sha(b));
    assert.deepEqual(await fs.readFile(out),b);
  });
});
test('full v1 versus tensor comparison selects smallest complete representation and restores',async()=>{
  const b=quantFixture();
  await local(b,async({dir,file,pin})=>{
    const pack=path.join(dir,'pack'),out=path.join(dir,'restored');
    const r=await packGGUF(file,pack,pin);
    assert.equal(r.selectedTotalBytes,Math.min(r.baseline.totalBytes,r.tensorLanes.totalBytes));
    assert.equal(r.chainProvenanceChecked,false);
    const restore=await restoreGGUF(pack,out,pin);
    assert.equal(restore.status,'restored-byte-identical');
    assert.deepEqual(await fs.readFile(out),b);
    console.log('synthetic Q4_0 comparison:',JSON.stringify({originalBytes:b.length,...r.baseline,tensorLanes:r.tensorLanes,selected:r.selected}));
  });
});
test('wrong pin and tampered descriptor fail closed, output never overwritten',async()=>{
  const b=quantFixture(256);
  await local(b,async({dir,file,pin})=>{
    const pack=path.join(dir,'pack'),out=path.join(dir,'out'),wrong=path.join(dir,'wrong.json');
    const bad=receipt(b);bad.artifact.sha256='0'.repeat(64);
    await fs.writeFile(wrong,JSON.stringify(bad));
    await assert.rejects(packGGUF(file,path.join(dir,'wrong-pack'),wrong),/SHA-256 mismatch/);
    await packGGUF(file,pack,pin);
    await assert.rejects(restoreGGUF(pack,out,wrong),/SHA-256 mismatch/);
    await assert.rejects(fs.stat(out),{code:'ENOENT'});
    await fs.writeFile(out,'existing');
    await assert.rejects(restoreGGUF(pack,out,pin),{code:'EEXIST'});
    assert.equal(await fs.readFile(out,'utf8'),'existing');
    const desc=path.join(pack,'gguf-profile.json'),m=JSON.parse(await fs.readFile(desc,'utf8'));
    m.innerManifestSha256='f'.repeat(64);await fs.writeFile(desc,JSON.stringify(m));
    await assert.rejects(restoreGGUF(pack,path.join(dir,'other'),pin),/inner manifest SHA-256 mismatch/);
  });
});
test('high-entropy tensor keeps baseline and recommends the original if no net savings',async()=>{
  const b=fixture([{name:'noise',type:0,elements:65536/4,offset:0,bytes:randomBytes(65536)}]);
  await local(b,async({dir,file,pin})=>{
    const pack=path.join(dir,'pack'),out=path.join(dir,'restored');
    const p=await packGGUF(file,pack,pin);
    assert.equal(p.selected,'original');
    assert.equal(p.storageRecommendation,'original-file');
    await restoreGGUF(pack,out,pin);
    assert.deepEqual(await fs.readFile(out),b);
  });
});
