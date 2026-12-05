import {marked} from 'marked';import type {NativeDisplayKind} from '../../core/preset-adapters';
export type WaveSegment={kind:'text';text:string}|{kind:NativeDisplayKind;body:string;translation?:string;closed:boolean;raw:string};
const names=['wave_plan','wave_mind','wave_options','wave_summary','wave_review','wave_comment','wave_original'];
/** Only the display projection normalizes CRLF, as the existing Markdown renderer does. */
export function nativeWaveSegments(text:string,allowed:readonly NativeDisplayKind[]):WaveSegment[]{if(!allowed.length)return [{kind:'text',text}];const source=text.replace(/\r\n?/g,'\n'),protectedRanges:[number,number][]=[];
 function protect(tokens:any[],raw:string,base:number){let cursor=0;for(const token of tokens){const start=raw.indexOf(token.raw,cursor);if(start<0){protectedRanges.push([base,base+raw.length]);continue;}cursor=start+token.raw.length;if(token.type==='code'||token.type==='codespan')protectedRanges.push([base+start,base+cursor]);else{if(token.tokens)protect(token.tokens,token.raw,base+start);if(token.items)protect(token.items,token.raw,base+start);}}}
 protect(marked.lexer(source),source,0);const protectedAt=(index:number)=>protectedRanges.some(([a,b])=>index>=a&&index<b),lower=source.toLowerCase(),re=new RegExp('<('+names.join('|')+')>','gi'),parts:WaveSegment[]=[];let cursor=0,panels=0;
 const closingAt=(tag:string,start:number)=>{let at=lower.indexOf(tag,start);while(at>=0&&protectedAt(at))at=lower.indexOf(tag,at+tag.length);return at;};
 for(let match=re.exec(source);match;match=re.exec(source)){if(protectedAt(match.index))continue;const tag=match[1].toLowerCase(),kind=(tag==='wave_original'?'wave_bilingual':tag) as NativeDisplayKind;if(!allowed.includes(kind))continue;const start=match.index,bodyStart=start+match[0].length,close='</'+tag+'>';let end=closingAt(close,bodyStart),body='',translation:string|undefined;const closed=end>=0;if(end<0&&kind!=='wave_plan')continue;
  if(kind==='wave_bilingual'){const after=end+close.length,pair=source.slice(after).match(/^\s*<wave_translation>/i);if(!pair)continue;const transStart=after+pair[0].length,transEnd=closingAt('</wave_translation>',transStart);if(transEnd<0)continue;body=source.slice(bodyStart,end);translation=source.slice(transStart,transEnd);end=transEnd+'</wave_translation>'.length;}
  else if(end>=0){body=source.slice(bodyStart,end);end+=close.length;}
  else{const content=closingAt('<content>',bodyStart);end=content<0?source.length:content;body=source.slice(bodyStart,end);}
  if(++panels>100)throw Error('原生显示面板超过100个');if(start>cursor)parts.push({kind:'text',text:source.slice(cursor,start)});parts.push({kind,body,translation,closed,raw:source.slice(start,end)});cursor=end;re.lastIndex=end;
 }
 if(cursor<source.length)parts.push({kind:'text',text:source.slice(cursor)});return parts;
}
export function nativeWaveChoices(body:string){return body.split(/\r?\n/).flatMap(line=>{const match=line.match(/^\s*(?:[1-5][.、)）]|[一二三四五][.、）]|[①②③④⑤])\s*(.{1,1000})$/);return match?[match[1]]:[];}).slice(0,5);}
