import {textViews} from './services/message-views';
import {useMemo} from 'react';
import {marked} from 'marked';
import DOMPurify from 'dompurify';
const sharedRenderer=new marked.Renderer();
sharedRenderer.html=({text})=>text.replace(/<\/?(?:UpdateVariable|JSONPatch)\s*>/gi,tag=>tag.replace(/</g,'&lt;').replace(/>/g,'&gt;')).replace(/<(\/?)inner_monologue(?:\s[^>]*)?>/gi,'<$1em>').replace(/<(\/?)scene_(?:location|time)(?:\s[^>]*)?>/gi,'<$1small>').replace(/<\/?(?:正文|content|response|output|story|narrative|text|action_dialogue)(?:\s[^>]*)?>/gi,'');
export function renderMessage(text:string){
 const normalized=text.replace(/(\x60\x60\x60[\s\S]*?\x60\x60\x60|\x60[^\x60]*\x60)|<\/?(?:正文|inner_monologue|action_dialogue|scene_location|scene_time)(?:\s[^>]*)?>/gi,(match,code:string|undefined)=>code??match.replace(/<(\/?)inner_monologue(?:\s[^>]*)?>/gi,'<$1em>').replace(/<(\/?)scene_(?:location|time)(?:\s[^>]*)?>/gi,'<$1small>').replace(/<\/?(?:正文|action_dialogue)(?:\s[^>]*)?>/gi,''));
 const html=DOMPurify.sanitize(marked.parse(normalized,{async:false,breaks:true,gfm:true,renderer:sharedRenderer}),{ALLOWED_TAGS:['p','br','small','strong','b','em','i','s','del','u','blockquote','pre','code','ul','ol','li','hr','h1','h2','h3','h4','table','thead','tbody','tr','th','td','details','summary','span','div'],ALLOWED_ATTR:['open'],ALLOW_DATA_ATTR:false});
 const template=document.createElement('template');template.innerHTML=html;
 const walker=document.createTreeWalker(template.content,NodeFilter.SHOW_TEXT),nodes:Text[]=[];
 while(walker.nextNode()){const node=walker.currentNode as Text;if(!node.parentElement?.closest('pre,code'))nodes.push(node);}
 for(const node of nodes){
  const value=node.textContent??'',pattern=/「[^」\n]*」|“[^”\n]*”|『[^』\n]*』/g;
  const fragment=document.createDocumentFragment();let offset=0;
  for(const match of value.matchAll(pattern)){fragment.append(value.slice(offset,match.index));const speech=document.createElement('span');speech.className='character-speech';speech.textContent=match[0];fragment.append(speech);offset=match.index!+match[0].length;}
  fragment.append(value.slice(offset));node.replaceWith(fragment);
 }
 return template.innerHTML;
}
function stripStreamingCharacterState(text:string):string{
 return text.replace(/<CharacterState>[\s\S]*?(?:<\/CharacterState>|$)/gi,'').trimEnd();
}
export function MessageContent({text,psychology=false}:{text:string;psychology?:boolean}){
 const html=useMemo(()=>{
  const cleaned=psychology?textViews(text,true).display:stripStreamingCharacterState(text);
  return renderMessage(cleaned);
 },[text,psychology]);
 return <div className="message-body" dangerouslySetInnerHTML={{__html:html}}/>;
}
