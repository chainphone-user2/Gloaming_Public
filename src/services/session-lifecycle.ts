import {cancelMemoryExtraction} from './memory/extraction';
import type {Repository} from '../data/repository';
import type {Session,Character} from '../core/models';
import {newId} from '../core/id';
export type LifecycleAction='end'|'archive'|'reopen';
export async function transitionSession(repository:Repository,expected:Session,action:LifecycleAction,reason:string){
 if(!['end','archive','reopen'].includes(action))throw Error('未知生命周期操作');
 if(typeof reason!=='string'||!reason.trim()||reason.length>2000)throw Error('请填写1至2000字符的操作原因');
 await repository.command(records=>{
  const session=records.find((r):r is Session=>r.kind==='session'&&r.id===expected.id&&!r.deletedAt);if(!session||session.revision!==expected.revision)throw Error('会话已变化，请重新打开操作面板');
  const character=records.find((r):r is Character=>r.kind==='character'&&r.id===session.characterId&&!r.deletedAt);if(!character)throw Error('人物不存在');
  const from=session.branchState??'active',to=action==='end'?'ended':action==='archive'?'archived':'active';if(from===to)return [];
  if(action==='end'&&from!=='active')throw Error('只有进行中的会话可以结束');
  if(action==='reopen'&&session.conversationType==='main'&&(character.mainSessionId!==session.id||character.mainlineEpoch!==session.mainlineEpoch))throw Error('这条主线已被替代，不能直接重新开启。请继续当前主线，或从旧记录创建小剧场；历史epoch保持原值');
  if(action==='reopen'&&session.conversationType==='main'&&records.some(r=>r.kind==='session'&&r.characterId===session.characterId&&r.conversationType==='main'&&r.id!==session.id&&!r.deletedAt&&(r.branchState??'active')!=='archived'))throw Error('另一条人物主线仍占用主线身份，未重新开启');
  return [lifecycleUpdate(session,action,to,reason)];
 },{idleSessions:[expected.id]});
 if(action!=='reopen')cancelMemoryExtraction(expected.id);
 return (await repository.list()).find((r):r is Session=>r.kind==='session'&&r.id===expected.id)!;
}

export function lifecycleUpdate(session:Session,action:LifecycleAction,to:'active'|'ended'|'archived',reason:string):Session{
 const entry:NonNullable<Session['lifecycle']>['transitions'][number]={id:newId(),action,from:session.branchState??'active',to,at:new Date().toISOString(),reason:reason.trim(),sourceRevision:session.revision};
 return {...session,branchState:to,lifecycle:{version:1,transitions:[...(session.lifecycle?.transitions??[]),entry].slice(-128)}};
}
