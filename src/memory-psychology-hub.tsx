import type { Session } from './core/models';
import { Icon } from './icon';

export interface MemoryPsychologyHubProps {
  session?: Session;
  liteMode?: boolean;
  onSwitchToFullMode?: () => void;
  onOpenMemory: () => void;
  onOpenMemoryBook?: () => void;
  onOpenRetrieval?: () => void;
  onOpenArc: () => void;
  onOpenRag: () => void;
  onOpenWorld: () => void;
  onOpenData: () => void;
}

export function MemoryPsychologyHub({
  session,
  liteMode = false,
  onOpenMemory,
  onOpenMemoryBook,
  onOpenRetrieval,
  onOpenArc,
  onOpenRag,
  onOpenWorld,
}: MemoryPsychologyHubProps) {
  const noSession = !session;

  return (
    <div className="left-hub-panel">
      <div className="heading">
        <div>
          <small>{session ? `当前会话：${session.title}` : '未选择会话（部分功能需先打开对话）'}</small>
          <h2>记忆与性格</h2>
        </div>
      </div>

      <div className="hub-section">
        <h3>{liteMode ? '常用记忆' : '记忆与检索'}</h3>
        <button type="button" className="hub-item-btn" disabled={noSession} onClick={onOpenMemoryBook ?? onOpenMemory}>
          <Icon name="book" />
          <span><b>记忆书</b><small>{liteMode ? '查看当前会话的记忆与特别标记' : '当前会话记忆书、主线/小剧场归属、来源楼层与特别记忆'}</small></span>
        </button>
        <button type="button" className="hub-item-btn" disabled={noSession} onClick={onOpenMemory}>
          <Icon name="note" />
          <span><b>按楼层总结</b><small>{liteMode ? '一键生成或查看对话阶段总结' : '范围预览、模型草稿、替换差异、连续任务与自动总结设置'}</small></span>
        </button>
        {!liteMode && (
          <>
            <button type="button" className="hub-item-btn" onClick={onOpenRetrieval ?? onOpenRag}>
              <Icon name="search" />
              <span><b>检索与召回</b><small>BM25、Echo、向量与重排设置及实际召回预览</small></span>
            </button>
            <button type="button" className="hub-item-btn" onClick={onOpenWorld}>
              <Icon name="sliders" />
              <span><b>词典与世界书索引</b><small>查看世界书条目词典、触发词与索引状态</small></span>
            </button>
          </>
        )}
      </div>

      {session?.isGroup ? (
        <div className="hub-section">
          <h3>轻量剧场群聊</h3>
          <p className="hint" style={{ margin: '4px 0 0' }}>
            群聊仅使用纯对话历史与独立总结世界书，不启用也不产生人物弧光、心理模块或属性状态。
          </p>
        </div>
      ) : (
        <div className="hub-section">
          <h3>{liteMode ? '人物状态' : '性格与成长'}</h3>
          <button type="button" className="hub-item-btn" disabled={noSession} onClick={onOpenArc}>
            <Icon name="brain"/><span><b>角色心境与成长</b><small>即时心理与属性、长期目标与成长</small></span>
          </button>
        </div>
      )}
    </div>
  );
}
