import { useState } from 'react';
import { Modal } from './modal';
import type { Session, RecordEntity, Message } from './core/models';
import type { Repository } from './data/repository';
import { validSources } from './services/auxiliary';
import { actualValue, emptyPsychologyConfig } from './services/psychology/data';
import { arcProjection } from './services/arc/state';

export function PsychologyPanel({ session, records, repository, onChanged, onClose, onOpenAdvanced, onOpenArc }: {
 session: Session; records: RecordEntity[]; repository: Repository; onChanged: () => Promise<void>;
 onClose: () => void; onOpenAdvanced?: () => void; onOpenArc?: () => void;
}) {
 const [busy, setBusy] = useState(false);
 const [notice, setNotice] = useState('');
 const state = session.auxiliary?.message.stat_data ?? {};
 const fields: Array<{ path: string; name: string; value: string; description: string }> = [];
 function visit(value: unknown, path: string[] = []) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
   for (const [key, child] of Object.entries(value)) visit(child, [...path, key]);
   return;
  }
  const rule = session.psychology?.rules.find(r => r.path === path.join('.'));
  const labels: Record<string, string> = { trust: '信任', current_emotion: '当前情绪', autonomy_acceptance: '自主接受度', family_belief: '家庭信念', emotional_defense: '情绪防御' };
  const raw = actualValue(value as never);
  fields.push({ path: path.join('.'), name: labels[path.at(-1)!] ?? path.at(-1) ?? '状态', value: typeof raw === 'object' ? '结构化状态（在辅助变量与宏中查看）' : String(raw ?? '未设置'), description: rule?.description ?? (Array.isArray(value) && typeof value[1] === 'string' ? value[1] : '') });
 }
 visit(state);
 const hasLegacyDemo = session.psychology?.ruleVersion === '心理示例-1' || 'Elias' in (state as Record<string, unknown>);
 const history = records.filter((r): r is Message => r.kind === 'message' && r.sessionId === session.id && !r.deletedAt && !!r.psychologyReport).sort((a, b) => (b.storySequence ?? 0) - (a.storySequence ?? 0));
 const latest = history[0]?.psychologyReport;
 const messages: Record<string, string> = { unchanged: '本轮没有有效的心理更新，保持原状态；正文中的情绪描写不会自动变成变量。', applied: '本轮心理更新已经通过校验并保存。', proposed: '本轮长期变化尚待人工确认。', rejected: '本轮更新未通过规则，状态没有改变。', incomplete: '更新内容不完整，尚未生效。' };
 const stale = session.auxiliary && !validSources(session.auxiliary.sources, records, session.id);
 const growth = arcProjection(records, session);
 return <Modal label="人物性格状态" onClose={onClose}>
  <div className="heading"><h2>人物性格状态</h2><button disabled={busy} onClick={onClose}>关闭</button></div>
  <p>{!session.psychology?.enabled ? '即时心理变量未启用。人物的长期变化可在“人物弧光”中自动记录。' : stale ? '来源已变化，心理状态暂停使用，请核对后恢复。' : !session.auxiliary?.psychology ? '尚未初始化心理状态。' : latest ? messages[latest.status] : '当前显示已保存的心理状态。'}</p>
  {(session.psychology?.enabled || hasLegacyDemo) && (
   <div className="inline-actions-row">
    {session.psychology?.enabled && (
     <button
      type="button"
      disabled={busy}
      onClick={() => {
       setBusy(true);
       void repository.command(all => {
        const cur = all.find(r => r.kind === 'session' && r.id === session.id && !r.deletedAt);
        if (cur?.kind !== 'session') return [];
        return [{ ...cur, psychology: { ...(cur.psychology ?? emptyPsychologyConfig()), enabled: false } }];
       }).then(() => onChanged()).then(() => setNotice('已停用本会话即时心理模块，不再向 Prompt 注入心理状态合同。')).catch(e => setNotice(String(e))).finally(() => setBusy(false));
      }}
     >
      停用本会话即时心理模块（不注入 Prompt）
     </button>
    )}
    {hasLegacyDemo && (
     <button
      type="button"
      disabled={busy}
      onClick={() => {
       setBusy(true);
       void repository.command(all => {
        const cur = all.find((r): r is Session => r.kind === 'session' && r.id === session.id && !r.deletedAt);
        if (!cur) return [];
        const nextStat = structuredClone((cur.auxiliary?.message.stat_data ?? {}) as import('./core/auxiliary').Variables);
        delete nextStat.Elias;
        return [{
         ...cur,
         psychology: emptyPsychologyConfig(),
         auxiliary: cur.auxiliary ? { ...cur.auxiliary, psychology: undefined, message: { ...cur.auxiliary.message, stat_data: nextStat } } : undefined,
        }];
       }).then(() => onChanged()).then(() => setNotice('已停用并清除旧版「心理示例-1（Elias）」配置与状态。')).catch(e => setNotice(String(e))).finally(() => setBusy(false));
      }}
     >
      停用并清除旧示例（心理示例-1 / Elias）
     </button>
    )}
   </div>
  )}
  {notice && <p role="status" className="hint">{notice}</p>}
  {!fields.length && <p>还没有心理字段。这里不会预填其他人物的示例数据。</p>}
  <dl>{fields.map(field => <div key={field.path}><dt>{field.name}</dt><dd><strong>{field.value}</strong>{field.description && <p className="hint">{field.description}</p>}</dd></div>)}</dl>
  {latest?.status === 'rejected' && <ul>{latest.changes.filter(c => c.status === 'rejected').map((c, i) => <li key={i}>{c.detail}</li>)}</ul>}
  {growth.states.length > 0 && <section><h3>当前长期变化</h3>{growth.states.map(e => <p key={e.id}><b>{e.topic}</b>：{e.state}</p>)}</section>}
  {onOpenArc && <button disabled={busy} onClick={onOpenArc}>查看人物弧光</button>}
  {onOpenAdvanced && <button disabled={busy} onClick={onOpenAdvanced}>辅助变量与宏：心理配置和审核</button>}
  <details><summary>变化来源</summary>{history.slice(0, 20).map(m => <section key={m.id}><p>剧情顺序 {m.storySequence ?? '未登记'} · {messages[m.psychologyReport!.status]}</p><blockquote>{m.text.slice(0, 500)}</blockquote></section>)}</details>
 </Modal>;
}