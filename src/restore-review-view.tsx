import type {RestoreReview} from './services/restore-review';
import {formatVectorMergeSummary} from './services/vector-transfer';
export function RestoreReviewView({review}:{review:RestoreReview}){
 const sc=review.settingsCounts;
 const hasSettingsCounts=Boolean(sc&&(sc.copy+sc.reuse+sc.skip>0));
 return <section aria-label="恢复身份与来源检查" style={{overflowWrap:'anywhere'}}><h3>恢复身份与来源检查</h3><p>主体记录：新增{review.counts.copy}、复用{review.counts.reuse}、跳过{review.counts.skip}{hasSettingsCounts?`；库与配置项：新增${sc!.copy}、复用${sc!.reuse}${sc!.skip?`、跳过${sc!.skip}`:''}`:''}。检查只读；确认后才写入。</p>{review.vectorPreview&&<p className="hint">已发布向量核对（备份模型 {review.vectorPreview.sourceModel} → 当前模型 {review.vectorPreview.targetModel}）：{formatVectorMergeSummary(review.vectorPreview)}</p>}{review.diagnostics.map((d,i)=><p key={i} role={d.level==='blocked'?'alert':undefined}>{d.level==='blocked'?'阻断':d.level==='review'?'待核对':'说明'} {d.id}：{d.message}</p>)}<details><summary>身份映射与冲突结果（{review.mapping.length}项）</summary><div style={{overflowX:'auto'}}><table><thead><tr><th>类型/名称</th><th>原ID</th><th>目标ID</th><th>处理</th></tr></thead><tbody>{review.mapping.map((m,i)=><tr key={i}><td>{m.kind} {m.name}</td><td>{m.sourceId}</td><td>{m.targetId??'未写入/跳过'}</td><td>{m.action==='copy'?'复制新身份':m.action==='reuse'?'复用同身份同内容':'保留原文件，不导入'}</td></tr>)}</tbody></table></div></details></section>;
}

