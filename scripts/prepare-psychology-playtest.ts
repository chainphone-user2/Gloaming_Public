import 'fake-indexeddb/auto';
import {mkdir,writeFile} from 'node:fs/promises';
import {Repository} from '../src/data/repository';import {Workspace} from '../src/services/workspace';
import {stamp,type WorldBook,type WorldEntry} from '../src/core/models';
import {demoPsychologyConfig,savePsychologyConfig} from '../src/services/psychology';
import {parsePreset} from '../src/services/preset';import {exportSnapshot,parseSnapshot} from '../src/services/snapshot';
const dir=process.env.PSYCHOLOGY_TEST_DIRECTORY??'psychology-test-20261115',port=Number(process.env.PSYCHOLOGY_TEST_PORT??8935);await mkdir(dir,{recursive:true});
const repo=new Repository('psychology-fixture-'+crypto.randomUUID()),workspace=new Workspace(repo);
try{
 const actor=await workspace.character('心理验收角色｜成年灯塔管理员','你是成年灯塔管理员。说话简洁，基础人物资料不因心理变量变化而自动修改。');
 const book=await repo.put({...stamp('worldBook'),kind:'worldBook',title:'心理验收世界书',enabled:true,binding:'manual'} as WorldBook);
 const initial=await repo.put({...stamp('worldEntry'),kind:'worldEntry',bookId:book.id,title:'[InitVar]心理初始状态',enabled:false,category:'setting',content:'Elias:\n  trust: [75, "信任；0到100；单轮最多2"]\n  current_emotion: ["平静", "即时情绪"]',simpleRulesConfirmed:true} as WorldEntry);
 const condition=await repo.put({...stamp('worldEntry'),kind:'worldEntry',bookId:book.id,title:'情绪条件提示',enabled:true,mode:'always',placement:'before',category:'setting',content:`<%{const mood=getvar('stat_data.Elias.current_emotion[0]',{scope:'message',defaults:'未知'});%>当前情绪=<%=mood%>。<%if(mood==='放松'){%>表现可稍放松，但不能自动增加长期信念。<%}}%>`,simpleRulesConfirmed:true} as WorldEntry);
 const config={...demoPsychologyConfig(),enabled:true,initialEntryIds:[initial.id]};
 for(const [title,candidate] of [['01 从这里开始',false],['02 长期候选确认',true],['03 另一个会话隔离',false]] as const){let session=await workspace.session(actor.id,title,'灯塔资料室');session=await workspace.save({...session,worldBookIds:[book.id]});await savePsychologyConfig(repo,session,{...config,rules:config.rules.map(r=>candidate&&r.path==='Elias.autonomy_acceptance'?{...r,frozen:false}:r)});}
 const preset=parsePreset({prompts:[{identifier:'main',name:'心理状态模板',content:`模板读取：情绪=<%=getvar('stat_data.Elias.current_emotion[0]',{scope:'message',defaults:'缺失'})%>；信任=<%=getvar('stat_data.Elias.trust[0]',{scope:'message',defaults:0})%>。请围绕用户输入回复。`},{identifier:'charDescription',marker:true},{identifier:'worldInfoBefore',marker:true},{identifier:'chatHistory',marker:true},{identifier:'worldInfoAfter',marker:true}]});preset.name='心理验收｜状态与条件模板';preset.blocks[0].template=true;preset.templateSources=['world:'+condition.id];
 await repo.setSetting('promptPreset',preset);await repo.setSetting('presetLibrary',{activeId:'psychology-demo',items:[{id:'psychology-demo',preset}]});await repo.setSetting('modelConfig',{kind:'openai',baseUrl:`http://127.0.0.1:${port}/psychology-demo/v1`,model:'psychology-local-demo',stream:false,contextTokens:131072,maxTokens:2048});
 const snapshot=parseSnapshot(await exportSnapshot(repo));await writeFile(dir+'/psychology-fixture.json',JSON.stringify(snapshot,null,2));await writeFile(dir+'/psychology-config.json',JSON.stringify(config,null,2));console.log(JSON.stringify({records:snapshot.records.length,presets:1,sessions:3,output:dir}));
}finally{await repo.close();}
