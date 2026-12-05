import {appendLog} from './app-log';
export interface RequestDiagnostic {requestId:string;provider:string;model:string;operation:string;streaming?:boolean;route:string;inputTurns?:number;contents?:{role:string;parts:number;characters:number}[];systemCharacters?:number;parameters?:Record<string,unknown>;adaptations?:string[];bodyBytes?:number}
function safeToken(value:unknown){return typeof value==='string'&&/^[\w.:[\]/-]{1,160}$/.test(value)?value:undefined;}
export function errorDiagnostic(status:number,data:unknown){
 const error=(data as any)?.error;const message=typeof error?.message==='string'?error.message:typeof error==='string'?error:'';
 let category='unclassified',explanation='服务未提供可识别的参数错误；请结合请求结构和服务请求编号排查。';
 if(/prefill|pre-fill|last (?:message|content|turn).*?(?:user|model|assistant)|end(?:s|ing)? with.*?(?:user|model|assistant)|final.*?(?:assistant|model)/i.test(message)){category='assistant_prefill';explanation='服务拒绝 assistant/model 预填充，或要求最后一条内容为 user。请检查预设中聊天历史之后的 assistant 段落。';}
 else if(/first.*?(?:user|model|assistant)|alternat|consecutive.*role/i.test(message)){category='role_order';explanation='服务要求特定首条角色或 user/model 交替顺序。';}
 else if(/system.*?(?:not supported|unsupported|not enabled)/i.test(message)){category='system_instruction';explanation='当前模型或中转接口不支持 systemInstruction。';}
 else if(/contents.*?(?:empty|required|missing)|content.*must not be empty/i.test(message)){category='empty_contents';explanation='服务认为 contents 为空或缺少必填内容。';}
 else if(/(?:max.?output.?tokens|temperature|top.?p|top.?k|generation.?config|thinking.?budget)/i.test(message)){category='generation_parameters';explanation='服务拒绝生成参数，请核对下方发送的参数和值。';}
 else if(/unknown name|unknown field|invalid json|unrecognized/i.test(message)){category='request_schema';explanation='服务不接受某个请求字段或 JSON 结构。';}
 else if(/token.*(?:limit|exceed|maximum)|too (?:long|large)|context length/i.test(message)){category='context_limit';explanation='服务报告上下文或输入长度超限。';}
 else if(/api.?key.*(?:invalid|expired)|unauthenticated/i.test(message)){category='credentials';explanation='服务报告凭据无效或过期。';}
 else if(/location|region/i.test(message)){category='region';explanation='服务报告当前网络出口地区不可用。';}
 else if(/safety|blocked|prohibited|content.?policy/i.test(message)){category='content_rejection';explanation='服务报告内容拦截。';}
 const fields:string[]=[];for(const detail of Array.isArray(error?.details)?error.details:[])for(const violation of Array.isArray(detail?.fieldViolations)?detail.fieldViolations:[]){const field=safeToken(violation.field);if(field)fields.push(field);}
 const terms=[...new Set(message.match(/\b(?:contents(?:\[\d+\])?(?:\.parts(?:\[\d+\])?(?:\.text)?)?|systemInstruction|generationConfig|temperature|topP|topK|maxOutputTokens|thinkingBudget|INVALID_ARGUMENT|FAILED_PRECONDITION)\b/g)??[])];
 const constraints=[...message.matchAll(/\b(?:between|range|maximum|minimum|at most|at least|less than|greater than)\s*[:=]?\s*-?\d+(?:\.\d+)?(?:\s*(?:and|to|\.\.)\s*-?\d+(?:\.\d+)?)?/gi)].map(match=>match[0]).slice(0,5);
 return {httpStatus:status,apiCode:typeof error?.code==='number'?error.code:undefined,apiStatus:safeToken(error?.status),category,explanation,fields:[...new Set(fields)],technicalTerms:terms,constraints,responseMessagePresent:!!message,responseFormat:error?'structured':'non-json-or-no-error'};
}
export async function modelServiceError(response:Response,diagnostic?:RequestDiagnostic){
 const rawBody=await response.text();let data:unknown;try{data=JSON.parse(rawBody);}catch{}
 const details=errorDiagnostic(response.status,data);const upstreamRequestId=safeToken(response.headers.get('x-request-id')??response.headers.get('x-goog-request-id')??response.headers.get('request-id'));
 const reference=diagnostic?.requestId??'untracked';
 appendLog({level:'error',event:'model.response.error',model:diagnostic?.model,message:`模型返回 HTTP ${response.status} · ${details.category}`,meta:{...diagnostic,...details,upstreamRequestId,responseBody:rawBody}});
 let explanation=details.explanation;if(response.status===401)explanation='请检查 API Key。';else if(response.status===403&&details.category==='unclassified')explanation='请检查 Key 权限、服务开通状态和可用地区。';else if(response.status===429)explanation='可能达到额度或频率限制。';else if(response.status===404)explanation='请检查接口地址与模型名称。';else if(response.status===503)explanation='模型服务暂时过载或不可用。';
 return Error(`模型服务返回 HTTP ${response.status}。${explanation}${details.apiStatus?' ['+details.apiStatus+']':''}${details.fields.length?' 字段：'+details.fields.join('、'):''} 请打开运行日志查看 model.response.error（请求 ${reference}）。${response.status===503&&diagnostic?.operation!=='models'?'已自动重试后仍失败。':'未自动重试。'}`);
}
