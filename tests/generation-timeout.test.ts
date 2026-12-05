import test from 'node:test';
import assert from 'node:assert/strict';
import {phaseTimeout,withPhaseTimeout} from '../src/services/generation-timeout';

test('completed prepare/model phases cannot cancel slow persistence or follow-up tasks',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const controller=new AbortController();let timeouts=0;
 const finishPrepare=phaseTimeout(controller,120000,()=>timeouts++);
 t.mock.timers.tick(67000);finishPrepare();
 const finishModel=phaseTimeout(controller,120000,()=>timeouts++);
 t.mock.timers.tick(47000);finishModel();
 t.mock.timers.tick(35000); // The reported run crosses 120s while saving.
 assert.equal(controller.signal.aborted,false);assert.equal(timeouts,0);
});

test('manual abort releases the deadline without a false timeout even if the operation hangs',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const controller=new AbortController();let timeouts=0;
 phaseTimeout(controller,120000,()=>timeouts++);controller.abort(new Error('manual stop'));
 t.mock.timers.tick(240000);assert.equal(timeouts,0);assert.match(String(controller.signal.reason),/manual stop/);
 const already=new AbortController();already.abort();phaseTimeout(already,100,()=>timeouts++);
 t.mock.timers.tick(1000);assert.equal(timeouts,0);
});

test('failed prepare or interrupted model releases deadline before slow asynchronous recovery',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 for(const stage of ['prepare','model']){
  const controller=new AbortController();let timeouts=0;const failure=new Error(stage+' interrupted');
  const result=withPhaseTimeout(controller,120000,async()=>{t.mock.timers.tick(115000);throw failure;},()=>timeouts++);
  await assert.rejects(result,error=>error===failure);
  t.mock.timers.tick(35000);assert.equal(controller.signal.aborted,false);assert.equal(timeouts,0);
 }
});

test('synchronously throwing operations release their deadline too',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const controller=new AbortController();let timeouts=0;
 await assert.rejects(withPhaseTimeout(controller,100,()=>{throw Error('sync error');},()=>timeouts++),/sync error/);
 t.mock.timers.tick(1000);assert.equal(controller.signal.aborted,false);assert.equal(timeouts,0);
 const stopped=new AbortController();stopped.abort(new Error('stopped before phase'));let ran=false;
 await assert.rejects(withPhaseTimeout(stopped,100,async()=>{ran=true;},()=>timeouts++),/stopped before phase/);
 t.mock.timers.tick(1000);assert.equal(ran,false);assert.equal(timeouts,0);
});

test('each phase retains a real deadline and manual cancellation remains permanent',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const controller=new AbortController();let timeouts=0;
 const finish=phaseTimeout(controller,120000,()=>timeouts++);
 t.mock.timers.tick(120000);finish();
 assert.equal(controller.signal.aborted,true);assert.equal(timeouts,1);
 const manual=new AbortController(),stop=phaseTimeout(manual,120000);
 manual.abort();stop();assert.equal(manual.signal.aborted,true);
});

test('withIdleTimeout renews deadline on streamed chunks and still aborts hung streams after idleMs',async t=>{
 const {withIdleTimeout}=await import('../src/services/generation-timeout');
 t.mock.timers.enable({apis:['setTimeout']});
 const controller=new AbortController();let timeouts=0;
 const ok=await withIdleTimeout(controller,120000,async touch=>{
  t.mock.timers.tick(80000);touch();
  t.mock.timers.tick(80000);touch();
  t.mock.timers.tick(80000);touch();
  return 'stream-complete';
 },()=>timeouts++);
 assert.equal(ok,'stream-complete');assert.equal(controller.signal.aborted,false);assert.equal(timeouts,0);
 t.mock.timers.tick(200000);assert.equal(controller.signal.aborted,false);assert.equal(timeouts,0);

 const hung=new AbortController();let hungTimeouts=0;
 const p=withIdleTimeout(hung,120000,async touch=>{
  t.mock.timers.tick(50000);touch();
  t.mock.timers.tick(120000);
  hung.signal.throwIfAborted();
  return 'never';
 },()=>hungTimeouts++);
 await assert.rejects(p,/生成阶段超时/);
 assert.equal(hung.signal.aborted,true);assert.equal(hungTimeouts,1);
});
