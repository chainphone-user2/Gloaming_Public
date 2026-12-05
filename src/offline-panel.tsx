import {useEffect,useState} from 'react';
import {
  offlineState,
  onOfflineChange,
  checkOfflineUpdate,
  installOfflineApp,
  requestPersistentStorage,
  storageInfo,
  repairOfflineCache,
} from './services/offline-app';

export function OfflinePanel({hideStorageSummary = false}: {hideStorageSummary?: boolean} = {}) {
  const [state, State] = useState(offlineState);
  useEffect(() => onOfflineChange(() => State(offlineState())), []);
  const size = (bytes?: number) => (bytes === undefined ? '未知' : (bytes / 1024 / 1024).toFixed(1) + ' MB');

  return (
    <section className="inline-panel">
      <h3>离线缓存与持久保护</h3>
      <p role="status">
        {state.message} · {state.online ? '网络已连接' : '当前离线'}
      </p>
      <p className="hint">
        离线版本：{state.version ?? '尚未就绪'}
        {!hideStorageSummary && ` · 本地已用：${size(state.usage)} / 配额：${size(state.quota)} · 持久保护：${state.persisted ? '已获准' : '未获准或不支持'}`}
      </p>
      <div className="inline-actions-row">
        <button type="button" onClick={() => void installOfflineApp()}>
          {state.installable ? '安装到主屏幕' : '查看安装方法'}
        </button>
        <button type="button" onClick={() => void checkOfflineUpdate()}>
          检查应用更新
        </button>
        <button type="button" onClick={() => void requestPersistentStorage()}>
          申请持久存储保护
        </button>
        <button type="button" onClick={() => void repairOfflineCache()}>
          修复离线文件
        </button>
        {!hideStorageSummary && (
          <button type="button" onClick={() => void storageInfo()}>
            刷新状态
          </button>
        )}
      </div>
      {state.update && (
        <p role="status">
          新版本已下载。请先保存草稿，再关闭此地址的所有页面和应用窗口，重新打开后即可启用新版本。
        </p>
      )}
      <p className="hint">
        离线就绪后可随时打开查看和编辑本机资料；清除浏览器站点数据会一并移除资料，持久保护不能替代定期导出备份。
      </p>
    </section>
  );
}
