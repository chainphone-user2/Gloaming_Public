import type {VariableValue,Variables} from '../../core/auxiliary';
import type {PsychologyConfig,PsychologyOperation} from '../../core/psychology';
export type MvuSchema={type:'object'|'array'|'string'|'number'|'boolean'|'any';properties?:Record<string,MvuSchema>;elementType?:MvuSchema;extensible?:boolean;recursiveExtensible?:boolean;required?:boolean;template?:VariableValue;strictTemplate?:boolean;concatTemplateArray?:boolean;strictSet?:boolean};
const object=(v:unknown):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const tuple=(v:unknown):v is [VariableValue,string]=>Array.isArray(v)&&v.length===2&&typeof v[1]==='string';
const marker='$__META_EXTENSIBLE__$';
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
export function assertMvuSchema(input:unknown,depth=0):asserts input is MvuSchema {
 if(depth>32||!object(input)||!['object','array','string','number','boolean','any'].includes(input.type))throw Error('MVU schema节点类型无效或过深');
 const common=['type','required'],containers=['extensible','recursiveExtensible','template'],flags=depth===0?['strictTemplate','concatTemplateArray','strictSet']:[];
 const allowed=[...common,...flags,...(['object','array'].includes(input.type)?containers:[]),...(input.type==='object'?['properties']:input.type==='array'?['elementType']:[])];
 for(const k of Object.keys(input))if(!allowed.includes(k))throw Error('不支持的MVU schema关键字：'+k+'；标准JSON Schema/Zod不是本格式');
 for(const k of ['required','extensible','recursiveExtensible','strictTemplate','concatTemplateArray','strictSet'])if(input[k]!==undefined&&typeof input[k]!=='boolean')throw Error('MVU schema开关必须是布尔值：'+k);
 if(input.type==='object'){if(!object(input.properties))throw Error('MVU object缺少properties');for(const [k,v] of Object.entries(input.properties)){if(['__proto__','constructor','prototype'].includes(k))throw Error('禁止schema危险字段');assertMvuSchema(v,depth+1);}}
 if(input.type==='array')assertMvuSchema(input.elementType,depth+1);
}
/** Mirrors pinned MVU generation; mutates only the caller-owned clone. */
export function inferMvuSchema(data:any,old?:MvuSchema,parentRecursive=false):MvuSchema {
 if(Array.isArray(data)){
  const prior=old?.type==='array'?old:undefined;let extensible=prior?.extensible===true,recursive=prior?.recursiveExtensible===true||parentRecursive,template=prior?.template;
  const i=data.findIndex(x=>object(x)&&(x as Record<string,unknown>).$arrayMeta===true&&Object.hasOwn(x,'$meta'));
  if(i>=0){const meta=data[i].$meta;if(meta.extensible!==undefined)extensible=meta.extensible;if(meta.template!==undefined)template=meta.template;data.splice(i,1);}
  const m=data.indexOf(marker);if(m>=0){extensible=true;data.splice(m,1);}
  return {type:'array',extensible:extensible||parentRecursive,recursiveExtensible:recursive,elementType:data.length?inferMvuSchema(data[0],prior?.elementType,recursive):{type:'any'},...(template!==undefined?{template:structuredClone(template)}:{})};
 }
 if(object(data)){
  const prior=old?.type==='object'?old:undefined,meta=data.$meta??{},extensible=prior?.extensible===true||meta.extensible===true||meta.recursiveExtensible===true||parentRecursive,recursive=prior?.recursiveExtensible===true||parentRecursive||meta.recursiveExtensible===true;
  const schema:MvuSchema={type:'object',properties:{},extensible,recursiveExtensible:recursive},template=meta.template!==undefined?meta.template:prior?.template;
  if(template!==undefined)schema.template=structuredClone(template);delete data.$meta;
  for(const [k,v] of Object.entries(data)){const child=prior?.properties?.[k],required=child?.required??(Array.isArray(meta.required)&&meta.required.includes(k)?true:!extensible);schema.properties![k]={...inferMvuSchema(v,child,extensible&&recursive),required};}
  return schema;
 }
 return {type:typeof data==='string'?'string':typeof data==='number'?'number':typeof data==='boolean'?'boolean':'any'};
}
/** Lodash JSON merge subset: objects recurse; arrays overlay by index. */
export function mergeMvuObjects(base:any,value:any):any {
 const out=structuredClone(base);
 for(const [k,v] of Object.entries(value??{})){if(['__proto__','constructor','prototype'].includes(k))throw Error('模板危险键');const old=out[k];out[k]=Array.isArray(v)?mergeMvuObjects(Array.isArray(old)?old:[],v):object(v)?mergeMvuObjects(object(old)?old:{},v):structuredClone(v);}
 return out;
}
export function applyMvuTemplate(value:VariableValue,template:VariableValue|undefined,strict=false,concat=true):VariableValue {
 if(!template)return structuredClone(value);const vo=object(value),va=Array.isArray(value),ta=Array.isArray(template);
 if(vo&&!ta)return mergeMvuObjects(object(template)?template:{},value);
 if(va&&ta)return concat?[...structuredClone(value),...structuredClone(template)]:mergeMvuObjects(template,value);
 if(((vo||va)&&ta!==va)||(!vo&&!va&&object(template)))return structuredClone(value);
 if(!vo&&!va&&ta)return strict?structuredClone(value):concat?[structuredClone(value),...structuredClone(template)]:mergeMvuObjects(template,[value]);
 return structuredClone(value);
}
function get(root:any,keys:string[]){let v=root;for(const k of keys)v=v&&typeof v==='object'&&Object.hasOwn(v,k)?v[k]:undefined;return v;}
function schemaAt(schema:MvuSchema,data:any,keys:string[]):MvuSchema|undefined {
 let node:MvuSchema|undefined=schema,current=data;
 for(const k of keys){if(!node)return;let next:MvuSchema|undefined;
  if(node.type==='array'&&/^\d+$/.test(k))next=node.elementType;
  else if(node.type==='object'){next=node.properties?.[k];if(!next&&node.extensible){const seed=node.template!==undefined?structuredClone(node.template):structuredClone(current?.[k]??null);next=inferMvuSchema(seed,undefined,node.recursiveExtensible===true);}}
  node=next;current=current?.[k];
 }
 return node;
}
export function reviewedSchema(config:PsychologyConfig):MvuSchema|undefined {if(!config.schemaConversion)return;assertMvuSchema(config.initialSchema);return config.initialSchema;}
/** Structural topology check. Primitive bounds/types remain native field-rule checks. */
export function checkMvuStructure(data:Variables,config:PsychologyConfig){const root=reviewedSchema(config);if(!root)return;
 const visit=(value:any,node:MvuSchema,path:string,depth:number)=>{if(depth>32)throw Error('MVU状态结构过深');
  if(node.type==='object'){if(!object(value))throw Error('MVU对象类型不符：'+path);for(const [k,child] of Object.entries(node.properties??{}))if(child.required&&!Object.hasOwn(value,k))throw Error('MVU必需字段不能删除：'+path+'/'+k);
   for(const [k,v] of Object.entries(value)){let child=node.properties?.[k];if(!child){if(!node.extensible)throw Error('MVU封闭对象不允许新增：'+path+'/'+k);const seed=structuredClone(node.template??v);child=inferMvuSchema(seed,undefined,node.recursiveExtensible===true);}visit(v,child,path+'/'+k,depth+1);}
  }else if(node.type==='array'){if(!Array.isArray(value))throw Error('MVU数组类型不符：'+path);const values=!root.strictSet&&tuple(value)&&!Array.isArray(value[0])?[value[0]]:value;for(const [i,v] of values.entries()){const child=node.elementType!;if(child.type==='object'||child.type==='array')visit(v,child,path+'/'+i,depth+1);}}
  else if(node.type!=='any'&&node.type!==typeof value)throw Error('MVU字段类型不符：'+path);
 };
 visit(data,root,'',0);
}
export function prepareMvuOperation(data:Variables,operation:PsychologyOperation,keys:string[],config:PsychologyConfig):PsychologyOperation {
 const root=reviewedSchema(config);if(!root)return operation;const op=structuredClone(operation),raw=get(data,keys);
 const target=op.index!==undefined?[...keys,String(op.index)]:op.op==='insert'&&Array.isArray(raw)?[...keys,String(raw.length)]:keys;
 const permission=(path:string[],remove=false)=>{if(path.some(k=>['__proto__','constructor','prototype'].includes(k)))throw Error('禁止MVU危险路径');const parentPath=path.slice(0,-1),parent=schemaAt(root,data,parentPath),container=get(data,parentPath),key=path.at(-1)!;
  if(!parent)throw Error('MVU父结构未声明');
  if(parent.type==='array'){if(!parent.extensible)throw Error('MVU封闭数组不允许插入或删除');}
  else if(parent.type==='object'){if(remove&&parent.properties?.[key]?.required)throw Error('MVU必需字段不能删除：'+path.join('.'));if(!Object.hasOwn(container??{},key)&&!parent.extensible)throw Error('MVU封闭对象不允许新增：'+path.join('.'));}
  else throw Error('MVU目标父级不是容器');return parent;
 };
 if(op.op==='set'&&raw===undefined)throw Error('MVU set路径必须已存在；新增使用insert');
 if(op.op==='insert'){
  if(object(raw)&&op.index===undefined){const node=schemaAt(root,data,keys);if(!node?.extensible)throw Error('MVU封闭对象不允许两参数合并');if(!object(op.value))throw Error('MVU对象合并必须提供对象');}
  else {const parent=permission(target);if(op.value!==undefined)op.value=cleanMvuMetadata(applyMvuTemplate(op.value,parent.template,root.strictTemplate??false,root.concatTemplateArray??true));}
 }
 if(op.op==='remove')permission(target,true);
 if(op.op==='move'){permission(keys);if(!op.from)throw Error('move缺少from');const source=op.from.startsWith('/')?op.from.slice(1).split('/').map(x=>x.replace(/~1/g,'/').replace(/~0/g,'~')):op.from.replace(/\[(\d+)\]/g,'.$1').split('.');if(source[0]==='stat_data')source.shift();permission(source,true);}
 // Container replacement must not bypass array/required permissions.
 if(op.op==='set'||op.op==='move'){const node=schemaAt(root,data,keys);if(node?.type==='array'&&!node.extensible&&Array.isArray(raw)&&Array.isArray(op.value)&&raw.length!==op.value.length)throw Error('MVU封闭数组不能通过set改变长度');}
 return op;
}
export function hasMvuMetadata(value:unknown):boolean {if(Array.isArray(value))return value.some(v=>v===marker||hasMvuMetadata(v));return object(value)&&Object.entries(value).some(([k,v])=>['$meta','$schema','$arrayMeta'].includes(k)||hasMvuMetadata(v));}

export function checkMvuTransition(before:Variables,after:Variables,config:PsychologyConfig){const root=reviewedSchema(config);if(!root)return;
 const walk=(a:any,b:any,node:MvuSchema,path:string[])=>{if(same(a,b))return;
  if(node.type==='array'&&Array.isArray(a)&&Array.isArray(b)){if(!node.extensible&&a.length!==b.length)throw Error('MVU封闭数组不能通过祖先替换改变长度：'+path.join('.'));for(let i=0;i<Math.min(a.length,b.length);i++)walk(a[i],b[i],node.elementType!,[...path,String(i)]);}
  if(node.type==='object'&&object(a)&&object(b))for(const key of new Set([...Object.keys(a),...Object.keys(b)])){let child=node.properties?.[key];if(!child){if(!Object.hasOwn(a,key)&&!node.extensible)throw Error('MVU封闭对象不能通过祖先替换新增');const seed=structuredClone(node.template??a[key]??b[key]??null);child=inferMvuSchema(seed,undefined,node.recursiveExtensible===true);}if(!Object.hasOwn(b,key)&&child.required)throw Error('MVU必需字段不能通过祖先替换删除');if(Object.hasOwn(a,key)&&Object.hasOwn(b,key))walk(a[key],b[key],child,[...path,key]);}
 };walk(before,after,root,[]);
}

export function cleanMvuMetadata(value:VariableValue):VariableValue {if(Array.isArray(value))return value.filter(x=>x!==marker&&!(object(x)&&(x as Record<string,unknown>).$arrayMeta===true&&Object.hasOwn(x,'$meta'))).map(cleanMvuMetadata);if(object(value)){const out:Variables={};for(const [k,v] of Object.entries(value))if(k!=='$meta')out[k]=cleanMvuMetadata(v);return out;}return value;}
