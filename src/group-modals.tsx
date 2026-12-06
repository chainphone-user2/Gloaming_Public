import { useMemo, useState } from 'react';
import { createDefaultGroupConfig, type GroupConfig, type GroupMemberConfig } from './core/group';
import type { Character, Session, WorldBook } from './core/models';
import { Icon } from './icon';
import { Modal } from './modal';
import { getDisplayMediaUrl } from './services/blob-store';
import { deriveMemberBrief } from './services/group-chat';

export interface SelectOption {
  id: string;
  name: string;
  model?: string;
}

export interface GroupForkSource {
  session: Session;
  sourceCharacter: Character;
  messageCount: number;
  summaryCount: number;
}

interface GroupCreateModalProps {
  characters: Character[];
  worldBooks: WorldBook[];
  presetOptions: SelectOption[];
  modelProfileOptions: SelectOption[];
  globalModelLabel?: string;
  forkSource?: GroupForkSource;
  busy?: boolean;
  onClose: () => void;
  onCreate: (input: {
    title: string;
    background: string;
    memberIds: string[];
    worldBookIds: string[];
    allowCharacterMentions: boolean;
    maxAutoRelayHops: number;
  }) => Promise<boolean>;
}

function describeInheritedConfig(
  character: Character,
  presetOptions: SelectOption[],
  modelProfileOptions: SelectOption[],
  globalModelLabel?: string,
) {
  const model = character.modelProfileId
    ? modelProfileOptions.find(m => m.id === character.modelProfileId)
    : undefined;
  const preset = character.presetId
    ? presetOptions.find(p => p.id === character.presetId)
    : undefined;
  const modelText = model ? (model.model?.trim() || model.name) : (globalModelLabel || '全局默认模型');
  const presetText = preset ? preset.name : '全局默认预设';
  return `${modelText} · ${presetText}`;
}

export function GroupCreateModal(props: GroupCreateModalProps) {
  const fork = props.forkSource;
  const lockedCharId = fork?.sourceCharacter.id;
  const [title, setTitle] = useState(() => (fork ? `${fork.session.title} · 群聊` : ''));
  const [background, setBackground] = useState(() => (fork ? (fork.session.background ?? '') : ''));
  const [selectedIds, setSelectedIds] = useState<string[]>(() => (lockedCharId ? [lockedCharId] : []));
  const [worldBookIds, setWorldBookIds] = useState<string[]>([]);
  const [allowCharacterMentions, setAllowCharacterMentions] = useState(false);
  const [maxAutoRelayHops, setMaxAutoRelayHops] = useState(2);
  const [search, setSearch] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const manualBooks = useMemo(
    () => props.worldBooks.filter(b => !b.deletedAt && b.binding === 'manual' && !b.historyForSessionId),
    [props.worldBooks],
  );

  const filteredChars = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return props.characters;
    return props.characters.filter(
      c => c.name.toLowerCase().includes(q) || (c.description ?? '').toLowerCase().includes(q),
    );
  }, [props.characters, search]);

  const charById = useMemo(() => new Map(props.characters.map(c => [c.id, c])), [props.characters]);

  const toggleMember = (id: string) => {
    if (lockedCharId && id === lockedCharId) return;
    setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const toggleBook = (id: string) => {
    setWorldBookIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const handleSubmit = async () => {
    if (selectedIds.length < 2 || submitting) return;
    setSubmitting(true);
    try {
      const ok = await props.onCreate({
        title: title.trim(),
        background: background.trim(),
        memberIds: selectedIds,
        worldBookIds,
        allowCharacterMentions,
        maxAutoRelayHops,
      });
      if (ok) props.onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const modalTitle = fork ? '拉人转群聊（派生新群聊）' : '新建群聊';

  return (
    <Modal label={modalTitle} onClose={props.onClose}>
      <div className="heading">
        <h2>{modalTitle}</h2>
        <button type="button" onClick={props.onClose}>关闭</button>
      </div>
      {fork ? (
        <div className="group-relay-box" style={{ marginBottom: 10 }}>
          <p className="hint" style={{ margin: 0 }}>
            <strong>原单聊「{fork.session.title}」将完整保留不受影响。</strong>
            新群聊为轻量剧场模式，仅继承 <b>{fork.messageCount} 条纯对话</b>
            {fork.summaryCount > 0 ? <> 与 <b>{fork.summaryCount} 段纯会话总结</b>（写入独立群总结书）</> : ''}
            ，不继承也不产生弧光、心理/属性状态或单人主线记忆。请至少再选择 1 位角色加入同台：
          </p>
        </div>
      ) : (
        <p className="hint">
          选择 2 位及以上人物卡（含游吟诗人/旁白卡）同台接力。默认各自沿用人物卡绑定的模型、预设与私有世界书，建群后也可在群管理中临时覆盖。
        </p>
      )}

      <div className="group-form-stack">
        <label className="group-field">
          <span>群聊名称（留空自动生成）</span>
          <input
            value={title}
            onChange={e => setTitle(e.target.value)}
            placeholder="例如：雨夜酒馆、旧城茶会"
          />
        </label>

        <label className="group-field">
          <span>本局开场前提 / 公共场景（选填）</span>
          <textarea
            rows={3}
            value={background}
            onChange={e => setBackground(e.target.value)}
            placeholder="交代大家此刻身处何地、为何聚在一起……"
          />
        </label>

        <div className="group-field">
          <div className="group-section-head">
            <span>选择群成员（已选 {selectedIds.length} 人，勾选顺序即「全员一轮」接力顺序）</span>
            {props.characters.length > 6 && (
              <input
                className="group-inline-search"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="筛选角色…"
                aria-label="筛选角色"
              />
            )}
          </div>

          {selectedIds.length > 0 && (
            <div className="group-selected-order" aria-label="已选接力顺序">
              {selectedIds.map((id, idx) => {
                const c = charById.get(id);
                if (!c) return null;
                const isLocked = lockedCharId === id;
                return (
                  <span key={id} className="group-order-item">
                    {idx + 1}. {c.name}{isLocked ? '（原主角）' : ''}
                    {!isLocked && (
                      <button
                        type="button"
                        aria-label={`移除 ${c.name}`}
                        onClick={() => toggleMember(id)}
                      >
                        ×
                      </button>
                    )}
                  </span>
                );
              })}
            </div>
          )}

          <div className="group-picker-list">
            {filteredChars.map(char => {
              const checked = selectedIds.includes(char.id);
              const orderIdx = selectedIds.indexOf(char.id);
              const isLocked = lockedCharId === char.id;
              const avatarUrl = getDisplayMediaUrl(char.avatar);
              const inherited = describeInheritedConfig(
                char,
                props.presetOptions,
                props.modelProfileOptions,
                props.globalModelLabel,
              );
              return (
                <button
                  key={char.id}
                  type="button"
                  className={'group-picker-row' + (checked ? ' is-picked' : '')}
                  aria-pressed={checked}
                  disabled={isLocked}
                  onClick={() => toggleMember(char.id)}
                >
                  <span className="group-picker-check" aria-hidden="true">
                    {checked ? orderIdx + 1 : ''}
                  </span>
                  {avatarUrl ? (
                    <img className="group-picker-avatar" src={avatarUrl} alt="" referrerPolicy="no-referrer" />
                  ) : (
                    <span className="group-picker-avatar is-fallback">{char.name.slice(0, 1)}</span>
                  )}
                  <span className="group-picker-main">
                    <span className="group-picker-title">
                      <b>{char.name}</b>
                      {isLocked && <span className="group-role-note"> · 原会话主角</span>}
                      {char.cardRole === 'bard' && <span className="group-role-note"> · 游吟诗人</span>}
                      {char.cardRole === 'director' && <span className="group-role-note"> · 导演卡</span>}
                    </span>
                    <small className="group-picker-meta">{inherited}</small>
                  </span>
                </button>
              );
            })}
            {!filteredChars.length && <p className="hint">没有匹配的人物卡。</p>}
          </div>
        </div>

        {manualBooks.length > 0 && (
          <div className="group-field">
            <span>群公共世界书（全员共享，选填）</span>
            <div className="group-book-list">
              {manualBooks.map(book => {
                const active = worldBookIds.includes(book.id);
                return (
                  <label key={book.id} className="group-check-row">
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={() => toggleBook(book.id)}
                    />
                    <span>{book.title}</span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        <div className="group-field group-relay-box">
          <label className="group-check-row">
            <input
              type="checkbox"
              checked={allowCharacterMentions}
              onChange={e => setAllowCharacterMentions(e.target.checked)}
            />
            <span>允许角色间通过 [[@角色名]] 自动交棒接力（默认关闭，用户 @角色 始终可用）</span>
          </label>
          {allowCharacterMentions && (
            <label className="group-inline-select">
              <span>连续自动接力上限：</span>
              <select
                value={maxAutoRelayHops}
                onChange={e => setMaxAutoRelayHops(Number(e.target.value))}
              >
                {[1, 2, 3, 4].map(n => (
                  <option key={n} value={n}>{n} 棒</option>
                ))}
              </select>
            </label>
          )}
        </div>

        <div className="inline-actions-row">
          <button
            type="button"
            className="btn-primary"
            disabled={selectedIds.length < 2 || submitting || props.busy}
            onClick={() => void handleSubmit()}
          >
            {submitting
              ? (fork ? '正在派生群聊…' : '正在创建…')
              : (fork ? `派生并进入群聊（${selectedIds.length} 人）` : `创建群聊（${selectedIds.length} 人）`)}
          </button>
          <button type="button" onClick={props.onClose}>取消</button>
        </div>
      </div>
    </Modal>
  );
}

interface GroupManageModalProps {
  session: Session;
  characters: Character[];
  worldBooks: WorldBook[];
  presetOptions: SelectOption[];
  modelProfileOptions: SelectOption[];
  globalModelLabel?: string;
  busy?: boolean;
  onClose: () => void;
  onSave: (patch: {
    title: string;
    background: string;
    groupConfig: GroupConfig;
    worldBookIds: string[];
  }) => Promise<boolean>;
}

export function GroupManageModal(props: GroupManageModalProps) {
  const initialConfig = useMemo<GroupConfig>(
    () =>
      props.session.groupConfig
        ? structuredClone(props.session.groupConfig)
        : createDefaultGroupConfig(props.characters.slice(0, 2).map(c => c.id)),
    [props.session.id, props.session.groupConfig, props.characters],
  );

  const [title, setTitle] = useState(() => props.session.title);
  const [background, setBackground] = useState(() => props.session.background ?? '');
  const [members, setMembers] = useState<GroupMemberConfig[]>(() => initialConfig.members);
  const [allowCharacterMentions, setAllowCharacterMentions] = useState(
    () => Boolean(initialConfig.allowCharacterMentions),
  );
  const [maxAutoRelayHops, setMaxAutoRelayHops] = useState(() => initialConfig.maxAutoRelayHops ?? 2);
  const [worldBookIds, setWorldBookIds] = useState<string[]>(() => props.session.worldBookIds ?? []);
  const [addingCharId, setAddingCharId] = useState('');
  const [expandedMemberId, setExpandedMemberId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const charById = useMemo(() => new Map(props.characters.map(c => [c.id, c])), [props.characters]);
  const memberIdSet = useMemo(() => new Set(members.map(m => m.characterId)), [members]);
  const addableChars = useMemo(
    () => props.characters.filter(c => !c.deletedAt && !memberIdSet.has(c.id)),
    [props.characters, memberIdSet],
  );
  const manualBooks = useMemo(
    () => props.worldBooks.filter(b => !b.deletedAt && b.binding === 'manual' && !b.historyForSessionId),
    [props.worldBooks],
  );

  const updateMember = (characterId: string, patch: Partial<GroupMemberConfig>) => {
    setMembers(prev => prev.map(m => (m.characterId === characterId ? { ...m, ...patch } : m)));
  };

  const moveMember = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= members.length) return;
    setMembers(prev => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const removeMember = (characterId: string) => {
    if (members.length <= 2) return;
    setMembers(prev => prev.filter(m => m.characterId !== characterId));
  };

  const replaceMember = (oldCharacterId: string, newCharacterId: string) => {
    if (!newCharacterId || memberIdSet.has(newCharacterId)) return;
    setMembers(prev =>
      prev.map(m =>
        m.characterId === oldCharacterId
          ? {
              ...m,
              characterId: newCharacterId,
              present: true,
              muted: false,
              overrideModelProfileId: null,
              overridePresetId: null,
            }
          : m,
      ),
    );
    setExpandedMemberId(newCharacterId);
  };

  const addMember = () => {
    if (!addingCharId || memberIdSet.has(addingCharId)) return;
    setMembers(prev => [
      ...prev,
      {
        characterId: addingCharId,
        present: true,
        muted: false,
        knownFromSequence: 1,
        notes: '',
        overrideModelProfileId: null,
        overridePresetId: null,
      },
    ]);
    setAddingCharId('');
  };

  const handleSave = async () => {
    if (members.length < 2 || saving) return;
    setSaving(true);
    try {
      const nextConfig: GroupConfig = {
        ...initialConfig,
        version: 1,
        members,
        allowCharacterMentions,
        maxAutoRelayHops: Math.min(4, Math.max(1, Math.round(maxAutoRelayHops))),
      };
      const ok = await props.onSave({
        title: title.trim() || props.session.title,
        background: background.trim(),
        groupConfig: nextConfig,
        worldBookIds,
      });
      if (ok) props.onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal label="群聊管理" onClose={props.onClose}>
      <div className="heading">
        <h2>群聊管理</h2>
        <button type="button" onClick={props.onClose}>关闭</button>
      </div>

      <div className="group-form-stack">
        <label className="group-field">
          <span>群聊名称</span>
          <input value={title} onChange={e => setTitle(e.target.value)} />
        </label>

        <label className="group-field">
          <span>公共场景前提</span>
          <textarea rows={2} value={background} onChange={e => setBackground(e.target.value)} />
        </label>

        <div className="group-field">
          <div className="group-section-head">
            <span>群成员与接力顺序（{members.length} 人）</span>
          </div>

          <div className="group-manage-members">
            {members.map((member, index) => {
              const char = charById.get(member.characterId);
              const avatarUrl = getDisplayMediaUrl(char?.avatar);
              const isPresent = member.present !== false;
              const isMuted = Boolean(member.muted);
              const isExpanded = expandedMemberId === member.characterId;
              const hasOverride = Boolean(member.overrideModelProfileId || member.overridePresetId);
              const inheritedLabel = char
                ? describeInheritedConfig(
                    char,
                    props.presetOptions,
                    props.modelProfileOptions,
                    props.globalModelLabel,
                  )
                : '角色已删除';
              const autoBrief = deriveMemberBrief({ notes: '' }, char);

              return (
                <div
                  key={member.characterId}
                  className={'group-member-card' + (!isPresent ? ' is-away' : '')}
                >
                  <div className="group-member-head">
                    <div className="group-member-id">
                      {avatarUrl ? (
                        <img className="group-picker-avatar" src={avatarUrl} alt="" referrerPolicy="no-referrer" />
                      ) : (
                        <span className="group-picker-avatar is-fallback">
                          {(char?.name ?? '?').slice(0, 1)}
                        </span>
                      )}
                      <div className="group-picker-main">
                        <span className="group-picker-title">
                          <b>{char?.name ?? '已删除角色'}</b>
                          {char?.cardRole === 'bard' && <span className="group-role-note"> · 游吟诗人</span>}
                          {char?.cardRole === 'director' && <span className="group-role-note"> · 导演卡</span>}
                          {hasOverride && <span className="group-override-mark"> · 已临时覆盖</span>}
                        </span>
                        <small className="group-picker-meta">
                          {isPresent ? '在场' : '暂离'} · {isMuted ? '静音' : '可接力'} · {inheritedLabel}
                        </small>
                      </div>
                    </div>

                    <div className="group-member-controls">
                      <button
                        type="button"
                        className="group-mini-btn"
                        disabled={index === 0}
                        title="上移发言顺序"
                        aria-label="上移发言顺序"
                        onClick={() => moveMember(index, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="group-mini-btn"
                        disabled={index === members.length - 1}
                        title="下移发言顺序"
                        aria-label="下移发言顺序"
                        onClick={() => moveMember(index, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className={'group-mini-btn' + (isExpanded ? ' is-active' : '')}
                        onClick={() => setExpandedMemberId(isExpanded ? null : member.characterId)}
                      >
                        {isExpanded ? '收起' : '配置'}
                      </button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="group-member-detail">
                      <div className="group-toggle-strip">
                        <label className="group-check-row">
                          <input
                            type="checkbox"
                            checked={isPresent}
                            onChange={e => updateMember(member.characterId, { present: e.target.checked })}
                          />
                          <span>当前在场</span>
                        </label>
                        <label className="group-check-row">
                          <input
                            type="checkbox"
                            checked={isMuted}
                            onChange={e => updateMember(member.characterId, { muted: e.target.checked })}
                          />
                          <span>静音（不参与「全员一轮」和自动接力）</span>
                        </label>
                      </div>

                      <label className="group-sub-field">
                        <span>给其他在场成员看的一句话公开简介（留空自动提取）</span>
                        <input
                          value={member.notes ?? ''}
                          placeholder={autoBrief}
                          onChange={e => updateMember(member.characterId, { notes: e.target.value })}
                        />
                      </label>

                      {(() => {
                        const missingModelOverride = Boolean(
                          member.overrideModelProfileId &&
                            !props.modelProfileOptions.some(opt => opt.id === member.overrideModelProfileId),
                        );
                        const missingPresetOverride = Boolean(
                          member.overridePresetId &&
                            !props.presetOptions.some(opt => opt.id === member.overridePresetId),
                        );
                        return (
                          <div className="group-override-grid">
                            <label className="group-sub-field">
                              <span>群内临时模型（仅本群生效）</span>
                              <select
                                value={member.overrideModelProfileId ?? ''}
                                onChange={e =>
                                  updateMember(member.characterId, {
                                    overrideModelProfileId: e.target.value || null,
                                  })
                                }
                              >
                                <option value="">跟随人物卡</option>
                                {missingModelOverride && member.overrideModelProfileId && (
                                  <option value={member.overrideModelProfileId}>
                                    （原覆盖模型已删除，将自动回退）
                                  </option>
                                )}
                                {props.modelProfileOptions.map(opt => (
                                  <option key={opt.id} value={opt.id}>
                                    {opt.name}{opt.model ? ` (${opt.model})` : ''}
                                  </option>
                                ))}
                              </select>
                              {missingModelOverride && (
                                <small className="hint">原覆盖模型已删除，建议切回「跟随人物卡」或改选其他模型。</small>
                              )}
                            </label>

                            <label className="group-sub-field">
                              <span>群内临时预设（仅本群生效）</span>
                              <select
                                value={member.overridePresetId ?? ''}
                                onChange={e =>
                                  updateMember(member.characterId, {
                                    overridePresetId: e.target.value || null,
                                  })
                                }
                              >
                                <option value="">跟随人物卡</option>
                                {missingPresetOverride && member.overridePresetId && (
                                  <option value={member.overridePresetId}>
                                    （原覆盖预设已删除，将自动回退）
                                  </option>
                                )}
                                {props.presetOptions.map(opt => (
                                  <option key={opt.id} value={opt.id}>
                                    {opt.name}
                                  </option>
                                ))}
                              </select>
                              {missingPresetOverride && (
                                <small className="hint">原覆盖预设已删除，建议切回「跟随人物卡」或改选其他预设。</small>
                              )}
                            </label>
                          </div>
                        );
                      })()}

                      {members.length > 2 ? (
                        <div className="group-member-footer">
                          <button
                            type="button"
                            className="group-remove-btn"
                            onClick={() => removeMember(member.characterId)}
                          >
                            <Icon name="trash" /> 移出群聊
                          </button>
                        </div>
                      ) : !char ? (
                        <div className="group-member-footer">
                          {addableChars.length > 0 ? (
                            <label className="group-inline-select">
                              <span>替换已删除成员：</span>
                              <select
                                aria-label="替换已删除成员"
                                value=""
                                onChange={e => {
                                  if (e.target.value) replaceMember(member.characterId, e.target.value);
                                }}
                              >
                                <option value="">选择其他人物卡替换…</option>
                                {addableChars.map(c => (
                                  <option key={c.id} value={c.id}>
                                    {c.name}{c.cardRole === 'bard' ? '（游吟诗人）' : c.cardRole === 'director' ? '（导演卡）' : ''}
                                  </option>
                                ))}
                              </select>
                            </label>
                          ) : (
                            <small className="hint">
                              当前仅剩 2 位成员；请先在下方拉入或新建其他人物卡后，再移除已删除成员。
                            </small>
                          )}
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {addableChars.length > 0 && (
            <div className="group-add-member-row">
              <select
                aria-label="选择要加入群聊的人物卡"
                value={addingCharId}
                onChange={e => setAddingCharId(e.target.value)}
              >
                <option value="">＋ 拉入更多人物卡…</option>
                {addableChars.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.name}{c.cardRole === 'bard' ? '（游吟诗人）' : c.cardRole === 'director' ? '（导演卡）' : ''}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!addingCharId}
                onClick={addMember}
              >
                加入
              </button>
            </div>
          )}
        </div>

        <div className="group-field group-relay-box">
          <label className="group-check-row">
            <input
              type="checkbox"
              checked={allowCharacterMentions}
              onChange={e => setAllowCharacterMentions(e.target.checked)}
            />
            <span>允许角色间通过 [[@角色名]] 自动交棒接力</span>
          </label>
          {allowCharacterMentions && (
            <label className="group-inline-select">
              <span>单回合最大连续接力：</span>
              <select
                value={maxAutoRelayHops}
                onChange={e => setMaxAutoRelayHops(Number(e.target.value))}
              >
                {[1, 2, 3, 4].map(n => (
                  <option key={n} value={n}>{n} 棒</option>
                ))}
              </select>
            </label>
          )}
          <small className="hint">
            用户发消息时输入 @角色名 点名回复始终生效；开启此开关后，角色也可在剧情需要时主动把话头交给下一位在场成员。
          </small>
        </div>

        {manualBooks.length > 0 && (
          <div className="group-field">
            <span>群公共世界书（所有发言人共享；各角色私有世界书自动隔离加载）</span>
            <div className="group-book-list">
              {manualBooks.map(book => {
                const active = worldBookIds.includes(book.id);
                return (
                  <label key={book.id} className="group-check-row">
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={() =>
                        setWorldBookIds(prev =>
                          prev.includes(book.id) ? prev.filter(id => id !== book.id) : [...prev, book.id],
                        )
                      }
                    />
                    <span>{book.title}</span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        <div className="inline-actions-row">
          <button
            type="button"
            className="btn-primary"
            disabled={members.length < 2 || saving || props.busy}
            onClick={() => void handleSave()}
          >
            {saving ? '保存中…' : '保存群聊设置'}
          </button>
          <button type="button" onClick={props.onClose}>取消</button>
        </div>
      </div>
    </Modal>
  );
}
