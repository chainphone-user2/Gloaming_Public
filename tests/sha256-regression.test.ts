import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fallbackSha256} from '../src/services/chunk-transfer';

test('synchronous SHA-256 preserves standard digests across padding boundaries and long binary inputs',()=>{
 for(const size of [0,1,2,3,55,56,57,63,64,65,119,120,127,128,129,255,256,1024,65535,1000000]){
  const bytes=new Uint8Array(size);let state=0x12345678;
  for(let i=0;i<size;i++){state=(Math.imul(state,1664525)+1013904223)>>>0;bytes[i]=state>>>24;}
  assert.equal(fallbackSha256(bytes.buffer),createHash('sha256').update(bytes).digest('hex'),'bytes='+size);
 }
 assert.equal(fallbackSha256(new TextEncoder().encode('a'.repeat(1000000)).buffer),'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
});

test('synchronous SHA-256 preserves Unicode memory signature digests without shared mutable state',()=>{
 for(const text of ['记忆与分支😀\u0000','汉字😀'.repeat(17000),'abc','']){
  const bytes=new TextEncoder().encode(text),expected=createHash('sha256').update(bytes).digest('hex');
  assert.equal(fallbackSha256(bytes.buffer),expected);assert.equal(fallbackSha256(bytes.buffer),expected);
 }
});
