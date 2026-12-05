import type {Session} from '../core/models';

export function assertStateReady(session:Session){
 if(session.candidateRecovery)throw Error('回复版本状态待恢复：'+session.candidateRecovery.reason+'；请先核对恢复或点击一键确认基线');
 if(session.stateBase?.state==='needs-recovery')throw Error('固定状态底本待恢复：'+(session.stateBase.reason??'请先核对状态基线'));
}
export function clearRecovery(session:Session,...domains:('auxiliary'|'psychology'|'macros')[]){
 if(!session.candidateRecovery)return undefined;const result={...session.candidateRecovery};for(const domain of domains)delete result[domain];return result.auxiliary||result.psychology||result.macros?result:undefined;
}
