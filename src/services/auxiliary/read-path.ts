const forbidden=new Set(['__proto__','constructor','prototype']);
/** Own-property data paths only; never reads methods from object prototypes. */
export function readPath(root:unknown,path:string):unknown {
 const parts=path.match(/\[(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\]|[^.[\]]+/g)??[];
 let value:unknown=root;
 for(let key of parts){
  if(key.startsWith('[')){key=key.slice(1,-1);if(key[0]==='"'){try{key=JSON.parse(key);}catch{return undefined;}}else{key=key.slice(1,-1).replace(/\\'/g,"'");}}
  if(forbidden.has(key)||!value||typeof value!=='object'||!Object.hasOwn(value,key))return undefined;
  value=(value as Record<string,unknown>)[key];
 }
 return parts.length?value:undefined;
}
