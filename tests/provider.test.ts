import {test} from 'node:test';import assert from 'node:assert/strict';
import {generate,listModels,normalizeBase,type ModelConfig} from '../src/services/provider';
import {clearLogs,listLogs} from '../src/services/app-log';
const openai:ModelConfig={kind:'openai',baseUrl:'https://example.test/v1/',model:'example-model'};
const gemini:ModelConfig={kind:'gemini',baseUrl:'https://example.test/v1beta',model:'models/example-gemini'};
test('provider adapters preserve roles and route keys only through headers',async()=>{
 const original=globalThis.fetch;let call=0;
 globalThis.fetch=async(url,init)=>{
  assert.ok(!String(url).includes('test-secret'));const body=JSON.parse(init!.body as string);const headers=init!.headers as Record<string,string>;
  assert.ok(!(init!.body as string).includes('test-secret'));
  if(call++===0){assert.equal(url,'https://example.test/v1/chat/completions');assert.equal(headers.Authorization,'Bearer test-secret');assert.deepEqual(body.messages.map((m:any)=>m.role),['system','user','assistant','user']);return Response.json({choices:[{message:{content:'中转回复'}}]});}
  assert.equal(url,'https://example.test/v1beta/models/example-gemini:generateContent');assert.equal(headers['x-goog-api-key'],'test-secret');assert.deepEqual(body.contents.map((m:any)=>m.role),['user','model','user']);assert.equal(body.systemInstruction.parts[0].text,'人物设定');return Response.json({candidates:[{content:{parts:[{text:'隐藏思考',thought:true},{text:'官方回复'}]}}]});
 };
 try{const turns=[{role:'user' as const,text:'问'},{role:'assistant' as const,text:'答'},{role:'user' as const,text:'再问'}];assert.equal(await generate(openai,'test-secret','人物设定',turns,new AbortController().signal),'中转回复');assert.equal(await generate(gemini,'test-secret','人物设定',turns,new AbortController().signal),'官方回复');}finally{globalThis.fetch=original;}
});
test('model lists, service errors, and stop requests are handled without exposing server bodies',async()=>{
 const original=globalThis.fetch;try{
 globalThis.fetch=async()=>Response.json({models:[{name:'models/usable',supportedGenerationMethods:['generateContent']},{name:'models/embed',supportedGenerationMethods:['embedContent']}]});assert.deepEqual(await listModels(gemini,'key',new AbortController().signal),['usable']);
 globalThis.fetch=async()=>new Response('secret from server',{status:401});await assert.rejects(()=>generate(openai,'key','system',[{role:'user',text:'问'}],new AbortController().signal),e=>e instanceof Error&&e.message.includes('401')&&!e.message.includes('secret from server'));
 globalThis.fetch=async()=>Response.json({choices:[{message:{content:''}}]});await assert.rejects(()=>generate(openai,'key','system',[],new AbortController().signal),/没有返回正文/);
 const c=new AbortController();c.abort();globalThis.fetch=async()=>{throw Error('aborted');};await assert.rejects(()=>generate(openai,'key','system',[],c.signal),/停止或超时/);
 }finally{globalThis.fetch=original;}
 assert.throws(()=>normalizeBase({...openai,baseUrl:'https://example.test/v1?key=secret'}));
});

test('SSE streaming handles split UTF8 and preserves partial output on interruption',async()=>{
 const original=globalThis.fetch;
 function response(text:string){const bytes=new TextEncoder().encode(text);return new Response(new ReadableStream({start(c){for(let i=0;i<bytes.length;i+=3)c.enqueue(bytes.slice(i,i+3));c.close();}}),{headers:{'content-type':'text/event-stream'}});}
 try{
 globalThis.fetch=async(_url,init)=>{assert.equal(JSON.parse(init!.body as string).stream,true);return response('data: {"choices":[{"delta":{"content":"你好"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"世界"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');};
 let partial='';assert.equal(await generate(openai,'key','人物',[],new AbortController().signal,t=>partial=t),'你好世界');assert.equal(partial,'你好世界');
 globalThis.fetch=async()=>response('data: {"choices":[{"delta":{"content":"已收到"}}]}\n\n');
 partial='';await assert.rejects(()=>generate(openai,'key','人物',[],new AbortController().signal,t=>partial=t),/提前结束/);assert.equal(partial,'已收到');
 globalThis.fetch=async()=>response('data: {"candidates":[{"content":{"parts":[{"text":"思考","thought":true},{"text":"回答"}]},"finishReason":"STOP"}]}\n\n');
 assert.equal(await generate(gemini,'key','人物',[{role:'user',text:'问'}],new AbortController().signal,()=>{}),'回答');
 }finally{globalThis.fetch=original;}
});

test('HTTP 503 auto-retries with backoff for non-stream and SSE stream, respects abort, and never retries 401',async()=>{
 const original=globalThis.fetch;
 try{
  // Non-stream: two 503s then 200
  let calls=0;const statuses:string[]=[];
  globalThis.fetch=async()=>{calls++;return calls<3?new Response('overloaded',{status:503}):Response.json({choices:[{message:{content:'重试成功'}}]});};
  const out=await generate(openai,'key','sys',[{role:'user',text:'hi'}],new AbortController().signal,undefined,undefined,m=>statuses.push(m),[5,5,5]);
  assert.equal(out,'重试成功');assert.equal(calls,3);assert.equal(statuses.length,2);assert.ok(statuses[0].includes('503'));

  // SSE stream: one 503 then SSE stream 200
  calls=0;
  globalThis.fetch=async()=>{
   calls++;
   if(calls===1)return new Response('busy',{status:503});
   return new Response('data: {"choices":[{"delta":{"content":"流式重试成功"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
  };
  let streamed='';
  const streamOut=await generate(openai,'key','sys',[{role:'user',text:'hi'}],new AbortController().signal,t=>streamed=t,undefined,undefined,[5,5]);
  assert.equal(streamOut,'流式重试成功');assert.equal(streamed,'流式重试成功');assert.equal(calls,2);

  // Abort during 503 backoff stops immediately
  calls=0;const ac=new AbortController();
  globalThis.fetch=async()=>{calls++;return new Response('busy',{status:503});};
  const pending=generate(openai,'key','sys',[{role:'user',text:'hi'}],ac.signal,undefined,undefined,()=>ac.abort(),[5000]);
  await assert.rejects(()=>pending,/停止或超时/);
  assert.equal(calls,1);

  // 401 never retries
  calls=0;
  globalThis.fetch=async()=>{calls++;return new Response('denied',{status:401});};
  await assert.rejects(()=>generate(openai,'key','sys',[{role:'user',text:'hi'}],new AbortController().signal,undefined,undefined,undefined,[5,5]),/401/);
  assert.equal(calls,1);
 }finally{globalThis.fetch=original;}
});

test('generate logs thinking config and thoughtsTokenCount for non-stream and MAX_TOKENS stream responses',async()=>{
 const original=globalThis.fetch;
 try{
  clearLogs();
  const g4:ModelConfig={...gemini,model:'gemini-4-hydrogen',reasoningEffort:'xhigh'};
  globalThis.fetch=async()=>Response.json({
   candidates:[{content:{parts:[{text:'非流式回答'}]},finishReason:'STOP'}],
   usageMetadata:{thoughtsTokenCount:512},
  });
  assert.equal(await generate(g4,'synthetic-gemini-key','sys',[{role:'user',text:'hi'}],new AbortController().signal),'非流式回答');
  let logs=listLogs(20);
  const reqLog=logs.find(l=>l.event==='model.request');
  assert.equal(reqLog?.meta?.thinking,'Gemini thinkingLevel=XHIGH（由 xhigh 映射）');
  const resLog=logs.find(l=>l.event==='model.response');
  assert.equal(resLog?.meta?.thoughtsTokenCount,512);

  clearLogs();
  const sseBody='data: {"candidates":[{"content":{"parts":[{"text":"思考...","thought":true}]},"finishReason":"MAX_TOKENS"}],"usageMetadata":{"thoughtsTokenCount":4096}}\n\ndata: [DONE]\n\n';
  globalThis.fetch=async()=>new Response(sseBody,{headers:{'content-type':'text/event-stream'}});
  await assert.rejects(()=>generate(g4,'synthetic-gemini-key','sys',[{role:'user',text:'hi'}],new AbortController().signal,()=>{}),/上限|没有返回正文|终止/);
  logs=listLogs(20);
  const streamResLog=logs.find(l=>l.event==='model.response');
  assert.equal(streamResLog?.meta?.thoughtsTokenCount,4096);
  assert.equal(streamResLog?.meta?.finishReason,'MAX_TOKENS');
 }finally{globalThis.fetch=original;clearLogs();}
});
