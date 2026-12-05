import {useEffect,useState} from 'react';
import type {Repository} from './data/repository';
import {
  listCloudDevices,
  readCloudSyncConflicts,
  writeSyncTransportMode,
  type CloudConflictRecord,
  type CloudDeviceInfo,
} from './services/cloud-sync';
import {cloudSyncRuntime,type CloudRuntimeStatus} from './services/cloud-sync-runtime';
import {readCloudSyncBaseUrl} from './services/endpoints';
import {DismissibleBanner} from './dismissible-notice';

export function CloudSyncPanel({repository,onOpenStorage}:{repository:Repository;onOpenStorage?:()=>void}){
  const [snap,setSnap]=useState<CloudRuntimeStatus>(()=>cloudSyncRuntime.snapshot());
  const [syncBase,setSyncBase]=useState(()=>readCloudSyncBaseUrl());
  const [deviceName,setDeviceName]=useState(()=>typeof navigator!=='undefined'&&/Mobile|Android|iPhone|iPad/i.test(navigator.userAgent)?'我的手机':'我的电脑');
  const [masterKey,setMasterKey]=useState('');
  const [confirmMasterKey,setConfirmMasterKey]=useState('');
  const [passphrase,setPassphrase]=useState('');
  const [recoveryInput,setRecoveryInput]=useState('');
  const [useRecovery,setUseRecovery]=useState(false);
  const [rememberOnDevice,setRememberOnDevice]=useState(true);
  const [devices,setDevices]=useState<CloudDeviceInfo[]>([]);
  const [currentDeviceId,setCurrentDeviceId]=useState('');
  const [conflicts,setConflicts]=useState<CloudConflictRecord[]>([]);
  const [localError,setLocalError]=useState('');
  const [dismissedStatus,setDismissedStatus]=useState('');

  useEffect(()=>{
    let live=true;
    writeSyncTransportMode('cloud');
    cloudSyncRuntime.attach(repository);
    setSnap(cloudSyncRuntime.snapshot());
    const refreshConflicts=()=>void readCloudSyncConflicts(repository,readCloudSyncBaseUrl()).then(list=>{if(live)setConflicts(list);});
    refreshConflicts();
    const unsub=cloudSyncRuntime.subscribe(()=>{setSnap(cloudSyncRuntime.snapshot());refreshConflicts();});
    return()=>{live=false;unsub();};
  },[repository]);

  function exportConflictsJson(){
    const url=URL.createObjectURL(new Blob([JSON.stringify(conflicts,null,2)],{type:'application/json'}));
    const link=document.createElement('a');
    link.href=url;
    link.download='云同步冲突归档_'+new Date().toISOString().slice(0,10)+'.json';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  async function handlePair(){
    setLocalError('');
    setDismissedStatus('');
    try{
      await cloudSyncRuntime.pair({syncBase,masterKey,deviceName});
      setMasterKey('');
    }catch(err){
      setLocalError(err instanceof Error?err.message:String(err));
    }
  }

  async function handleUnlockAndSync(){
    setLocalError('');
    setDismissedStatus('');
    try{
      await cloudSyncRuntime.unlockAndSync({
        passphrase:useRecovery?undefined:passphrase,
        recoveryKey:useRecovery?recoveryInput:undefined,
        confirmMasterKey:confirmMasterKey||undefined,
        rememberOnDevice,
      });
      setPassphrase('');
      setRecoveryInput('');
      setConfirmMasterKey('');
    }catch(err){
      setLocalError(err instanceof Error?err.message:String(err));
    }
  }

  async function handleSyncOnce(pullOnly:boolean){
    setLocalError('');
    setDismissedStatus('');
    try{
      await cloudSyncRuntime.syncNow({pullOnly,fromScheduler:false});
    }catch(err){
      setLocalError(err instanceof Error?err.message:String(err));
    }
  }

  async function handleLoadDevices(){
    setLocalError('');
    setDismissedStatus('');
    try{
      const data=await listCloudDevices({syncBaseUrl:readCloudSyncBaseUrl()});
      setCurrentDeviceId(data.currentDeviceId);
      setDevices(data.devices);
    }catch(err){
      setLocalError(err instanceof Error?err.message:String(err));
    }
  }

  async function handleRevoke(targetDeviceId:string){
    setLocalError('');
    setDismissedStatus('');
    try{
      const isSelf=targetDeviceId===currentDeviceId;
      await cloudSyncRuntime.revokeDevice(targetDeviceId,isSelf);
      if(!isSelf){
        await handleLoadDevices();
      }else{
        setDevices([]);
      }
    }catch(err){
      setLocalError(err instanceof Error?err.message:String(err));
    }
  }

  const busy=snap.running;
  const needConfirmMaster=snap.needsVaultInit&&!snap.hasSessionMasterKey&&!useRecovery;

  return (
    <section className="inline-panel">
      <h3>Cloudflare 云同步（端到端加密）</h3>
      <p className="hint">
        使用免费 Cloudflare Pages + D1 同步单条消息与分块加密图片；服务端仅保存密文，无法读取你的剧情与角色内容。配对主密码与端到端加密口令严格分离，关闭此窗口后前台自动同步仍会继续运行。
      </p>

      <label>
        云端地址（同源部署在 *.pages.dev 时留空即可；跨源仅允许 HTTPS）
        <input
          value={syncBase}
          disabled={busy||snap.paired}
          onChange={e=>setSyncBase(e.target.value)}
          placeholder="留空使用当前同源站点（推荐），或填写 https://你的项目.pages.dev"
        />
      </label>

      {!snap.paired?(
        <div className="cloud-sync-step">
          <h4>第一步：配对本机</h4>
          <label>
            本机名称
            <input value={deviceName} disabled={busy} onChange={e=>setDeviceName(e.target.value)} placeholder="例如 我的手机"/>
          </label>
          <label>
            服务端配对主密码（MASTER_SYNC_KEY）
            <input type="password" value={masterKey} disabled={busy} onChange={e=>setMasterKey(e.target.value)} placeholder="填写在 Cloudflare 环境变量中设置的密码"/>
          </label>
          <button type="button" disabled={busy||!masterKey.trim()} onClick={()=>void handlePair()}>配对本机</button>
        </div>
      ):!snap.unlocked?(
        <div className="cloud-sync-step">
          <h4>第二步：解锁端到端加密（E2EE）</h4>
          <label>
            <input type="checkbox" checked={useRecovery} onChange={e=>setUseRecovery(e.target.checked)}/>
            使用恢复密钥（NWK1-...）解锁
          </label>
          {needConfirmMaster&&(
            <label>
              重新确认配对主密码（用于校验双密钥隔离，不上传）
              <input type="password" value={confirmMasterKey} disabled={busy} onChange={e=>setConfirmMasterKey(e.target.value)} placeholder="重新输入 MASTER_SYNC_KEY 以校验与 E2EE 口令不同"/>
            </label>
          )}
          {useRecovery?(
            <label>
              恢复密钥
              <input type="password" value={recoveryInput} disabled={busy} onChange={e=>setRecoveryInput(e.target.value)} placeholder="NWK1-XXXXXXXX-..."/>
            </label>
          ):(
            <label>
              端到端加密口令（至少 8 位，仅留在本机，绝不上传服务器）
              <input type="password" value={passphrase} disabled={busy} onChange={e=>setPassphrase(e.target.value)} placeholder="输入你的端到端加密口令"/>
            </label>
          )}
          <label>
            <input type="checkbox" checked={rememberOnDevice} disabled={busy} onChange={e=>setRememberOnDevice(e.target.checked)}/>
            在本机记住解锁状态（仅保存不可导出的浏览器密钥，不存明文密码；公用电脑请勿勾选）
          </label>
          <div className="inline-actions-row">
            <button
              type="button"
              disabled={busy||(useRecovery?!recoveryInput.trim():passphrase.trim().length<8||(needConfirmMaster&&!confirmMasterKey.trim()))}
              onClick={()=>void handleUnlockAndSync()}
            >
              解锁并同步
            </button>
            <button type="button" disabled={busy} onClick={()=>void cloudSyncRuntime.resetPairingUi()}>重新配对</button>
          </div>
        </div>
      ):(
        <div className="cloud-sync-step">
          <p className="hint">
            {snap.rememberedOnDevice
              ?'解锁状态：已在本机记住（仅保存不可导出 CryptoKey，刷新或重开 PWA 自动解锁）'
              :'解锁状态：仅当前页面内存解锁（未在本机持久化，刷新后需重新输入口令）'}
          </p>
          <label>
            <input type="checkbox" checked={snap.autoPoll} onChange={e=>cloudSyncRuntime.setAutoPoll(e.target.checked)}/>
            开启前台自动轮询（每 20 秒检查，关闭本弹窗仍持续运行，切到后台自动暂停省电）
          </label>
          <div className="inline-actions-row">
            <button type="button" disabled={busy} onClick={()=>void handleSyncOnce(false)}>立即双向同步</button>
            <button type="button" disabled={busy} onClick={()=>void handleSyncOnce(true)}>仅拉取云端</button>
            <button type="button" disabled={busy} onClick={()=>void cloudSyncRuntime.lockKey()}>锁定密钥</button>
          </div>
          {onOpenStorage&&(
            <div className="inline-actions-row">
              <button type="button" disabled={busy} onClick={onOpenStorage}>前往存储与瘦身（查看云端占用）</button>
            </div>
          )}
          <p>
            云端版本：rev {snap.lastRev}；最近同步：{snap.lastSyncedAt?new Date(snap.lastSyncedAt).toLocaleString():'暂无'}
            {snap.nextRetryAt?`；下次退避重试：${new Date(snap.nextRetryAt).toLocaleTimeString()}`:''}
          </p>
          {snap.lastSummary&&<p className="hint">{snap.lastSummary}</p>}
        </div>
      )}

      {snap.generatedRecovery&&(
        <section className="inline-panel" aria-label="恢复密钥">
          <h4>请务必保存你的恢复密钥</h4>
          <p className="hint">如果忘记端到端加密口令，可用此恢复密钥在任意新设备解锁云端密文；服务端没有备份。</p>
          <code>{snap.generatedRecovery}</code>
          <div className="inline-actions-row">
            <button type="button" onClick={()=>{void navigator.clipboard?.writeText(snap.generatedRecovery);setLocalError('恢复密钥已复制到剪贴板，请妥善保存到密码管理器。');}}>复制恢复密钥</button>
            <button type="button" onClick={()=>cloudSyncRuntime.dismissGeneratedRecovery()}>我已保存，隐藏</button>
          </div>
        </section>
      )}

      {snap.paired&&(
        <details>
          <summary>已配对设备管理与吊销</summary>
          <button type="button" disabled={busy} onClick={()=>void handleLoadDevices()}>刷新设备列表</button>
          {devices.map(dev=>(
            <p key={dev.deviceId}>
              <b>{dev.deviceName}</b>{dev.deviceId===currentDeviceId?'（本机）':''} · 最近活跃 {new Date(dev.lastSeenAt).toLocaleString()} {dev.revokedAt?'· 已吊销':''}
              {!dev.revokedAt&&(
                <button type="button" disabled={busy} onClick={()=>void handleRevoke(dev.deviceId)}>吊销</button>
              )}
            </p>
          ))}
        </details>
      )}

      {conflicts.length>0&&(
        <details>
          <summary>最近冲突归档记录（{conflicts.length}）</summary>
          <p className="hint">当两台设备离线并发修改同一条记录时，较新版本生效，被替换版本完整保存在此归档中以防丢失。</p>
          <button type="button" onClick={exportConflictsJson}>导出冲突归档 JSON</button>
          {conflicts.slice().reverse().slice(0,20).map((c,idx)=>(
            <p key={`${c.entityId}-${c.at}-${idx}`}>
              {new Date(c.at).toLocaleString()} · {c.kind} · ID {c.entityId.slice(0,8)} · 胜出：{c.winner==='local'?'本机':'云端'}
            </p>
          ))}
        </details>
      )}

      <DismissibleBanner
        kind={localError?'error':'status'}
        message={localError||(snap.status&&snap.status!==dismissedStatus?snap.status:'')}
        onDismiss={()=>{
          if(localError)setLocalError('');
          else if(snap.status)setDismissedStatus(snap.status);
        }}
      />
    </section>
  );
}
