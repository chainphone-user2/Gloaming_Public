import {useEffect,useState} from 'react';
import {Modal} from './modal';
import {Icon} from './icon';
import {clearLogs,exportLogs,listLogs,type AppLog} from './services/app-log';
import {Repository} from './data/repository';
import {CloudSyncPanel} from './cloud-sync-panel';
import {StorageMaintenancePanel} from './storage-maintenance-panel';

export type SystemPanelTab = 'logs' | 'storage' | 'sync';

export function LogPanel({
  onClose,
  repository = new Repository(),
  initialTab = 'logs',
  isLiteMode = false,
}: {
  onClose: () => void;
  repository?: Repository;
  initialTab?: SystemPanelTab | 'offline';
  isLiteMode?: boolean;
}) {
  const resolveInitialTab = (): SystemPanelTab => {
    const normalized: SystemPanelTab = initialTab === 'offline' ? 'storage' : initialTab;
    if (isLiteMode && normalized === 'logs') return 'storage';
    return normalized;
  };
  const [tab, Tab] = useState<SystemPanelTab>(resolveInitialTab);
  const [levelFilter, LevelFilter] = useState<'all' | 'error' | 'warn' | 'success' | 'info'>('all');
  const [logs, Logs] = useState<AppLog[]>(() => listLogs(300));

  useEffect(() => {
    if (isLiteMode && tab === 'logs') Tab('storage');
  }, [isLiteMode, tab]);

  useEffect(() => {
    const timer = setInterval(() => Logs(listLogs(300)), 1500);
    return () => clearInterval(timer);
  }, []);

  function download() {
    const url = URL.createObjectURL(new Blob([exportLogs()], {type: 'application/json'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = '暮间剧场日志_' + new Date().toISOString().slice(0, 10) + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const visibleLogs = levelFilter === 'all' ? logs : logs.filter(l => l.level === levelFilter);
  const headingTitle = tab === 'sync' ? '云端同步' : tab === 'storage' ? '存储诊断与瘦身' : '运行日志';

  return (
    <Modal label={headingTitle} wide onClose={onClose}>
      <div className={'heading system-panel-heading' + (tab === 'logs' ? ' has-actions' : '')}>
        <div>
          <small>系统维护与同步</small>
          <h2>{headingTitle}</h2>
        </div>
        <div className="log-actions">
          {tab === 'logs' && !isLiteMode && (
            <>
              <button type="button" onClick={() => Logs(listLogs(300))}><Icon name="refresh" /> 刷新</button>
              <button type="button" onClick={download}><Icon name="download" /> 导出</button>
              <button type="button" onClick={() => { if (confirm('清空本机运行日志？')) { clearLogs(); Logs([]); } }}><Icon name="trash" /> 清空</button>
            </>
          )}
          <button type="button" className="icon-close-btn" aria-label="关闭" onClick={onClose}><Icon name="close" /></button>
        </div>
      </div>

      <div className="segmented-tabs" role="tablist" aria-label="系统面板分类">
        <button type="button" role="tab" aria-selected={tab === 'storage'} onClick={() => Tab('storage')}>存储与瘦身</button>
        <button type="button" role="tab" aria-selected={tab === 'sync'} onClick={() => Tab('sync')}>云端同步</button>
        {!isLiteMode && (
          <button type="button" role="tab" aria-selected={tab === 'logs'} onClick={() => Tab('logs')}>运行日志 ({logs.length})</button>
        )}
      </div>

      {tab === 'storage' && (
        <StorageMaintenancePanel
          repository={repository}
          onOpenSync={() => Tab('sync')}
          onLogsCleared={() => Logs([])}
        />
      )}

      {tab === 'sync' && (
        <div className="sync-tab-pane">
          <CloudSyncPanel repository={repository} onOpenStorage={() => Tab('storage')} />
        </div>
      )}

      {tab === 'logs' && (
        <>
          <div className="filter-pills">
            {(['all', 'error', 'warn', 'success', 'info'] as const).map(lv => (
              <button key={lv} type="button" className={levelFilter === lv ? 'is-active' : ''} onClick={() => LevelFilter(lv)}>
                {{all: '全部', error: '错误', warn: '警告', success: '成功', info: '信息'}[lv]}
              </button>
            ))}
          </div>
          <p className="hint">日志保存在当前浏览器，记录请求、响应与运行异常（自动遮蔽 API Key），最多保留最近 300 条。</p>
          {!visibleLogs.length ? (
            <div className="empty">暂无运行日志。</div>
          ) : (
            <div className="log-list">
              {visibleLogs.map(log => (
                <article className={'log-row log-' + log.level} key={log.id}>
                  <div>
                    <b>{log.event}</b>
                    <small>{new Date(log.at).toLocaleString()} · {log.level}{log.model ? ' · ' + log.model : ''}</small>
                  </div>
                  <p>{log.message}</p>
                  {log.meta && (
                    <details>
                      <summary>详细信息</summary>
                      <pre>{JSON.stringify(log.meta, null, 2)}</pre>
                    </details>
                  )}
                </article>
              ))}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
