import type {Character,Session} from '../core/models';
export const supportedMacros=new Set(['user','char','group','personality','scenario']);
export function expandMacros(text:string,actor:Character,story:Session,userName='User'):string {
 if(!text||!text.includes('{{'))return text;
 const values:Record<string,string>={user:story.userName?.trim()||userName,char:actor.name,group:actor.name,personality:actor.personality??'',scenario:story.background||actor.scenario||''};
 return text.replace(/{{\s*([a-z]+)\s*}}/gi,(original,name:string)=>Object.hasOwn(values,name.toLowerCase())?values[name.toLowerCase()]:original);
}
export function expandDisplayMacros(text:string,charName:string,userName:string):string {
 if(!text||!text.includes('{{'))return text;
 const safeUser=userName.trim()||'User';
 const safeChar=charName.trim()||'Assistant';
 return text.replace(/{{\s*(user|char)\s*}}/gi,(_,name:string)=>name.toLowerCase()==='user'?safeUser:safeChar);
}
export function unknownMacros(text:string):string[]{return [...new Set((text.match(/{{[\s\S]*?}}/g)??[]).filter(token=>!supportedMacros.has(token.slice(2,-2).trim().toLowerCase())))];}
