export interface OwnedMigration {code:string;createdAt:number;expires:number;state:'unfinished'|'ready'}
const prefix='narrative-workbench.migration.';
export function ownedMigrations():OwnedMigration[]{try{const values:OwnedMigration[]=[];for(let i=0;i<localStorage.length;i++){const key=localStorage.key(i);if(!key?.startsWith(prefix))continue;try{const task=JSON.parse(localStorage.getItem(key)??'null') as OwnedMigration;if(task&&/^[a-f0-9]{32}$/.test(task.code)&&task.expires>Date.now()&&['unfinished','ready'].includes(task.state))values.push(task);}catch{}}return values.sort((a,b)=>b.createdAt-a.createdAt);}catch{return [];}}
export function rememberMigration(task:OwnedMigration){try{localStorage.setItem(prefix+task.code,JSON.stringify(task));}catch{}window.dispatchEvent(new Event('migration-tasks-changed'));}
export function forgetMigration(code:string){try{localStorage.removeItem(prefix+code);}catch{}window.dispatchEvent(new Event('migration-tasks-changed'));}
