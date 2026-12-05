import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync, readdirSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {gzipSync} from 'node:zlib';
import ts from 'typescript';
import {selectBackup} from '../../src/services/backup-selection';
import {selectSnapshot} from '../../src/services/snapshot';
import {memoryReferences} from '../../src/services/memory/transfer';
import {referenceScaleFixture} from './entity-reference-fixture';

// Development benchmark only: compile the two trusted baseline functions in memory.
// Production and portable unit tests never depend on Git or run two implementations.
function baseline(path:string,name:string){
  const source=execFileSync('git',['show','17a10b6:'+path],{encoding:'utf8'});
  const fragment=name==='selectSnapshot'?source.split(/\r?\n/).find(line=>line.startsWith('export function '+name+'('))!:source.slice(source.indexOf('export function '+name+'('));
  const js=ts.transpileModule(fragment,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const exports:Record<string,any>={};
  new Function('exports','memoryReferences',js)(exports,memoryReferences);
  return exports[name] as (...args:any[])=>any;
}
const oldBackup=baseline('src/services/backup-selection.ts','selectBackup');
const oldSnapshot=baseline('src/services/snapshot.ts','selectSnapshot');
const rows=[];
for(const count of [1000,5000,10000]){
  const fixture=referenceScaleFixture(count);
  for(const [operation,oldRun,newRun] of [
    ['snapshot',()=>oldSnapshot(fixture,['summary']),()=>selectSnapshot(fixture,['summary'])],
    ['backup',()=>oldBackup(fixture,['summary','memory','writing']),()=>selectBackup(fixture,['summary','memory','writing'])]
  ] as const){
    assert.deepEqual(newRun(),oldRun());
    for(let i=0;i<5;i++){oldRun();newRun();}
    const samples={before:[] as number[],after:[] as number[]};
    const heaps={before:0,after:0};
    for(let i=0;i<25;i++)for(const [key,run] of (i%2?[['after',newRun],['before',oldRun]]:[['before',oldRun],['after',newRun]]) as ['before'|'after',()=>unknown][]){
      const heap=process.memoryUsage().heapUsed,start=performance.now();run();samples[key].push(performance.now()-start);
      heaps[key]=Math.max(heaps[key],process.memoryUsage().heapUsed-heap);
    }
    const stats=(values:number[])=>{values.sort((a,b)=>a-b);return {median_ms:values[12],p95_ms:values[23]};};
    const before=stats(samples.before),after=stats(samples.after);
    rows.push({count,operation,before,after,median_change_percent:(after.median_ms/before.median_ms-1)*100,observed_heap_delta_bytes:heaps});
  }
}
const files=['src/core/entity-references.ts','src/data/repository.ts','src/services/sync-dependencies.ts','src/services/backup-selection.ts','src/services/snapshot.ts'];
const sourceBefore=files.slice(1).reduce((sum,file)=>sum+Buffer.byteLength(execFileSync('git',['show','17a10b6:'+file],{encoding:'utf8'}).replace(/\r\n/g,'\n')),0);
const sourceAfter=files.reduce((sum,file)=>sum+Buffer.byteLength(readFileSync(file,'utf8').replace(/\r\n/g,'\n')),0);
const bundles=readdirSync('dist/assets').filter(name=>name.endsWith('.js')).map(file=>{const content=readFileSync('dist/assets/'+file);return {file,bytes:content.length,gzip_bytes:gzipSync(content).length};});
console.log(JSON.stringify({baseline:'17a10b6',method:'same-process alternating order; 5 warmups + 25 samples per implementation; heap sampled at call boundaries, GC uncontrolled, not exact peak',rows,source:{files,before_normalized_bytes:sourceBefore,after_normalized_bytes:sourceAfter,delta_bytes:sourceAfter-sourceBefore},bundles},null,2));
