import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chunkBounds,chunkCount,sha256,uploadChunks} from '../src/services/chunk-transfer';

test('client chunk planning covers each byte exactly once',()=>{
 assert.equal(chunkCount(10,4),3);assert.deepEqual(chunkBounds(10,0,4),{start:0,end:4});assert.deepEqual(chunkBounds(10,2,4),{start:8,end:10});assert.throws(()=>chunkBounds(10,3,4),/分块序号无效/);assert.throws(()=>chunkBounds(10,.5,4),/分块序号无效/);
});

test('client upload rejects a short manifest before sending',async()=>{const calls:number[]=[];await assert.rejects(()=>uploadChunks(new Blob(['abcdefghij']),{format:'narrative-workbench-transfer-manifest',version:1,sourceDeviceId:'x',chunkBytes:4,chunkCount:2,totalBytes:10,payloadHash:'',createdAt:new Date().toISOString()},'code',async()=>{calls.push(1);return new Response(null,{status:204});}),/分块数量/);assert.equal(calls.length,0);assert.equal(await sha256(new TextEncoder().encode('abc').buffer),'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');});
test('fallback SHA-256 matches standard vector without Web Crypto',async()=>{const descriptor=Object.getOwnPropertyDescriptor(globalThis,'crypto');Object.defineProperty(globalThis,'crypto',{value:undefined,configurable:true});try{assert.equal(await sha256(new TextEncoder().encode('abc').buffer),'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');}finally{if(descriptor)Object.defineProperty(globalThis,'crypto',descriptor);}});
