import test from 'node:test';
import assert from 'node:assert/strict';
import {providerBase,listModels,generate,type ModelConfig} from '../src/services/provider';

const official:ModelConfig={kind:'gemini',baseUrl:'https://generativelanguage.googleapis.com/v1beta',model:'gemini-test',geminiTransport:'workbench',stream:false};

test('official workbench transport uses its same-origin proxy at production, LAN and arbitrary ports',()=>{
 const previous=Object.getOwnPropertyDescriptor(globalThis,'window');
 try{
  for(const port of ['8790','8791','8973','8989','443','']){
   Object.defineProperty(globalThis,'window',{value:{location:{port}},configurable:true});
   assert.equal(providerBase(official,false),'/official-gemini/v1beta');
   assert.equal(providerBase({...official,geminiTransport:undefined},false),'/official-gemini/v1beta');
   assert.equal(providerBase({...official,geminiTransport:'direct'},true),official.baseUrl);
   assert.equal(providerBase({...official,baseUrl:'https://example.test/v1beta'},false),'https://example.test/v1beta');
   assert.equal(providerBase({...official,kind:'openai'},false),official.baseUrl);
  }
 }finally{if(previous)Object.defineProperty(globalThis,'window',previous);else Reflect.deleteProperty(globalThis,'window');}
});

test('8973 model list, test/nonstream generation and streaming all honor workbench and direct selection',async()=>{
 const previous=Object.getOwnPropertyDescriptor(globalThis,'window'),originalFetch=globalThis.fetch;
 const calls:{url:string;key:string|null}[]=[];
 try{
  Object.defineProperty(globalThis,'window',{value:{location:{port:'8973'}},configurable:true});
  globalThis.fetch=async(input,init)=>{
   const url=String(input);calls.push({url,key:new Headers(init?.headers).get('x-goog-api-key')});
   if(url.endsWith('/models'))return Response.json({models:[{name:'models/gemini-test',supportedGenerationMethods:['generateContent']}]});
   const data={candidates:[{content:{parts:[{text:'ok'}]},finishReason:'STOP'}]};
   return url.includes('streamGenerateContent')?new Response('data: '+JSON.stringify(data)+'\n\n',{headers:{'Content-Type':'text/event-stream'}}):Response.json(data);
  };
  for(const transport of ['workbench','direct'] as const){
   const config={...official,geminiTransport:transport},prefix=transport==='workbench'?'/official-gemini/v1beta':official.baseUrl;
   assert.deepEqual(await listModels(config,'test-placeholder',AbortSignal.timeout(2000)),['gemini-test']);
   assert.equal(await generate(config,'test-placeholder','system',[{role:'user',text:'test'}],AbortSignal.timeout(2000)),'ok');
   let streamed='';assert.equal(await generate({...config,stream:true},'test-placeholder','system',[{role:'user',text:'test'}],AbortSignal.timeout(2000),value=>streamed=value),'ok');assert.equal(streamed,'ok');
   assert.deepEqual(calls.slice(-3).map(item=>item.url),[prefix+'/models',prefix+'/models/gemini-test:generateContent',prefix+'/models/gemini-test:streamGenerateContent?alt=sse']);
  }
  assert.ok(calls.every(call=>call.key==='test-placeholder'));
 }finally{globalThis.fetch=originalFetch;if(previous)Object.defineProperty(globalThis,'window',previous);else Reflect.deleteProperty(globalThis,'window');}
});
