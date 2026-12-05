import {createConversation,type ConversationOptions} from './memory/conversations';
import {isDataImageUri,storeDataUrlAsBlob} from './blob-store';
import {attachHistoryBook} from './history-book';
import {rollbackCoreStateOnDelete} from './psychology/core-adapter';
import {embeddedWorld} from './card-world';
import type {CardDraft} from './character-card';
import {Repository} from '../data/repository';
import {stamp,duplicateName,type ChapterHistory,type Character,type Session,type Persona,type WorldEntry,type Project,type Chapter,type Message,type RecordEntity} from '../core/models';
export class Workspace {
 constructor(readonly repository:Repository){}
 async character(name:string,description:string){const all=await this.repository.list();return this.repository.put({...stamp('character'),kind:'character',name:duplicateName(name,all.filter((x):x is Character=>x.kind==='character'&&!x.deletedAt).map(x=>x.name)),description} as Character);}
 async createCharacter(draft:CardDraft){if(!draft.name.trim())throw Error('请填写人物名称。');const avatar=isDataImageUri(draft.avatar)?await storeDataUrlAsBlob(this.repository,draft.avatar):draft.avatar;const all=await this.repository.list();const character={...draft,avatar,...stamp('character'),kind:'character' as const,name:duplicateName(draft.name.trim(),all.filter((c):c is Character=>c.kind==='character'&&!c.deletedAt).map(c=>c.name))};const embedded=embeddedWorld(character,all);await this.repository.putMany([{...character,worldBookIds:embedded.worldBookIds,importNotes:[...new Set([...(draft.importNotes??[]),...embedded.notes])]},...embedded.records]);return (await this.repository.list()).find((r):r is Character=>r.kind==='character'&&r.id===character.id)!;}
 async updateCharacter(current:Character,draft:CardDraft){if(!draft.name.trim())throw Error('请填写人物名称。');const avatar=isDataImageUri(draft.avatar)?await storeDataUrlAsBlob(this.repository,draft.avatar):draft.avatar;const all=await this.repository.list();const character={...current,...draft,avatar,id:current.id,revision:current.revision,name:duplicateName(draft.name.trim(),all.filter((c):c is Character=>c.kind==='character'&&!c.deletedAt&&c.id!==current.id).map(c=>c.name))};const embedded=current.worldBookIds===undefined?embeddedWorld(character,all):{worldBookIds:character.worldBookIds??[],notes:current.importNotes??[],records:[]};await this.repository.putMany([{...character,worldBookIds:embedded.worldBookIds,importNotes:[...new Set([...(draft.importNotes??[]),...embedded.notes])]},...embedded.records]);return (await this.repository.list()).find((r):r is Character=>r.kind==='character'&&r.id===current.id)!;}
 async startSession(actor:Character,title:string,background:string,options:ConversationOptions={type:'main'}){const session=await createConversation(this.repository,actor.id,title,background,options);return session;}
 async session(characterId:string,title:string,background:string){const actor=(await this.repository.list()).find(record=>record.id===characterId);const created=attachHistoryBook({...stamp('session'),kind:'session',characterId,title,background},actor?.kind==='character'?actor.name:'角色');await this.repository.putMany([created.book,created.session]);return (await this.repository.list()).find((record):record is Session=>record.kind==='session'&&record.id===created.session.id)!;}
 project(title:string){return this.repository.put({...stamp('project'),kind:'project',title,outline:''} as Project);}
 async chapter(projectId:string,title:string,order?:number){const existing=(await this.repository.list()).filter((r):r is Chapter=>r.kind==='chapter'&&r.projectId===projectId&&!r.deletedAt);const nextOrder=order??existing.reduce((max,item)=>Math.max(max,item.order??-1),-1)+1;return this.repository.put({...stamp('chapter'),kind:'chapter',projectId,title,body:'',outline:'',scene:'',foreshadow:'',notes:'',order:nextOrder} as Chapter);}
 async message(sessionId:string,text:string,role:'user'|'assistant'='user',incomplete=false){const records=await this.repository.list(),last=records.filter((r):r is Message=>r.kind==='message'&&r.sessionId===sessionId).reduce((max,m)=>Math.max(max,Date.parse(m.createdAt??m.updatedAt)||0),0);return this.repository.put({...stamp('message'),kind:'message',sessionId,role,text,incomplete,createdAt:new Date(Math.max(Date.now(),last+1)).toISOString()} as Message);}
 editMessage(message:Message,text:string){if(!text.trim())throw Error('消息不能为空。');return this.repository.put({...message,createdAt:message.createdAt??message.updatedAt,text});}
 async deleteMessage(message:Message){
  const deleted={...message,deletedAt:new Date().toISOString()};
  const records=await this.repository.list();
  const rolledSession=rollbackCoreStateOnDelete(records,message.sessionId,message.id);
  if(rolledSession){await this.repository.putMany([deleted,rolledSession]);return deleted;}
  return this.repository.put(deleted);
 }
 async persona(name:string,description:string,avatar?:string){if(!name.trim())throw Error('请填写人设名称。');const storedAvatar=isDataImageUri(avatar)?await storeDataUrlAsBlob(this.repository,avatar):avatar;const all=await this.repository.list();return this.repository.put({...stamp('persona'),kind:'persona',name:duplicateName(name.trim(),all.filter((r):r is Persona=>r.kind==='persona'&&!r.deletedAt).map(r=>r.name)),description,avatar:storedAvatar} as Persona);}
 async worldEntry(title:string,content:string,category:WorldEntry['category']){if(!title.trim())throw Error('请填写条目名称。');return this.repository.put({...stamp('worldEntry'),kind:'worldEntry',title:title.trim(),content,category,enabled:true} as WorldEntry);}
 async usePersona(session:Session,persona:Persona){if(persona.deletedAt)throw Error('此人设已删除。');return this.repository.put({...session,personaId:persona.id,userName:persona.name,userDescription:persona.description,userAvatar:persona.avatar});}
 async removeRecord(record:Persona|WorldEntry|Session){return this.repository.put({...record,deletedAt:new Date().toISOString()});}
 async sessionSnapshot(session:Session){const records=await this.repository.list();return {format:'narrative-session',version:1,session,character:records.find(r=>r.id===session.characterId),messages:records.filter((r):r is Message=>r.kind==='message'&&r.sessionId===session.id&&!r.deletedAt).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt))};}
 restoreChapter(current:Chapter,history:ChapterHistory){if(history.chapterId!==current.id)throw Error('此历史版本不属于当前章节。');return this.repository.put({...current,title:history.chapter.title,body:history.chapter.body,richBody:history.chapter.richBody},true);}
 async save<T extends RecordEntity>(record:T):Promise<T>{
  let next=record;
  if((next.kind==='character'||next.kind==='persona')&&isDataImageUri(next.avatar)){
   next={...next,avatar:await storeDataUrlAsBlob(this.repository,next.avatar)};
  }else if(next.kind==='session'&&isDataImageUri(next.userAvatar)){
   next={...next,userAvatar:await storeDataUrlAsBlob(this.repository,next.userAvatar)};
  }
  return this.repository.put(next);
 }
}
export function resolvePersona(session:Session,records:RecordEntity[]):Session {
 const actor=records.find(record=>record.kind==='character'&&record.id===session.characterId&&!record.deletedAt);const personaId=session.personaId===undefined&&actor?.kind==='character'?actor.personaId:session.personaId;
 const persona=records.find((r):r is Persona=>r.kind==='persona'&&r.id===personaId&&!r.deletedAt);
 return persona?{...session,userName:persona.name,userDescription:persona.description,userAvatar:persona.avatar}:session;
}
