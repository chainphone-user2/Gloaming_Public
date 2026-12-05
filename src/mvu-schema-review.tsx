import {useState} from 'react';
import type {PsychologyConfig} from './core/psychology';
import type {WorldEntry} from './core/models';
import {reviewMvuSchema,applyMvuSchemaReview} from './services/psychology/schema-conversion';
export function MvuSchemaReview({config,entries,onApply}:{config:PsychologyConfig;entries:WorldEntry[];onApply:(c:PsychologyConfig)=>void}){
 const [text,Text]=useState(''),[source,Source]=useState<string>(),[confirmed,Confirmed]=useState(false),[status,Status]=useState('');
 const review=text?reviewMvuSchema(text,config):undefined;
 function load(value:string,id?:string){Text(value);Source(id);Confirmed(false);Status('');}
 return <details><summary>MVU声明式结构转换与审核</summary><p>支持JSON/JSON5/YAML数据、$meta、MVU schema、数组扩展标记及对象/数组默认模板。不会执行JavaScript或Zod。先检查，再确认载入配置草稿，最后保存心理配置。</p>
 <label>导入MVU声明文件<input aria-label="导入MVU声明文件" type="file" accept=".json,.json5,.yaml,.yml,.txt" onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void f.text().then(t=>load(t)).catch(err=>Status(String(err)));}}/></label>
 <label>读取初始化世界书<select aria-label="读取MVU初始化世界书" value={source??''} onChange={e=>{const entry=entries.find(x=>x.id===e.target.value);if(entry)load(entry.content,entry.id);}}><option value="">选择来源</option>{entries.map(e=><option key={e.id} value={e.id}>{e.title}</option>)}</select></label>
 <label>MVU声明数据<textarea aria-label="MVU声明数据" rows={8} value={text} onChange={e=>load(e.target.value)}/></label>
 {review&&<><p role="status">{review.compatible?'结构可转换':'转换被阻断'}；字段规则{review.generatedRules.length}项；移除元数据载体{review.removedMetadata}项；既有规则保留{review.conflicts.length}项</p><ul>{review.diagnostics.map((d,i)=><li key={i}>{d.level==='error'?'阻断':'提示'} {d.path}：{d.message}</li>)}</ul><details><summary>转换后初始值与结构</summary><pre>{JSON.stringify({initial:review.initial,schema:review.schema,rules:review.generatedRules},null,2)}</pre></details>
 <label><input type="checkbox" aria-label="确认MVU转换边界" checked={confirmed} onChange={e=>Confirmed(e.target.checked)}/>已核对来源、既有规则保留及原生校验差异；此操作替换配置初始值，已有状态不会自动重置</label>
 <button disabled={!confirmed||!review.compatible} onClick={()=>{try{onApply(applyMvuSchemaReview(text,config,true,source));Confirmed(false);Status('已载入心理配置草稿；尚未保存，已有状态未改写');}catch(err){Status(String(err));}}}>将MVU转换结果载入配置草稿</button></>}
 {status&&<p role="alert">{status}</p>}
 </details>;
}
