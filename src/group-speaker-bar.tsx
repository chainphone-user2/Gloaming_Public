import { Icon } from './icon';
import { getDisplayMediaUrl } from './services/blob-store';
import type { ResolvedGroupMember } from './services/group-chat';

export interface GroupRelayProgress {
  activeSpeakerId: string;
  activeSpeakerName: string;
  step: number;
  total: number;
  mode: 'single' | 'round_robin' | 'mention' | 'auto_relay';
}

interface GroupSpeakerBarProps {
  presentMembers: ResolvedGroupMember[];
  unmutedCount: number;
  busy: boolean;
  generating: boolean;
  readOnly: boolean;
  relayProgress: GroupRelayProgress | null;
  onTriggerSpeaker: (member: ResolvedGroupMember) => void;
  onTriggerRoundRobin: () => void;
  onStop: () => void;
  onOpenManage: () => void;
}

export function GroupSpeakerBar(props: GroupSpeakerBarProps) {
  const { presentMembers, unmutedCount, busy, generating, readOnly, relayProgress } = props;
  const activeId = relayProgress?.activeSpeakerId;
  const isRunning = generating || Boolean(relayProgress);

  return (
    <div className="group-speaker-bar" role="region" aria-label="群聊点名发言条">
      <div className="group-speaker-strip" role="list">
        {presentMembers.map(member => {
          const avatarUrl = getDisplayMediaUrl(member.character?.avatar);
          const isSpeaking = activeId === member.characterId;
          const label = member.muted
            ? `点名 ${member.displayName} 发言（当前已静音，仍可手动点名）`
            : `点名 ${member.displayName} 发言`;

          return (
            <button
              key={member.characterId}
              type="button"
              role="listitem"
              className={
                'group-speaker-chip' +
                (isSpeaking ? ' is-speaking' : '') +
                (member.muted ? ' is-muted' : '')
              }
              disabled={busy || isRunning || readOnly}
              aria-label={label}
              title={label}
              onClick={() => props.onTriggerSpeaker(member)}
            >
              <span className="group-speaker-avatar-wrap">
                {avatarUrl ? (
                  <img
                    className="group-speaker-avatar"
                    src={avatarUrl}
                    alt=""
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <span className="group-speaker-avatar is-fallback">
                    {member.displayName.slice(0, 1)}
                  </span>
                )}
              </span>
              <span className="group-speaker-name">{member.displayName}</span>
            </button>
          );
        })}
        {presentMembers.length === 0 && (
          <button
            type="button"
            className="group-speaker-empty"
            onClick={props.onOpenManage}
          >
            暂无在场成员 · 点击群管理设置
          </button>
        )}
      </div>

      <div className="group-speaker-actions">
        {isRunning ? (
          <button
            type="button"
            className="group-relay-btn is-stop"
            onClick={props.onStop}
            aria-label="停止当前群聊回复"
          >
            <Icon name="stop" />
            <span>
              {relayProgress && relayProgress.total > 1
                ? `停止 (${relayProgress.step}/${relayProgress.total})`
                : '停止'}
            </span>
          </button>
        ) : (
          <button
            type="button"
            className="group-relay-btn"
            disabled={busy || readOnly || unmutedCount === 0}
            title={
              unmutedCount === 0
                ? '所有在场成员均已静音，请先取消静音或直接点头像'
                : `按顺序让 ${unmutedCount} 位未静音在场成员依次发言`
            }
            onClick={props.onTriggerRoundRobin}
          >
            <span>全员一轮</span>
          </button>
        )}
      </div>
    </div>
  );
}
