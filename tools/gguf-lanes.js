'use strict';
// GGUF v3 little-endian structural profile and lossless block-lane transform.
// This is an opaque storage transform, NOT an inference loader or quantizer.
const assert = require('node:assert/strict');
const { constants, promises: fs } = require('node:fs');
const { createHash } = require('node:crypto');
const { TextDecoder } = require('node:util');

const GROUP_BYTES = 1024 * 1024;
const MAX_HEADER = 32 * 1024 * 1024;
const MAX_FILE = 64 * 1024 ** 3;
const MAX_COUNT = 100000, MAX_ARRAY = 1000000;
// GGML enum ids and exact encoded bytes per logical block from ggml.h,
// ggml-common.h. Only the listed layouts are supported. No inference claims.
const TYPES = new Map([
  [0,['F32',1,4]],[1,['F16',1,2]],[2,['Q4_0',32,18]],[3,['Q4_1',32,20]],
  [6,['Q5_0',32,22]],[7,['Q5_1',32,24]],[8,['Q8_0',32,34]],[9,['Q8_1',32,36]],
  [10,['Q2_K',256,84]],[11,['Q3_K',256,110]],[12,['Q4_K',256,144]],
  [13,['Q5_K',256,176]],[14,['Q6_K',256,210]],[15,['Q8_K',256,292]],
  [16,['IQ2_XXS',256,66]],[17,['IQ2_XS',256,74]],
  [18,['IQ3_XXS',256,98]],[19,['IQ1_S',256,50]],[20,['IQ4_NL',32,18]],[21,['IQ3_S',256,110]],
  [22,['IQ2_S',256,82]],[23,['IQ4_XS',256,136]],[24,['I8',1,1]],[25,['I16',1,2]],
  [26,['I32',1,4]],[27,['I64',1,8]],[28,['F64',1,8]],
  [29,['IQ1_M',256,56]],[30,['BF16',1,2]],
]);
const SCALAR = new Map([[0,1],[1,1],[2,2],[3,2],[4,4],[5,4],[6,4],[7,1],[10,8],[11,8],[12,8]]);
const decoder = new TextDecoder('utf-8',{fatal:true});
const valid = (v,min,max) => Number.isSafeInteger(v) && v>=min && v<=max;

function parseHeader(data, fileSize) {
  assert.ok(Buffer.isBuffer(data) && valid(fileSize,24,MAX_FILE) && data.length<=MAX_HEADER &&
    data.length<=fileSize, 'invalid header input');
  let p=0;
  const take=n=>{assert.ok(valid(n,0,data.length-p),'truncated or oversized GGUF header');const b=data.subarray(p,p+n);p+=n;return b;};
  const u32=()=>take(4).readUInt32LE(0);
  const u64=(max=MAX_FILE)=>{const n=take(8).readBigUInt64LE(0);assert.ok(n<=BigInt(max),'GGUF integer exceeds bound');return Number(n);};
  const str=(max=MAX_HEADER)=>take(u64(max));
  assert.ok(take(4).equals(Buffer.from('GGUF')),'invalid GGUF magic');
  assert.equal(u32(),3,'only little-endian GGUF v3 supported');
  const tensorCount=u64(MAX_COUNT), metadataCount=u64(MAX_COUNT);
  assert.ok(tensorCount>0,'no tensors');
  const metadataKeys=new Set();
  let alignment=32;
  for(let i=0;i<metadataCount;i++){
    const key=decoder.decode(str(65536));
    assert.ok(key.length && !metadataKeys.has(key),'invalid or duplicate metadata key');metadataKeys.add(key);
    const type=u32();
    if(key==='general.alignment'){
      assert.equal(type,4,'invalid alignment metadata type');alignment=u32();
      assert.ok(valid(alignment,8,4096) && (alignment&(alignment-1))===0,'invalid alignment');continue;
    }
    if(type===8){str();continue;}
    if(type===9){
      const elementType=u32(), count=u64(MAX_ARRAY);
      if(elementType===8){for(let j=0;j<count;j++)str();}
      else {assert.ok(SCALAR.has(elementType),'unsupported array type');take(count*SCALAR.get(elementType));}
      continue;
    }
    assert.ok(SCALAR.has(type),'unsupported metadata type');take(SCALAR.get(type));
  }
  const names=new Set(), tensors=[];
  for(let i=0;i<tensorCount;i++){
    const name=decoder.decode(str(64));
    assert.ok(name.length && !names.has(name),'invalid or duplicate tensor name');names.add(name);
    const ndim=u32();assert.ok(valid(ndim,1,4),'invalid tensor dimensions');
    const dims=Array.from({length:ndim},()=>u64(MAX_FILE));
    assert.ok(dims.every(n=>n>0),'zero tensor dimension');
    const type=u32(), layout=TYPES.get(type);
    assert.ok(layout,'unsupported GGML tensor type '+type+'; use opaque OCM-C v1');
    const [typeName,blockElements,width]=layout;
    assert.equal(dims[0]%blockElements,0,'tensor row must contain complete blocks');
    const blocks=dims.reduce((n,d)=>n*BigInt(d),1n)/BigInt(blockElements);
    const bigSize=blocks*BigInt(width);
    assert.ok(bigSize<=BigInt(fileSize),'tensor exceeds file size');
    const relativeOffset=u64(fileSize);
    assert.equal(relativeOffset%alignment,0,'unaligned tensor offset');
    tensors.push({name,type,typeName,width,dims,relativeOffset,bytes:Number(bigSize)});
  }
  const dataStart=Math.ceil(p/alignment)*alignment;
  assert.ok(dataStart<=fileSize,'tensor data start outside file');
  tensors.sort((a,b)=>a.relativeOffset-b.relativeOffset);
  let end=dataStart;
  for(const t of tensors){
    t.offset=dataStart+t.relativeOffset;
    assert.ok(t.offset>=end && t.bytes<=fileSize-t.offset,'overlapping or truncated tensor data');
    end=t.offset+t.bytes;
  }
  return {version:3,fileSize,dataStart,alignment,tensors};
}
function permute(raw,width,inverse=false){
  assert.ok(Buffer.isBuffer(raw)&&valid(width,1,292)&&raw.length%width===0,'invalid lane group');
  if(width===1)return raw;
  const out=Buffer.allocUnsafe(raw.length), blocks=raw.length/width;
  for(let lane=0;lane<width;lane++)for(let i=0;i<blocks;i++){
    const a=i*width+lane,b=lane*blocks+i;
    out[inverse?a:b]=raw[inverse?b:a];
  }
  return out;
}
async function openRegular(file){
  assert.ok((await fs.lstat(file)).isFile(),'regular local file required');
  const h=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0));
  try{assert.ok((await h.stat()).isFile(),'regular local file required');return h;}
  catch(e){await h.close();throw e;}
}
async function readExact(h,n,offset){
  const b=Buffer.allocUnsafe(n);let i=0;
  while(i<n){const {bytesRead}=await h.read(b,i,n-i,offset+i);assert.ok(bytesRead,'truncated source');i+=bytesRead;}
  return b;
}
async function writeExact(h,b,offset){
  let i=0;while(i<b.length){const {bytesWritten}=await h.write(b,i,b.length-i,offset+i);assert.ok(bytesWritten,'short write');i+=bytesWritten;}
}
async function openPlan(h){
  const size=(await h.stat()).size;
  assert.ok(valid(size,24,MAX_FILE),'GGUF size outside local bound');
  return parseHeader(await readExact(h,Math.min(size,MAX_HEADER),0),size);
}
async function inspect(file){
  const h=await openRegular(file);try{return await openPlan(h);}finally{await h.close();}
}
async function transform(input,output,inverse=false){
  const inputHandle=await openRegular(input);let h,created=false;
  try{
    const plan=await openPlan(inputHandle);
    h=await fs.open(output,'wx');created=true;
    const sourceHash=createHash('sha256'),outputHash=createHash('sha256');
    let position=0;
    const transfer=async(n,width=1)=>{
      assert.ok(n>0 && n<=GROUP_BYTES,'invalid copy group');
      const before=await readExact(inputHandle,n,position);
      const after=permute(before,width,inverse);
      sourceHash.update(before);outputHash.update(after);
      await writeExact(h,after,position);position+=n;
    };
    const gap=async(end)=>{while(position<end)await transfer(Math.min(GROUP_BYTES,end-position));};
    for(const t of plan.tensors){
      await gap(t.offset);
      const group=Math.floor(GROUP_BYTES/t.width)*t.width, end=t.offset+t.bytes;
      while(position<end)await transfer(Math.min(group,end-position),t.width);
    }
    await gap(plan.fileSize);
    assert.equal((await inputHandle.read(Buffer.alloc(1),0,1,plan.fileSize)).bytesRead,0,'source grew during transform');
    await h.close();h=undefined;
    return {source:{size:plan.fileSize,sha256:sourceHash.digest('hex')},
      transformed:{size:plan.fileSize,sha256:outputHash.digest('hex')}};
  }catch(e){
    if(h){await h.close().catch(()=>{});h=undefined;}
    if(created)await fs.unlink(output).catch(()=>{});
    throw e;
  }finally{await inputHandle.close();}
}
module.exports={parseHeader,inspect,transform,permute,GROUP_BYTES};
