import {mergeArcSyncRecords} from '../services/arc/compatibility';
import {compactRecordSources} from '../services/storage-compaction';
import {collectReferencedBlobHashes,isDataImageUri,storeDataUrlAsBlob} from '../services/blob-store';
import {entityParentRefs as parentRefs} from '../core/entity-references';
import {settingsRestoreSecrets} from '../services/settings-restore-state';
import {assertSessionWritable} from '../services/session-policy';
import {finalizeMemoryWrites} from '../services/memory/transaction';
import {validateMemoryChanges,validateMemoryState} from '../services/memory/validation';
import {appendLog,registerLogSecret} from '../services/app-log';
import {newId} from '../core/id';
import type {Change,RecordEntity,ChapterHistory} from '../core/models';
import {autoCheckpointKey,type AutoCheckpoint,type AutoEvent} from '../services/auto-sync-types';
import {dependencyConflictKey,dependencyIssues,dependencyRecovery,mergePending,mergedSyncRecords,SyncDependencyError,type DependencyConflict} from '../services/sync-dependencies';
const DATABASE='gloaming-theater-v1';
export interface StoredBlob {hash:string;mimeType:string;bytes:Uint8Array;size:number;createdAt:string}
export class SettingRevisionConflict extends Error {}
export class Repository {
 private connection:Promise<IDBDatabase>;
 private readonly preparedCommands=new WeakMap<Function,RecordEntity[]>();
 private readonly sourceId=newId();
 private readonly listeners=new Set<(external:boolean)=>void>();
 private readonly channel:BroadcastChannel|undefined;
 private readonly indexProgressChannel:BroadcastChannel|undefined;
 private readonly indexProgressListeners=new Set<()=>void>();
 readonly dbName:string;
 private readonly storageKey:string;
 private recordsCache:RecordEntity[]|null=null;
 private cacheEpoch=0;
 private cachedDeviceId:string|null=null;
 private syncSequenceReady=false;
 constructor(name=DATABASE,private readonly now:()=>number=Date.now){this.dbName=name;this.storageKey='narrative-workbench-change:'+name;if(typeof BroadcastChannel!=='undefined'){this.indexProgressChannel=new BroadcastChannel(this.storageKey+':index-progress');this.indexProgressChannel.onmessage=e=>{if(e.data?.source!==this.sourceId)this.notifyIndexProgress();};this.channel=new BroadcastChannel(this.storageKey);this.channel.onmessage=event=>{if(event.data?.source!==this.sourceId)this.notify();};}if(typeof window!=='undefined')window.addEventListener('storage',this.onStorage);this.connection=new Promise((resolve,reject)=>{const r=indexedDB.open(name,5);r.onupgradeneeded=()=>{const d=r.result;if(!d.objectStoreNames.contains('credentials'))d.createObjectStore('credentials');if(!d.objectStoreNames.contains('records'))d.createObjectStore('records',{keyPath:'id'});if(!d.objectStoreNames.contains('changes'))d.createObjectStore('changes',{keyPath:'id'});if(!d.objectStoreNames.contains('meta'))d.createObjectStore('meta');if(!d.objectStoreNames.contains('blobs'))d.createObjectStore('blobs',{keyPath:'hash'});if(!d.objectStoreNames.contains('history')){const h=d.createObjectStore('history',{keyPath:'id'});h.createIndex('chapterId','chapterId');}const records=r.transaction!.objectStore('records');if(!records.indexNames.contains('kind'))records.createIndex('kind','kind');if(!records.indexNames.contains('sessionId'))records.createIndex('sessionId','sessionId');if(!records.indexNames.contains('updatedAt'))records.createIndex('updatedAt','updatedAt');};r.onsuccess=()=>{r.result.onversionchange=()=>r.result.close();resolve(r.result);};r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('请关闭其他旧版页面后重试。'));});}
 private invalidateRecordsCache(){this.recordsCache=null;this.cacheEpoch++;}
 private readonly onStorage=(event:StorageEvent)=>{if(!event.newValue)return;if(event.key===this.storageKey)this.notify();else if(event.key===this.storageKey+':index-progress')this.notifyIndexProgress();};
 private notify(external=true){this.invalidateRecordsCache();for(const listener of this.listeners){try{listener(external);}catch{}}}
 private broadcast(meta?:Record<string,unknown>){appendLog({level:'success',event:'storage.commit',message:'本机资料事务已提交',...(meta?{meta}:{})});const payload={source:this.sourceId,at:Date.now()};try{this.channel?.postMessage(payload);}catch{}try{if(typeof localStorage!=='undefined'){localStorage.setItem(this.storageKey,JSON.stringify(payload));localStorage.removeItem(this.storageKey);}}catch{}this.notify(false);}
 onChange(listener:(external:boolean)=>void){this.listeners.add(listener);return()=>{this.listeners.delete(listener);};}
 async autoSyncSnapshot(){await this.prepareSyncChanges();const d=await this.connection;return new Promise<{records:RecordEntity[];changes:Change[];checkpoint:AutoCheckpoint;sequence:number}>((resolve,reject)=>{const t=d.transaction(['records','changes','meta']),records=t.objectStore('records').getAll(),changes=t.objectStore('changes').getAll(),checkpoint=t.objectStore('meta').get(autoCheckpointKey),syncSeq=t.objectStore('meta').get('syncSequence');t.oncomplete=()=>resolve({records:records.result,changes:changes.result as Change[],checkpoint:checkpoint.result??{serverId:'',sent:0,cursor:0},sequence:Math.max(Number(syncSeq.result??0),(changes.result as Change[]).reduce((max,change)=>Math.max(max,change.sequence??0),0))});t.onerror=()=>reject(t.error);});}
 async currentSyncSequence():Promise<number>{
  const d=await this.connection;
  return new Promise((resolve,reject)=>{const t=d.transaction(['meta','changes']),seq=t.objectStore('meta').get('syncSequence'),changes=t.objectStore('changes').getAll();t.oncomplete=()=>resolve(Math.max(Number(seq.result??0),(changes.result as Change[]).reduce((max,c)=>Math.max(max,c.sequence??0),0)));t.onerror=()=>reject(t.error);});
 }
 /** Single read-only IDB transaction capturing records, history, settings, deviceId and syncSequence atomically. */
 async readAtomicSnapshotData(settingKeys:readonly string[]):Promise<{records:RecordEntity[];history:ChapterHistory[];settings:Record<string,unknown>;deviceId:string;syncSequence:number}>{
  const ensuredDeviceId=await this.deviceId(),d=await this.connection;
  return new Promise((resolve,reject)=>{
   const t=d.transaction(['records','history','meta','changes']),meta=t.objectStore('meta');
   const recordsReq=t.objectStore('records').getAll();
   const historyReq=t.objectStore('history').getAll();
   const changesReq=t.objectStore('changes').getAll();
   const seqReq=meta.get('syncSequence');
   const devReq=meta.get('deviceId');
   const settingReqs=settingKeys.map(key=>({key,req:meta.get(key)}));
   t.oncomplete=()=>{
    const settings:Record<string,unknown>={};
    for(const item of settingReqs)settings[item.key]=item.req.result;
    const changes=changesReq.result as Change[];
    const syncSequence=Math.max(Number(seqReq.result??0),changes.reduce((max,c)=>Math.max(max,c.sequence??0),0));
    const history=uniqueHistory(((historyReq.result as ChapterHistory[])??[]).sort((a,b)=>b.savedAt.localeCompare(a.savedAt)));
    resolve({records:recordsReq.result as RecordEntity[],history,settings,deviceId:String(devReq.result??ensuredDeviceId),syncSequence});
   };
   t.onerror=()=>reject(t.error);
  });
 }
 async prunedThroughSequence():Promise<number>{
  return Number((await this.setting<number>('prunedThroughSequence'))??0);
 }
 async pruneAckedChanges(acknowledgedSequence:number,keepTail=100):Promise<number>{
  if(!Number.isInteger(acknowledgedSequence)||acknowledgedSequence<=keepTail)return 0;
  const cutoff=acknowledgedSequence-Math.max(0,keepTail);
  const localDeviceId=await this.deviceId(),d=await this.connection;
  return new Promise<number>((resolve,reject)=>{
   const t=d.transaction(['changes','meta'],'readwrite'),store=t.objectStore('changes'),meta=t.objectStore('meta'),prunedReq=meta.get('prunedThroughSequence');
   let removed=0,maxDeleted=0;
   prunedReq.onsuccess=()=>{
    maxDeleted=Number(prunedReq.result??0);
    const cursorReq=store.openCursor();
    cursorReq.onsuccess=()=>{
     const cursor=cursorReq.result;
     if(!cursor){
      if(removed>0)meta.put(maxDeleted,'prunedThroughSequence');
      return;
     }
     const change=cursor.value as Change;
     if(change.deviceId===localDeviceId&&Number.isInteger(change.sequence)&&(change.sequence??0)<=cutoff){
      cursor.delete();
      if((change.sequence??0)>maxDeleted)maxDeleted=change.sequence!;
      removed++;
     }
     cursor.continue();
    };
   };
   t.oncomplete=()=>resolve(removed);
   t.onerror=()=>reject(t.error);
  });
 }
 /** Safe pruning for Cloud Sync mode: short-circuits when already pruned, keeps syncSequence monotonic, and retains a small tail. */
 async pruneChangesForCloudMode(keepTail=20):Promise<number>{
  const safeTail=Math.max(0,keepTail);
  const d=await this.connection;
  const {seq,pruned}=await new Promise<{seq:number;pruned:number}>((resolve,reject)=>{
   const t=d.transaction('meta'),meta=t.objectStore('meta');
   const seqReq=meta.get('syncSequence'),prunedReq=meta.get('prunedThroughSequence');
   t.oncomplete=()=>resolve({seq:Number(seqReq.result??0),pruned:Number(prunedReq.result??0)});
   t.onerror=()=>reject(t.error);
  });
  if(!Number.isInteger(seq)||seq<=safeTail||seq-safeTail<=pruned)return 0;
  return this.pruneAckedChanges(seq,safeTail);
 }
 /** Losslessly compacts bloated VariableSource[].text fields in-place via streaming cursors (low peak RAM for mobile). */
 async compactBloatedRecords():Promise<{compactedRecords:number;savedBytes:number;compactedConflicts:number;compactedChanges:number}>{
  const d=await this.connection;
  return new Promise((resolve,reject)=>{
   const t=d.transaction(['records','changes','meta'],'readwrite'),recStore=t.objectStore('records'),chgStore=t.objectStore('changes'),meta=t.objectStore('meta');
   let compactedRecords=0,savedBytes=0,compactedConflicts=0,compactedChanges=0;
   const compactConflicts=()=>{
    const metaKeysReq=meta.getAllKeys();
    metaKeysReq.onsuccess=()=>{
     const conflictKeys=(metaKeysReq.result as IDBValidKey[]).filter((k):k is string=>typeof k==='string'&&k.startsWith('cloudSyncConflicts:'));
     for(const key of conflictKeys){
      const getReq=meta.get(key);
      getReq.onsuccess=()=>{
       const list=getReq.result;
       if(!Array.isArray(list)||!list.length)return;
       let listChanged=false;
       const next=list.map((entry:any)=>{
        if(!entry||typeof entry!=='object')return entry;
        const loc=entry.localRecord?compactRecordSources(entry.localRecord):{record:entry.localRecord,changed:false};
        const rem=entry.remoteRecord?compactRecordSources(entry.remoteRecord):{record:entry.remoteRecord,changed:false};
        if(!loc.changed&&!rem.changed)return entry;
        const beforeLen=JSON.stringify(entry).length;
        const updated={...entry,localRecord:loc.record,remoteRecord:rem.record};
        savedBytes+=Math.max(0,beforeLen-JSON.stringify(updated).length);
        listChanged=true;
        compactedConflicts++;
        return updated;
       });
       if(listChanged)meta.put(next,key);
      };
     }
    };
   };
   const compactChanges=()=>{
    const chgCursor=chgStore.openCursor();
    chgCursor.onsuccess=()=>{
     const cursor=chgCursor.result;
     if(!cursor){compactConflicts();return;}
     const row=cursor.value as Change;
     if(row.record){
      const res=compactRecordSources(row.record);
      if(res.changed){
       const beforeLen=JSON.stringify(row.record).length;
       const afterLen=JSON.stringify(res.record).length;
       savedBytes+=Math.max(0,beforeLen-afterLen);
       cursor.update({...row,record:res.record});
       compactedChanges++;
      }
     }
     cursor.continue();
    };
   };
   const recCursor=recStore.openCursor();
   recCursor.onsuccess=()=>{
    const cursor=recCursor.result;
    if(!cursor){compactChanges();return;}
    const row=cursor.value as RecordEntity;
    const res=compactRecordSources(row);
    if(res.changed){
     const beforeLen=JSON.stringify(row).length;
     const afterLen=JSON.stringify(res.record).length;
     savedBytes+=Math.max(0,beforeLen-afterLen);
     cursor.update(res.record);
     compactedRecords++;
    }
    cursor.continue();
   };
   t.oncomplete=()=>{
    if(compactedRecords>0)this.invalidateRecordsCache();
    resolve({compactedRecords,savedBytes,compactedConflicts,compactedChanges});
   };
   t.onerror=()=>reject(t.error);
  });
 }
 /** Lightweight streaming local storage diagnostics for mobile troubleshooting (avoids loading all stores simultaneously). */
 async storageStats():Promise<{
  recordsCount:number;
  recordsBytes:number;
  deletedRecordsCount:number;
  deletedRecordsBytes:number;
  changesCount:number;
  changesBytes:number;
  blobsCount:number;
  blobsBytes:number;
  orphanBlobsCount:number;
  orphanBlobsBytes:number;
  historyCount:number;
  historyBytes:number;
  vectorCount:number;
  vectorDraftCount:number;
  vectorBytes:number;
  conflictsCount:number;
  conflictsBytes:number;
  expiredLeaseCount:number;
  otherMetaBytes:number;
 }>{
  const d=await this.connection;
  const referencedHashes=new Set<string>();
  const scanRecords=()=>new Promise<{count:number;bytes:number;deletedCount:number;deletedBytes:number}>((resolve,reject)=>{
   const t=d.transaction('records'),req=t.objectStore('records').openCursor();
   let count=0,bytes=0,deletedCount=0,deletedBytes=0;
   req.onsuccess=()=>{
    const cursor=req.result;
    if(!cursor)return;
    const row=cursor.value as RecordEntity;
    const len=JSON.stringify(row).length;
    count++;
    bytes+=len;
    if(row.deletedAt){
     deletedCount++;
     deletedBytes+=len;
    }else{
     for(const hash of collectReferencedBlobHashes([row]))referencedHashes.add(hash);
    }
    cursor.continue();
   };
   t.oncomplete=()=>resolve({count,bytes,deletedCount,deletedBytes});
   t.onerror=()=>reject(t.error);
  });
  const scanStore=<T>(storeName:'changes'|'history',measure:(item:T)=>number)=>new Promise<{count:number;bytes:number}>((resolve,reject)=>{
   const t=d.transaction(storeName),req=t.objectStore(storeName).openCursor();
   let count=0,bytes=0;
   req.onsuccess=()=>{
    const cursor=req.result;
    if(!cursor)return;
    count++;
    bytes+=measure(cursor.value as T);
    cursor.continue();
   };
   t.oncomplete=()=>resolve({count,bytes});
   t.onerror=()=>reject(t.error);
  });
  const scanMeta=()=>new Promise<{vectorCount:number;vectorDraftCount:number;vectorBytes:number;conflictsCount:number;conflictsBytes:number;expiredLeaseCount:number;otherMetaBytes:number}>((resolve,reject)=>{
   const t=d.transaction('meta'),req=t.objectStore('meta').openCursor();
   let vectorCount=0,vectorDraftCount=0,vectorBytes=0,conflictsCount=0,conflictsBytes=0,expiredLeaseCount=0,otherMetaBytes=0;
   const nowTs=this.now();
   const byteLen=(val:unknown)=>{try{return JSON.stringify(val)?.length??0;}catch{return 0;}};
   req.onsuccess=()=>{
    const cursor=req.result;
    if(!cursor)return;
    const key=String(cursor.key);
    const val=cursor.value as any;
    if(key==='uiSettings'&&val&&typeof val==='object'){
     for(const hash of collectReferencedBlobHashes([],val))referencedHashes.add(hash);
     otherMetaBytes+=byteLen(val);
    }else if(key==='vectorIndex'){
     if(Array.isArray(val?.items))vectorCount+=val.items.length;
     vectorBytes+=byteLen(val);
    }else if(key==='vectorIndexDraft'){
     vectorBytes+=byteLen(val);
     if(Array.isArray(val?.items)&&val.items.length>0&&Array.isArray((val.items[0] as {vector?:unknown})?.vector)){
      vectorDraftCount+=val.items.length;
     }
    }else if(key.startsWith('vectorIndexDraftItem:')){
     vectorDraftCount++;
     vectorBytes+=byteLen(val);
    }else if(key.startsWith('writingVectorIndex:')){
     if(Array.isArray(val?.items))vectorCount+=val.items.length;
     vectorBytes+=byteLen(val);
    }else if(key.startsWith('cloudSyncConflicts:')){
     if(Array.isArray(val)){
      conflictsCount+=val.length;
      const extra:RecordEntity[]=[];
      for(const entry of val){
       if(entry?.localRecord)extra.push(entry.localRecord);
       if(entry?.remoteRecord)extra.push(entry.remoteRecord);
      }
      for(const hash of collectReferencedBlobHashes([],undefined,extra))referencedHashes.add(hash);
     }
     conflictsBytes+=byteLen(val);
    }else if(key==='autoSyncConflictReports'){
     if(Array.isArray(val))conflictsCount+=val.length;
     conflictsBytes+=byteLen(val);
    }else if(key.startsWith('activeGeneration:')){
     if(!val||typeof val.expires!=='number'||val.expires<=nowTs)expiredLeaseCount++;
     otherMetaBytes+=byteLen(val);
    }else{
     otherMetaBytes+=byteLen(val);
    }
    cursor.continue();
   };
   t.oncomplete=()=>resolve({vectorCount,vectorDraftCount,vectorBytes,conflictsCount,conflictsBytes,expiredLeaseCount,otherMetaBytes});
   t.onerror=()=>reject(t.error);
  });
  const scanBlobs=()=>new Promise<{count:number;bytes:number;orphanCount:number;orphanBytes:number}>((resolve,reject)=>{
   const t=d.transaction('blobs'),req=t.objectStore('blobs').openCursor();
   let count=0,bytes=0,orphanCount=0,orphanBytes=0;
   req.onsuccess=()=>{
    const cursor=req.result;
    if(!cursor)return;
    const blob=cursor.value as StoredBlob;
    const size=Number(blob.size??blob.bytes?.byteLength??0);
    count++;
    bytes+=size;
    if(!referencedHashes.has(blob.hash)){
     orphanCount++;
     orphanBytes+=size;
    }
    cursor.continue();
   };
   t.oncomplete=()=>resolve({count,bytes,orphanCount,orphanBytes});
   t.onerror=()=>reject(t.error);
  });
  const records=await scanRecords();
  const meta=await scanMeta();
  const changes=await scanStore<Change>('changes',c=>JSON.stringify(c).length);
  const history=await scanStore<ChapterHistory>('history',h=>JSON.stringify(h).length);
  const blobs=await scanBlobs();
  return {
   recordsCount:records.count,
   recordsBytes:records.bytes,
   deletedRecordsCount:records.deletedCount,
   deletedRecordsBytes:records.deletedBytes,
   changesCount:changes.count,
   changesBytes:changes.bytes,
   blobsCount:blobs.count,
   blobsBytes:blobs.bytes,
   orphanBlobsCount:blobs.orphanCount,
   orphanBlobsBytes:blobs.orphanBytes,
   historyCount:history.count,
   historyBytes:history.bytes,
   vectorCount:meta.vectorCount,
   vectorDraftCount:meta.vectorDraftCount,
   vectorBytes:meta.vectorBytes,
   conflictsCount:meta.conflictsCount,
   conflictsBytes:meta.conflictsBytes,
   expiredLeaseCount:meta.expiredLeaseCount,
   otherMetaBytes:meta.otherMetaBytes,
  };
 }
 /** Current repository clock timestamp in milliseconds (supports deterministic test clocks). */
 nowMs():number{return this.now();}
 /** Garbage-collect local blobs no longer referenced by any active record, UI background, or conflict snapshot.
  * Skips deletion while a cross-tab cloud sync lease is active or when a blob is within the recent-write grace window. */
 async pruneOrphanBlobs(options:{gracePeriodMs?:number;skipWhenSyncActive?:boolean}={}):Promise<{deletedBlobs:number;freedBytes:number;deletedHashes:string[];skippedRecentBlobs:number;skippedBecauseSyncActive:boolean}>{
  const gracePeriodMs=Math.max(0,options.gracePeriodMs??60_000);
  const skipWhenSyncActive=options.skipWhenSyncActive!==false;
  const nowTs=this.now();
  const d=await this.connection;
  return new Promise((resolve,reject)=>{
   const t=d.transaction(['records','meta','blobs'],'readwrite');
   const recStore=t.objectStore('records'),metaStore=t.objectStore('meta'),blobStore=t.objectStore('blobs');
   const keepHashes=new Set<string>();
   let deletedBlobs=0,freedBytes=0,skippedRecentBlobs=0,skippedBecauseSyncActive=false,failure:unknown;
   const deletedHashes:string[]=[];
   const sweepBlobs=()=>{
    if(skippedBecauseSyncActive)return;
    const req=blobStore.openCursor();
    req.onsuccess=()=>{
     try{
      const cursor=req.result;
      if(!cursor)return;
      const blob=cursor.value as StoredBlob;
      if(!keepHashes.has(blob.hash)){
       const createdTs=typeof blob.createdAt==='string'?Date.parse(blob.createdAt):NaN;
       if(gracePeriodMs>0&&Number.isFinite(createdTs)&&nowTs-createdTs<gracePeriodMs){
        skippedRecentBlobs++;
       }else{
        deletedBlobs++;
        freedBytes+=Number(blob.size??blob.bytes?.byteLength??0);
        deletedHashes.push(blob.hash);
        cursor.delete();
       }
      }
      cursor.continue();
     }catch(e){failure=e;t.abort();}
    };
   };
   const scanMeta=()=>{
    const req=metaStore.openCursor();
    req.onsuccess=()=>{
     try{
      const cursor=req.result;
      if(!cursor){sweepBlobs();return;}
      const key=String(cursor.key);
      const val=cursor.value as any;
      if(skipWhenSyncActive&&key.startsWith('activeCloudSync:')){
       if(val&&typeof val.expires==='number'&&val.expires>nowTs){
        skippedBecauseSyncActive=true;
       }
      }else if(key==='uiSettings'&&val&&typeof val==='object'){
       for(const h of collectReferencedBlobHashes([],val))keepHashes.add(h);
      }else if(key.startsWith('cloudSyncConflicts:')&&Array.isArray(val)){
       const extra:RecordEntity[]=[];
       for(const entry of val){
        if(entry?.localRecord)extra.push(entry.localRecord);
        if(entry?.remoteRecord)extra.push(entry.remoteRecord);
       }
       for(const h of collectReferencedBlobHashes([],undefined,extra))keepHashes.add(h);
      }
      cursor.continue();
     }catch(e){failure=e;t.abort();}
    };
   };
   const recReq=recStore.openCursor();
   recReq.onsuccess=()=>{
    try{
     const cursor=recReq.result;
     if(!cursor){scanMeta();return;}
     const row=cursor.value as RecordEntity;
     if(!row.deletedAt){
      for(const h of collectReferencedBlobHashes([row]))keepHashes.add(h);
     }
     cursor.continue();
    }catch(e){failure=e;t.abort();}
   };
   t.oncomplete=()=>resolve({deletedBlobs,freedBytes,deletedHashes,skippedRecentBlobs,skippedBecauseSyncActive});
   t.onerror=()=>reject(failure??t.error);
   t.onabort=()=>reject(failure??t.error??Error('孤立图片清理失败'));
  });
 }
 /** Remove expired activeGeneration:* and activeCloudSync:* lease markers and their revision entries from meta. */
 async pruneExpiredGenerationLeases():Promise<{deletedLeases:number}>{
  const d=await this.connection;
  const nowTs=this.now();
  return new Promise((resolve,reject)=>{
   const t=d.transaction('meta','readwrite'),meta=t.objectStore('meta');
   let deletedLeases=0,failure:unknown;
   const keysToRemoveRevision:string[]=[];
   const scanRange=(prefix:string,onDone:()=>void)=>{
    const req=meta.openCursor(IDBKeyRange.bound(prefix,prefix+'\uffff'));
    req.onsuccess=()=>{
     try{
      const cursor=req.result;
      if(!cursor){onDone();return;}
      const key=String(cursor.key);
      const val=cursor.value as {expires?:number}|undefined;
      if(!val||typeof val.expires!=='number'||val.expires<=nowTs){
       cursor.delete();
       keysToRemoveRevision.push(key);
       deletedLeases++;
      }
      cursor.continue();
     }catch(e){failure=e;t.abort();}
    };
   };
   scanRange('activeGeneration:',()=>{
    scanRange('activeCloudSync:',()=>{
     for(const k of keysToRemoveRevision)meta.delete('settingRevision:'+k);
    });
   });
   t.oncomplete=()=>resolve({deletedLeases});
   t.onerror=()=>reject(failure??t.error);
   t.onabort=()=>reject(failure??t.error??Error('清理过期生成租约失败'));
  });
 }
 /** Clear stored cloud/auto sync conflict archive snapshots from meta. */
 async clearCloudSyncConflicts():Promise<{clearedConflicts:number;freedBytes:number}>{
  const d=await this.connection;
  return new Promise((resolve,reject)=>{
   const t=d.transaction('meta','readwrite'),meta=t.objectStore('meta'),req=meta.openCursor();
   let clearedConflicts=0,freedBytes=0,failure:unknown;
   const keysToCleanRev:string[]=[];
   const byteLen=(val:unknown)=>{try{return JSON.stringify(val)?.length??0;}catch{return 0;}};
   req.onsuccess=()=>{
    try{
     const cursor=req.result;
     if(!cursor){
      for(const k of keysToCleanRev)meta.delete('settingRevision:'+k);
      return;
     }
     const key=String(cursor.key);
     if(key.startsWith('cloudSyncConflicts:')||key==='autoSyncConflictReports'){
      const val=cursor.value;
      if(Array.isArray(val))clearedConflicts+=val.length;
      freedBytes+=byteLen(val);
      cursor.delete();
      keysToCleanRev.push(key);
     }
     cursor.continue();
    }catch(e){failure=e;t.abort();}
   };
   t.oncomplete=()=>{
    if(clearedConflicts>0||freedBytes>0)this.broadcast();
    resolve({clearedConflicts,freedBytes});
   };
   t.onerror=()=>reject(failure??t.error);
   t.onabort=()=>reject(failure??t.error??Error('清理冲突归档失败'));
  });
 }
 /** Clear device-local published vectors, draft progress, and writing vector caches without touching story records, blobs, or credentials. */
 async clearLocalVectorStorage():Promise<{clearedPublished:number;clearedDraftItems:number;clearedWritingCaches:number;clearedKeys:number;freedBytes:number}>{
  const d=await this.connection;
  return new Promise((resolve,reject)=>{
   const t=d.transaction('meta','readwrite'),meta=t.objectStore('meta'),req=meta.openCursor();
   let clearedPublished=0,clearedDraftItems=0,clearedWritingCaches=0,clearedKeys=0,freedBytes=0,failure:unknown;
   const writingKeysToBump:string[]=[];
   const byteLen=(val:unknown)=>{try{return JSON.stringify(val)?.length??0;}catch{return 0;}};
   req.onsuccess=()=>{
    try{
     const cursor=req.result;
     if(!cursor){
      // Always bump CAS revisions so any concurrent build or stale preview aborts cleanly.
      meta.put(newId(),'settingRevision:vectorIndex');
      meta.put(newId(),'settingRevision:vectorIndexDraft');
      for(const wKey of writingKeysToBump)meta.put(newId(),'settingRevision:'+wKey);
      return;
     }
     const key=String(cursor.key);
     const val=cursor.value as {items?:unknown[]} | undefined;
     if(key==='vectorIndex'){
      if(Array.isArray(val?.items))clearedPublished+=val.items.length;
      freedBytes+=byteLen(val);
      cursor.delete();
      clearedKeys++;
     }else if(key==='vectorIndexDraft'){
      if(Array.isArray(val?.items)&&val.items.length>0&&Array.isArray((val.items[0] as {vector?:unknown})?.vector)){
       clearedDraftItems+=val.items.length;
      }
      freedBytes+=byteLen(val);
      cursor.delete();
      clearedKeys++;
     }else if(key.startsWith('vectorIndexDraftItem:')){
      clearedDraftItems++;
      freedBytes+=byteLen(val);
      cursor.delete();
      clearedKeys++;
     }else if(key.startsWith('writingVectorIndex:')){
      clearedWritingCaches++;
      freedBytes+=byteLen(val);
      writingKeysToBump.push(key);
      cursor.delete();
      clearedKeys++;
     }
     cursor.continue();
    }catch(e){failure=e;t.abort();}
   };
   t.oncomplete=()=>{
    const result={clearedPublished,clearedDraftItems,clearedWritingCaches,clearedKeys,freedBytes};
    appendLog({level:'info',event:'index.cleared',message:'已清空本机向量与草稿',meta:result});
    this.broadcast();
    this.broadcastIndexProgress();
    resolve(result);
   };
   t.onerror=()=>reject(failure??t.error);
   t.onabort=()=>reject(failure??t.error??Error('清空本机向量失败'));
  });
 }
 async commitAutoSync(expected:{records:RecordEntity[];sequence:number},checkpoint:AutoCheckpoint,events:AutoEvent[],signal?:AbortSignal,defer=false){
  const d=await this.connection;
  return new Promise<void>((resolve,reject)=>{
   const t=d.transaction(['records','changes','meta'],'readwrite'),store=t.objectStore('records'),metadata=t.objectStore('meta');
   const records=store.getAll(),changes=t.objectStore('changes').getAll(),meta=metadata.getAll(),staging=metadata.get('autoSyncStaging'),syncSeq=metadata.get('syncSequence');
   let failure:unknown,dependencyError:SyncDependencyError|undefined,ready=0,appliedCount=0;
   const abort=()=>{failure=Error('自动同步已停止');try{t.abort();}catch{}};
   signal?.addEventListener('abort',abort,{once:true});
   const run=()=>{
    if(++ready!==5)return;
    try{
     if(signal?.aborted)throw Error('自动同步已停止');
     if(!defer&&(events.length||staging.result?.length)&&meta.result.some(task=>task?.generationId&&task?.sessionId&&task.expires>Date.now()))throw Error('其他窗口仍在生成，稍后再应用同步');
     const current=records.result as RecordEntity[],sequence=Math.max(Number(syncSeq.result??0),(changes.result as Change[]).reduce((max,change)=>Math.max(max,change.sequence??0),0));
     if(sequence!==expected.sequence||current.length!==expected.records.length||current.some(record=>!expected.records.some(old=>old.id===record.id&&old.revision===record.revision)))throw Error('同步期间本机资料已变化，将重新发送后再应用');
     const merged=mergePending(staging.result??[],events);
     if(defer)metadata.put([...merged.values()],'autoSyncStaging');
     else{
      const mergedRecords=mergedSyncRecords(current,merged.values());const issues=dependencyIssues(mergedRecords);
      if(issues.length){
       metadata.put([...merged.values()],'autoSyncStaging');
       const report:DependencyConflict={at:new Date().toISOString(),issues,pending:[...merged.values()],expectedRevisions:Object.fromEntries(current.map(record=>[record.id,record.revision]))};
       metadata.put(report,dependencyConflictKey);
       const identity=metadata.get(autoCheckpointKey);
       identity.onsuccess=()=>metadata.put({...identity.result??{sent:0,cursor:0},serverId:checkpoint.serverId},autoCheckpointKey);
       dependencyError=new SyncDependencyError();
       return; // Commit the recoverable report/staging only. No records or checkpoint advance.
      }
      validateMemoryState(mergedRecords);for(const event of merged.values())store.put(event.change.record!);
      appliedCount=merged.size;
      if(appliedCount)metadata.put(newId(),'settingRevision:dbMutationVersion');
      metadata.delete('autoSyncStaging');
      metadata.delete(dependencyConflictKey);
     }
     if(events.some(event=>event.conflict)){
      const history=metadata.get('autoSyncConflictReports');
      history.onsuccess=()=>metadata.put([...(history.result??[]),...events.filter(event=>event.conflict).map(event=>({at:new Date().toISOString(),sequence:event.sequence,entityId:event.change.entityId,sourceDeviceId:event.sourceDeviceId,revision:event.change.revision,parentRevision:event.change.parentRevision,operation:event.change.operation}))].slice(-100),'autoSyncConflictReports');
     }
     metadata.put(checkpoint,autoCheckpointKey);
     metadata.put({at:new Date().toISOString(),received:events.length,conflicts:events.filter(event=>event.conflict).map(event=>({sequence:event.sequence,entityId:event.change.entityId,sourceDeviceId:event.sourceDeviceId})),cursor:checkpoint.cursor},'autoSyncLastResult');
    }catch(error){failure=error;t.abort();}
   };
   records.onsuccess=run;changes.onsuccess=run;meta.onsuccess=run;staging.onsuccess=run;syncSeq.onsuccess=run;
   t.oncomplete=()=>{signal?.removeEventListener('abort',abort);if(appliedCount){this.broadcast();this.notify();}if(dependencyError)reject(dependencyError);else resolve();};
   t.onabort=()=>{signal?.removeEventListener('abort',abort);reject(failure??Error('同步提交失败，游标未推进'));};
   t.onerror=()=>reject(failure??t.error);
  });
 }
 async recoverAutoSyncDependencies(){
  const deviceId=await this.deviceId(),database=await this.connection;
  return new Promise<void>((resolve,reject)=>{
   const t=database.transaction(['records','changes','meta'],'readwrite'),store=t.objectStore('records'),meta=t.objectStore('meta'),records=store.getAll(),report=meta.get(dependencyConflictKey),sequence=meta.get('syncSequence'),tasks=meta.getAll();
   let ready=0,failure:unknown;
   const run=()=>{if(++ready!==4)return;try{
    if(!report.result||report.result.recoveryRequested)throw Error('没有待恢复的关联冲突，请先检查同步');
    if(tasks.result.some(task=>task?.generationId&&task?.sessionId&&task.expires>Date.now()))throw Error('仍有窗口正在生成，请停止后再恢复');
    const current=records.result as RecordEntity[],values=dependencyRecovery(current,report.result),byId=new Map(current.map(record=>[record.id,record])),after=new Map([...current,...values].map(record=>[record.id,record]));
    let next=Number(sequence.result??0)+1;
    for(const value of values){validateParents(value,id=>after.get(id));const saved={...value,parentRevision:byId.get(value.id)?.revision??null,revision:newId(),updatedAt:new Date().toISOString()} as RecordEntity;store.put(saved);t.objectStore('changes').put(changeFor(saved,deviceId,next++));}
    meta.put(next-1,'syncSequence');if(values.length)meta.put(newId(),'settingRevision:dbMutationVersion');meta.put({...report.result,recoveryRequested:true},dependencyConflictKey);
   }catch(error){failure=error;t.abort();}};
   records.onsuccess=run;report.onsuccess=run;sequence.onsuccess=run;tasks.onsuccess=run;
   t.oncomplete=()=>{this.broadcast();this.notify();resolve();};t.onabort=()=>reject(failure??Error('关联恢复未完成，未写入修改'));t.onerror=()=>reject(failure??t.error);
  });
 }
 async putBlob(entry:StoredBlob):Promise<void>{
  const normalized:StoredBlob={...entry,createdAt:entry.createdAt||new Date(this.now()).toISOString()};
  const d=await this.connection;
  return new Promise((resolve,reject)=>{const t=d.transaction('blobs','readwrite');t.objectStore('blobs').put(normalized);t.oncomplete=()=>resolve();t.onerror=()=>reject(t.error);});
 }
 async touchBlob(hash:string):Promise<boolean>{
  const d=await this.connection;
  const stampIso=new Date(this.now()).toISOString();
  return new Promise((resolve,reject)=>{
   const t=d.transaction('blobs','readwrite'),store=t.objectStore('blobs'),r=store.get(hash);
   let found=false;
   r.onsuccess=()=>{const existing=r.result as StoredBlob|undefined;if(existing){found=true;store.put({...existing,createdAt:stampIso});}};
   t.oncomplete=()=>resolve(found);
   t.onerror=()=>reject(t.error);
  });
 }
 async getBlob(hash:string):Promise<StoredBlob|undefined>{
  const d=await this.connection;
  return new Promise((resolve,reject)=>{const t=d.transaction('blobs'),r=t.objectStore('blobs').get(hash);t.oncomplete=()=>resolve(r.result as StoredBlob|undefined);t.onerror=()=>reject(t.error);});
 }
 async hasBlob(hash:string):Promise<boolean>{
  const d=await this.connection;
  return new Promise((resolve,reject)=>{const t=d.transaction('blobs'),r=t.objectStore('blobs').getKey(hash);t.oncomplete=()=>resolve(r.result!==undefined);t.onerror=()=>reject(t.error);});
 }
 async list():Promise<RecordEntity[]>{if(this.recordsCache)return this.recordsCache.map(r=>({...r}));const epoch=this.cacheEpoch;const d=await this.connection;const rows=await new Promise<RecordEntity[]>((resolve,reject)=>{const t=d.transaction('records');const r=t.objectStore('records').getAll();t.oncomplete=()=>resolve(r.result);t.onerror=()=>reject(t.error);});if(this.cacheEpoch===epoch)this.recordsCache=rows;return rows.map(r=>({...r}));}
 async page(options:{kind?:RecordEntity['kind'];sessionId?:string;offset?:number;limit?:number}={}):Promise<RecordEntity[]>{const d=await this.connection;const offset=Math.max(0,options.offset??0),limit=Math.max(1,Math.min(1000,options.limit??100));return new Promise((resolve,reject)=>{const t=d.transaction('records'),store=t.objectStore('records');const source=options.sessionId&&store.indexNames.contains('sessionId')?store.index('sessionId'):options.kind&&store.indexNames.contains('kind')?store.index('kind'):store;const range=options.sessionId?IDBKeyRange.only(options.sessionId):options.kind?IDBKeyRange.only(options.kind):undefined;const request=source.openCursor(range),values:RecordEntity[]=[];request.onsuccess=()=>{const cursor=request.result;if(!cursor)return;const value=cursor.value as RecordEntity;if((!options.kind||value.kind===options.kind)&&(!options.sessionId||('sessionId' in value&&value.sessionId===options.sessionId)))values.push(value);cursor.continue();};request.onerror=()=>reject(request.error);t.oncomplete=()=>{if(options.sessionId)values.sort((a,b)=>String((a as any).createdAt??a.updatedAt).localeCompare(String((b as any).createdAt??b.updatedAt)));resolve(values.slice(offset,offset+limit));};t.onerror=()=>reject(t.error);});}
 async query(options:{kind?:RecordEntity['kind'];sessionId?:string}={}):Promise<RecordEntity[]>{const database=await this.connection;return new Promise((resolve,reject)=>{const transaction=database.transaction('records'),store=transaction.objectStore('records');const source=options.sessionId?store.index('sessionId'):options.kind?store.index('kind'):store;const request=source.getAll(options.sessionId??options.kind);transaction.oncomplete=()=>resolve((request.result as RecordEntity[]).filter(record=>(!options.kind||record.kind===options.kind)&&(!options.sessionId||'sessionId' in record&&record.sessionId===options.sessionId)));transaction.onerror=()=>reject(transaction.error);});}
 async count(options:{kind?:RecordEntity['kind'];sessionId?:string}={}):Promise<number>{return (await this.query(options)).length;}
 async messagesPage(sessionId:string,options:{before?:string;after?:string;limit?:number}={}):Promise<import('../core/models').Message[]>{const messages=(await this.query({kind:'message',sessionId})).filter((record):record is import('../core/models').Message=>record.kind==='message'&&!record.deletedAt).sort((left,right)=>(left.createdAt??left.updatedAt).localeCompare(right.createdAt??right.updatedAt)||left.id.localeCompare(right.id));const before=options.before?messages.findIndex(record=>record.id===options.before):-1,after=options.after?messages.findIndex(record=>record.id===options.after):-1,limit=Math.max(1,Math.min(1000,options.limit??100));if(options.before&&before<0||options.after&&after<0)return [];return before>=0?messages.slice(Math.max(0,before-limit),before):after>=0?messages.slice(after+1,after+1+limit):messages.slice(-limit);}
 async deviceId():Promise<string>{
  if(this.cachedDeviceId&&this.syncSequenceReady)return this.cachedDeviceId;
  const d=await this.connection;
  const first=await new Promise<{id:string;hasSeq:boolean}>((resolve,reject)=>{
   const t=d.transaction('meta','readwrite'),store=t.objectStore('meta');
   let id='',hasSeq=false;
   const r=store.get('deviceId'),sequence=store.get('syncSequence');
   r.onsuccess=()=>{id=r.result??newId();if(!r.result)store.put(id,'deviceId');};
   sequence.onsuccess=()=>{hasSeq=sequence.result!==undefined;};
   t.oncomplete=()=>resolve({id,hasSeq});
   t.onerror=()=>reject(t.error);
  });
  if(!first.hasSeq){
   await new Promise<void>((resolve,reject)=>{
    const t=d.transaction(['meta','changes'],'readwrite'),meta=t.objectStore('meta');
    const seqReq=meta.get('syncSequence');
    seqReq.onsuccess=()=>{
     if(seqReq.result!==undefined)return;
     const chReq=t.objectStore('changes').getAll();
     chReq.onsuccess=()=>{
      const max=(chReq.result as Change[]).reduce((value,change)=>Math.max(value,Number(change.sequence??0)),0);
      meta.put(max,'syncSequence');
     };
    };
    t.oncomplete=()=>resolve();
    t.onerror=()=>reject(t.error);
   });
  }
  this.cachedDeviceId=first.id;
  this.syncSequenceReady=true;
  return first.id;
 }
 async put<T extends RecordEntity>(value:T,forceHistory=false):Promise<T>{if(value.kind!=='chapter'){await this.command(()=>[value]);return (await this.list()).find(r=>r.id===value.id)! as T;}const deviceId=await this.deviceId();const d=await this.connection;return new Promise((resolve,reject)=>{const t=d.transaction(['records','changes','history','meta'],'readwrite');let saved:T;const store=t.objectStore('records');const r=store.get(value.id);r.onsuccess=()=>{const previous=r.result as RecordEntity|undefined;checkParents(t,value);if(previous&&previous.revision!==value.revision){t.abort();return;}const sequence=t.objectStore('meta').get('syncSequence');sequence.onsuccess=()=>{const next=Number(sequence.result??0)+1;t.objectStore('meta').put(next,'syncSequence');if(previous?.kind==='chapter'&&value.kind==='chapter'&&!sameChapterContent(previous,value)){const historyStore=t.objectStore('history');const existing=historyStore.index('chapterId').getAll(previous.id);existing.onsuccess=()=>{const checkpoint=t.objectStore('meta').get('historyCheckpoint:'+previous.id);checkpoint.onsuccess=()=>{const due=forceHistory||checkpoint.result===undefined||this.now()-checkpoint.result>=30*60*1000;if(!due)return;if(!forceHistory)t.objectStore('meta').put(this.now(),'historyCheckpoint:'+previous.id);if(!(existing.result as ChapterHistory[]).some(h=>sameChapterContent(h.chapter,previous))){const history:ChapterHistory={id:newId(),chapterId:previous.id,savedAt:new Date(this.now()).toISOString(),chapter:previous};historyStore.put(history);}};};}saved={...value,parentRevision:previous?.revision??null,revision:newId(),updatedAt:new Date().toISOString()};store.put(saved);t.objectStore('changes').put(changeFor(saved,deviceId,next));t.objectStore('meta').put(newId(),'settingRevision:dbMutationVersion');};};t.oncomplete=()=>{this.broadcast();resolve(saved);};t.onerror=()=>{if(t.error)reject(t.error);};t.onabort=()=>reject(Error('保存未完成，数据可能已在另一个页面修改。请先复制未保存文字，再刷新。'));});}
 async changes():Promise<Change[]>{const d=await this.connection;return new Promise((resolve,reject)=>{const t=d.transaction('changes');const r=t.objectStore('changes').getAll();t.oncomplete=()=>resolve((r.result as Change[]).sort((a,b)=>(a.sequence??0)-(b.sequence??0)||a.changedAt.localeCompare(b.changedAt)));t.onerror=()=>reject(t.error);});}
 async changesSince(deviceId:string,afterSequence=0,limit=1000):Promise<Change[]>{const changes=(await this.changes()).filter(change=>change.deviceId===deviceId&&(change.sequence??0)>afterSequence);return changes.slice(0,Math.max(1,Math.min(10000,limit)));}
async prepareSyncChanges():Promise<Change[]>{const deviceId=await this.deviceId(),database=await this.connection;await new Promise<void>((resolve,reject)=>{const t=database.transaction(['records','changes','meta'],'readwrite'),recordsRequest=t.objectStore('records').getAll(),changesRequest=t.objectStore('changes').getAll(),baseline=t.objectStore('meta').get('syncBaseline');let failure:unknown;recordsRequest.onsuccess=()=>{baseline.onsuccess=()=>{if(baseline.result===true)return;changesRequest.onsuccess=()=>{try{const records=(recordsRequest.result as RecordEntity[]).sort((left,right)=>syncKindOrder(left.kind)-syncKindOrder(right.kind)||left.id.localeCompare(right.id)),changes=changesRequest.result as Change[],max=changes.reduce((value,change)=>Math.max(value,Number(change.sequence??0)),0),known=new Set(changes.filter(change=>change.record).map(change=>change.entityId+':'+change.revision));let next=max+1;for(const record of records){if(known.has(record.id+':'+record.revision))continue;t.objectStore('changes').put(changeFor(record,deviceId,next++));}t.objectStore('meta').put(next-1,'syncSequence');t.objectStore('meta').put(true,'syncBaseline');}catch(error){failure=error;t.abort();}};};};t.oncomplete=()=>resolve();t.onerror=()=>reject(failure??t.error);t.onabort=()=>reject(failure??Error('同步基线建立失败，原资料保留'));});return this.changes();}
 async syncCursor(sourceDeviceId:string):Promise<number>{return (await this.setting<number>('syncCursor:'+sourceDeviceId))??0;}
 async setSyncCursor(sourceDeviceId:string,sequence:number):Promise<void>{if(!Number.isInteger(sequence)||sequence<0)throw Error('同步游标无效');await this.setSetting('syncCursor:'+sourceDeviceId,sequence);}
 async syncCursors():Promise<Record<string,number>>{const d=await this.connection;return new Promise((resolve,reject)=>{const t=d.transaction('meta'),request=t.objectStore('meta').getAllKeys(),values:Record<string,number>={};request.onsuccess=()=>{let pending=request.result.filter(key=>typeof key==='string'&&key.startsWith('syncCursor:')).length;if(!pending){resolve(values);return;}for(const key of request.result.filter(item=>typeof item==='string'&&item.startsWith('syncCursor:')) as string[]){const value=t.objectStore('meta').get(key);value.onsuccess=()=>{values[key.slice('syncCursor:'.length)]=Number(value.result??0);if(--pending===0)resolve(values);};}};request.onerror=()=>reject(request.error);t.onerror=()=>reject(t.error);});}
 async syncSendCursor():Promise<number>{return (await this.setting<number>('syncSentCursor:'+await this.deviceId()))??0;}
 async recordSyncAcknowledgements(acknowledgements:Record<string,number>):Promise<void>{const localDeviceId=await this.deviceId(),acknowledged=acknowledgements[localDeviceId];if(acknowledged===undefined)return;const current=await this.syncSendCursor();if(acknowledged>current)await this.setSetting('syncSentCursor:'+localDeviceId,acknowledged);}
 async applySyncChanges(sourceDeviceId:string,changes:Array<{sequence:number;record:RecordEntity;operation:'put'|'delete'}>,nextCursor:number):Promise<void>{if(!sourceDeviceId||!Number.isInteger(nextCursor)||nextCursor<0)throw Error('同步来源或游标无效');const d=await this.connection;return new Promise((resolve,reject)=>{const t=d.transaction(['records','meta'],'readwrite'),store=t.objectStore('records'),cursor=t.objectStore('meta').get('syncCursor:'+sourceDeviceId),request=store.getAll();let failure:unknown,current:RecordEntity[]|undefined,start:number|undefined;const commit=()=>{if(!current||start===undefined)return;try{if(nextCursor<start)throw Error('同步游标不能回退');const after=mergeArcSyncRecords(current,changes.filter(change=>Number.isInteger(change.sequence)&&change.sequence>start!&&change.sequence<=nextCursor).map(change=>change.record));validateMemoryState(after);for(const change of changes){if(!Number.isInteger(change.sequence)||change.sequence<=start||change.sequence>nextCursor)continue;store.put(change.record);}t.objectStore('meta').put(nextCursor,'syncCursor:'+sourceDeviceId);t.objectStore('meta').put(newId(),'settingRevision:dbMutationVersion');}catch(error){failure=error;t.abort();}};request.onsuccess=()=>{current=request.result as RecordEntity[];commit();};cursor.onsuccess=()=>{start=Number(cursor.result??0);commit();};t.oncomplete=()=>{this.broadcast();resolve();};t.onerror=()=>reject(failure??t.error);t.onabort=()=>reject(failure??Error('同步应用未完成，原资料保留'));});}
 async applyMirrorSnapshot(records:RecordEntity[],syncBaseline?:{sourceDeviceId:string;sequence:number}):Promise<void>{
  const offloaded=await Promise.all(records.map(async record=>{
   if((record.kind==='character'||record.kind==='persona')&&isDataImageUri(record.avatar)){
    return {...record,avatar:await storeDataUrlAsBlob(this,record.avatar)};
   }
   if(record.kind==='session'&&isDataImageUri(record.userAvatar)){
    return {...record,userAvatar:await storeDataUrlAsBlob(this,record.userAvatar)};
   }
   return record;
  }));
  const localDeviceId=await this.deviceId(),d=await this.connection;
  return new Promise((resolve,reject)=>{
   const t=d.transaction(['records','meta'],'readwrite'),store=t.objectStore('records'),meta=t.objectStore('meta'),read=store.getAll();
   const cursorKey=syncBaseline?.sourceDeviceId&&syncBaseline.sourceDeviceId!==localDeviceId?'syncCursor:'+syncBaseline.sourceDeviceId:undefined;
   const cursorReq=cursorKey?meta.get(cursorKey):undefined;
   let failure:unknown,ready=0,needed=cursorReq?2:1;
   const run=()=>{
    if(++ready!==needed)return;
    try{
     const merged=mergeArcSyncRecords(read.result as RecordEntity[],offloaded);
     validateMemoryState(merged);
     for(const r of offloaded)store.put(r);
     if(offloaded.length)meta.put(newId(),'settingRevision:dbMutationVersion');
     if(cursorKey&&syncBaseline&&Number.isInteger(syncBaseline.sequence)&&syncBaseline.sequence>0){
      const existing=Number(cursorReq?.result??0);
      if(syncBaseline.sequence>existing)meta.put(syncBaseline.sequence,cursorKey);
     }
    }catch(e){failure=e;t.abort();}
   };
   read.onsuccess=run;
   if(cursorReq)cursorReq.onsuccess=run;
   t.oncomplete=()=>{this.broadcast();resolve();};
   t.onerror=()=>reject(failure??t.error);
   t.onabort=()=>reject(failure??Error('镜像同步未完成，原资料保留'));
  });
 }
 /**
  * Apply pulled cloud records inside a single IDB transaction, re-verifying each record's
  * expected local revision inside the transaction so concurrent local edits made after
  * comparison are never overwritten.
  */
 async applyCloudRecords(
  entries:Array<{record:RecordEntity;expectedLocalRevision:string|null}>
 ):Promise<{appliedIds:string[];skippedIds:string[]}>{
  if(!entries.length)return {appliedIds:[],skippedIds:[]};
  const offloaded=await Promise.all(entries.map(async entry=>{
   const record=entry.record;
   if((record.kind==='character'||record.kind==='persona')&&isDataImageUri(record.avatar)){
    return {...entry,record:{...record,avatar:await storeDataUrlAsBlob(this,record.avatar)}};
   }
   if(record.kind==='session'&&isDataImageUri(record.userAvatar)){
    return {...entry,record:{...record,userAvatar:await storeDataUrlAsBlob(this,record.userAvatar)}};
   }
   return entry;
  }));
  const d=await this.connection;
  return new Promise((resolve,reject)=>{
   const t=d.transaction(['records','meta'],'readwrite'),store=t.objectStore('records'),meta=t.objectStore('meta'),read=store.getAll();
   let failure:unknown;
   const appliedIds:string[]=[];
   const skippedIds:string[]=[];
   read.onsuccess=()=>{
    try{
     const current=read.result as RecordEntity[];
     const currentMap=new Map(current.map(r=>[r.id,r]));
     const eligible:RecordEntity[]=[];
     for(const entry of offloaded){
      if((entry.record.kind as string)==='cloudSetting'||entry.record.id.startsWith('__cloud_setting:'))continue;
      const actualLocalRev=currentMap.get(entry.record.id)?.revision??null;
      if(actualLocalRev!==entry.expectedLocalRevision){
       skippedIds.push(entry.record.id);
       continue;
      }
      eligible.push(entry.record);
      appliedIds.push(entry.record.id);
     }
     if(eligible.length){
      const merged=mergeArcSyncRecords(current,eligible);
      validateMemoryState(merged);
      for(const r of eligible)store.put(r);
      meta.put(newId(),'settingRevision:dbMutationVersion');
     }
    }catch(e){failure=e;t.abort();}
   };
   t.oncomplete=()=>{if(appliedIds.length){this.broadcast();this.notify();}resolve({appliedIds,skippedIds});};
   t.onerror=()=>reject(failure??t.error);
   t.onabort=()=>reject(failure??Error('云端同步写入未完成，原资料保留'));
  });
 }
 async history(chapterId?:string):Promise<ChapterHistory[]>{const d=await this.connection;return new Promise((resolve,reject)=>{const t=d.transaction('history');const store=t.objectStore('history');const r=chapterId?store.index('chapterId').getAll(chapterId):store.getAll();t.oncomplete=()=>resolve(uniqueHistory((r.result as ChapterHistory[]).sort((a,b)=>b.savedAt.localeCompare(a.savedAt))));t.onerror=()=>reject(t.error);});}
 async deleteHistory(chapterId:string,id:string):Promise<void>{const d=await this.connection;return new Promise((resolve,reject)=>{const t=d.transaction('history','readwrite'),store=t.objectStore('history'),r=store.get(id);r.onsuccess=()=>{const selected=r.result as ChapterHistory|undefined;if(!selected||selected.chapterId!==chapterId){t.abort();return;}const all=store.index('chapterId').getAll(chapterId);all.onsuccess=()=>{for(const h of all.result as ChapterHistory[])if(sameChapterContent(h.chapter,selected.chapter))store.delete(h.id);};};t.oncomplete=()=>{this.broadcast();resolve();};t.onerror=()=>reject(t.error);t.onabort=()=>reject(Error('历史版本已不存在或不属于当前章节，请刷新列表。'));});}
 async setting<T>(key:string,secret=false):Promise<T|undefined>{const d=await this.connection;return new Promise((resolve,reject)=>{const t=d.transaction(secret?'credentials':'meta'),r=t.objectStore(secret?'credentials':'meta').get(key);t.oncomplete=()=>{if(secret)registerLogSecret(r.result);resolve(r.result);};t.onerror=()=>reject(t.error);});}
 private notifyIndexProgress(){for(const listener of this.indexProgressListeners){try{listener();}catch{}}}
 private broadcastIndexProgress(){const payload={source:this.sourceId,at:Date.now()};let sent=false;try{if(this.indexProgressChannel){this.indexProgressChannel.postMessage(payload);sent=true;}}catch{}if(!sent){try{if(typeof localStorage!=='undefined'){localStorage.setItem(this.storageKey+':index-progress',JSON.stringify(payload));localStorage.removeItem(this.storageKey+':index-progress');}}catch{}}this.notifyIndexProgress();}
 /** Publish the official index and remove its progress in one guarded transaction. */
 async publishVectorIndex(index:unknown,remaining:unknown,guards:{key:string;revision:string|undefined}[],validate:(records:RecordEntity[])=>void,signal?:AbortSignal){
  const draft=remaining as {items:{id:string;sourceSignature:string;vector:number[]}[];[key:string]:unknown}|undefined;
  const header=draft?{...draft,items:draft.items.map(r=>({id:r.id,signature:r.sourceSignature,dimensions:r.vector.length}))}:undefined;
  const d=await this.connection;
  return new Promise<void>((resolve,reject)=>{
   const t=d.transaction(['meta','records'],'readwrite'),meta=t.objectStore('meta');let failure:unknown;
   const stop=(e:unknown)=>{failure=e;t.abort();};
   for(const guard of guards){const read=meta.get('settingRevision:'+guard.key);read.onsuccess=()=>{if(read.result!==guard.revision)stop(new SettingRevisionConflict('索引或检索配置已在另一个窗口更新，请重新继续。'));};}
   const records=t.objectStore('records').getAll();records.onsuccess=()=>{try{
    if(signal?.aborted)throw Error('索引已停止，旧索引保留。');validate(records.result);
    const prior=meta.get('vectorIndexDraft');prior.onsuccess=()=>{try{const keep=new Set(header?.items.map(r=>r.id)??[]);for(const row of prior.result?.items??[])if(!keep.has(row.id))meta.delete('vectorIndexDraftItem:'+row.id);}catch(e){stop(e);}};
    meta.put(index,'vectorIndex');meta.put(newId(),'settingRevision:vectorIndex');
    if(header)meta.put(header,'vectorIndexDraft');else meta.delete('vectorIndexDraft');
    meta.put(newId(),'settingRevision:vectorIndexDraft');
    for(const row of draft?.items??[])meta.put(row,'vectorIndexDraftItem:'+row.id);
   }catch(e){stop(e);}};
   t.oncomplete=()=>{this.broadcast();this.broadcastIndexProgress();resolve();};t.onerror=()=>{};
   t.onabort=()=>{const error=t.error??failure,name=error instanceof Error?error.name:'UnknownError';if(t.error||failure instanceof DOMException)appendLog({level:'warn',event:'index.storage.failed',message:'索引发布失败',meta:{errorName:name}});reject(failure??Error('索引发布失败，旧索引与进度保留：'+name));};
  });
 }

 onIndexProgress(listener:()=>void){this.indexProgressListeners.add(listener);return()=>{this.indexProgressListeners.delete(listener);};}
 /** Derived, device-local work cache. Never broadcasts a story/configuration change. */
 async indexProgressState<T>():Promise<{value:T|undefined;revision:string|undefined}>{
  const d=await this.connection;
  return new Promise((resolve,reject)=>{const t=d.transaction('meta'),meta=t.objectStore('meta'),head=meta.get('vectorIndexDraft'),revision=meta.get('settingRevision:vectorIndexDraft');let value:any,reads:IDBRequest[]=[];
   head.onsuccess=()=>{value=head.result;if(value?.items?.length&&!Array.isArray(value.items[0]?.vector))reads=value.items.map((ref:{id:string})=>meta.get('vectorIndexDraftItem:'+ref.id));};
   t.oncomplete=()=>resolve({value:value?{...value,items:reads.length?reads.map(r=>r.result).filter(Boolean):value.items}:undefined,revision:revision.result});t.onerror=()=>reject(t.error);
  });
 }
 async saveIndexProgress(value:unknown,guards:{key:string;revision:string|undefined}[],changedItem?:{id:string}|{id:string}[]){
  const draft=value as {items:{id:string;sourceSignature:string;vector:number[]}[];[key:string]:unknown}|undefined;
  const header=draft?{...draft,items:draft.items.map(row=>({id:row.id,signature:row.sourceSignature,dimensions:row.vector.length}))}:undefined;
  if(header?.items.some(ref=>typeof ref.signature!=='string'||!ref.dimensions))throw Error('索引进度缺少来源签名或向量维度。');
  const d=await this.connection,nextRevision=newId();
  return new Promise<string>((resolve,reject)=>{
   const t=d.transaction('meta','readwrite'),meta=t.objectStore('meta');let conflict=false,failure:unknown;
   const stop=(error:unknown)=>{failure=error;t.abort();};
   t.oncomplete=()=>{this.broadcastIndexProgress();resolve(nextRevision);};
   t.onerror=()=>{};t.onabort=()=>{const error=t.error??failure,name=error instanceof Error?error.name:'UnknownError';if(!conflict)appendLog({level:'warn',event:'index.storage.failed',message:'索引进度保存失败',meta:{errorName:name}});reject(Error(conflict?'索引或检索配置已变化；已保存进度保留，请重新继续。':'索引进度保存失败（'+name+'），已保存的进度保留；请检查浏览器存储空间。'));};
   try{
   for(const guard of guards){const request=meta.get('settingRevision:'+guard.key);request.onsuccess=()=>{if(request.result!==guard.revision){conflict=true;t.abort();}};}
   const prior=meta.get('vectorIndexDraft');prior.onsuccess=()=>{try{const keep=new Set(header?.items.map(ref=>ref.id)??[]);for(const row of prior.result?.items??[])if(!keep.has(row.id))meta.delete('vectorIndexDraftItem:'+row.id);}catch(e){stop(e);}};
   // Persist only the newly returned vector, not every previous vector again.
   if(changedItem)for(const row of Array.isArray(changedItem)?changedItem:[changedItem])meta.put(row,'vectorIndexDraftItem:'+row.id);else for(const row of draft?.items??[])meta.put(row,'vectorIndexDraftItem:'+row.id);
   if(header===undefined)meta.delete('vectorIndexDraft');else meta.put(header,'vectorIndexDraft');
   meta.put(nextRevision,'settingRevision:vectorIndexDraft');
   }catch(e){stop(e);}
  });
 }
 async settingState<T>(key:string):Promise<{value:T|undefined;revision:string|undefined}>{const database=await this.connection;return new Promise((resolve,reject)=>{const transaction=database.transaction('meta'),store=transaction.objectStore('meta'),value=store.get(key),revision=store.get('settingRevision:'+key);transaction.oncomplete=()=>resolve({value:value.result,revision:revision.result});transaction.onerror=()=>reject(transaction.error);});}
 async setSettingIfUnchanged(key:string,value:unknown,guards:{key:string;revision:string|undefined}[],validate:(records:RecordEntity[])=>void,signal?:AbortSignal,silent=false){
  const database=await this.connection;return new Promise<void>((resolve,reject)=>{const transaction=database.transaction(['meta','records'],'readwrite'),store=transaction.objectStore('meta');let failure:unknown;
   const abort=(error:unknown)=>{failure=error;transaction.abort();};
   for(const guard of guards){const request=store.get('settingRevision:'+guard.key);request.onsuccess=()=>{if(request.result!==guard.revision)abort(new SettingRevisionConflict('索引或检索配置已在另一个窗口更新，请重新建立索引。'));};}
   const records=transaction.objectStore('records').getAll();records.onsuccess=()=>{try{if(signal?.aborted)throw Error('索引已停止，旧索引保留。');validate(records.result);store.put(value,key);store.put(newId(),'settingRevision:'+key);}catch(error){abort(error);}};
   transaction.oncomplete=()=>{if(silent)this.broadcastIndexProgress();else this.broadcast();resolve();};transaction.onerror=()=>reject(failure??transaction.error??Error('索引保存未完成，旧索引保留。'));transaction.onabort=()=>reject(failure??Error('索引保存未完成，旧索引保留。'));
  });
 }
 async setSetting(key:string,value:unknown,secret=false,silent=false):Promise<void>{if(secret)registerLogSecret(value);const d=await this.connection;return new Promise((resolve,reject)=>{const t=d.transaction(secret?'credentials':'meta','readwrite');t.objectStore(secret?'credentials':'meta').put(value,key);if(!secret)t.objectStore('meta').put(newId(),'settingRevision:'+key);t.oncomplete=()=>{if(!silent)this.broadcast();resolve();};t.onerror=()=>reject(t.error);});}
 async deleteSetting(key:string,secret=false):Promise<void>{const d=await this.connection;return new Promise((resolve,reject)=>{const t=d.transaction(secret?'credentials':'meta','readwrite');t.objectStore(secret?'credentials':'meta').delete(key);if(!secret)t.objectStore('meta').delete('settingRevision:'+key);t.oncomplete=()=>{this.broadcast();resolve();};t.onerror=()=>reject(t.error);});}
 async purgeOrphanCloudSettings():Promise<number>{const d=await this.connection;return new Promise((resolve,reject)=>{const t=d.transaction('records','readwrite'),store=t.objectStore('records'),req=store.getAllKeys();let removed=0;req.onsuccess=()=>{for(const key of req.result)if(typeof key==='string'&&key.startsWith('__cloud_setting:')){store.delete(key);removed++;}};t.oncomplete=()=>{if(removed)this.invalidateRecordsCache();resolve(removed);};t.onerror=()=>reject(t.error);});}
 /** One IDB read frame for editor drafts, including their private credentials. */
 async settingsSnapshot(keys:string[],secretKeys:string[]=[]){const d=await this.connection;return new Promise<{values:Record<string,any>;secrets:Record<string,any>;guards:{key:string;revision:string|undefined}[];secretGuards:{key:string;value:unknown}[]}>((resolve,reject)=>{const t=d.transaction(['meta','credentials']),meta=t.objectStore('meta'),credentials=t.objectStore('credentials'),reads=keys.map(key=>({key,value:meta.get(key),revision:meta.get('settingRevision:'+key)})),privateReads=secretKeys.map(key=>({key,value:credentials.get(key)}));t.oncomplete=()=>resolve({values:Object.fromEntries(reads.map(r=>[r.key,r.value.result])),secrets:Object.fromEntries(privateReads.map(r=>[r.key,r.value.result])),guards:reads.map(r=>({key:r.key,revision:r.revision.result})),secretGuards:privateReads.map(r=>({key:r.key,value:r.value.result}))});t.onerror=()=>reject(t.error);});}
 async settingsBatch(ordinary:Record<string,unknown>,secrets:Record<string,unknown>={},guards:{key:string;revision:string|undefined}[]=[],secretGuards:{key:string;value:unknown}[]=[]){const d=await this.connection;return new Promise<void>((resolve,reject)=>{const t=d.transaction(['meta','credentials'],'readwrite');let conflict=false;for(const guard of secretGuards){const request=t.objectStore('credentials').get(guard.key);request.onsuccess=()=>{if(JSON.stringify(request.result)!==JSON.stringify(guard.value)){conflict=true;t.abort();}};}for(const guard of guards){const request=t.objectStore('meta').get('settingRevision:'+guard.key);request.onsuccess=()=>{if(request.result!==guard.revision){conflict=true;t.abort();}};}for(const [key,value] of Object.entries(ordinary)){t.objectStore('meta').put(value,key);t.objectStore('meta').put(newId(),'settingRevision:'+key);}for(const [key,value] of Object.entries(secrets))t.objectStore('credentials').put(value,key);t.oncomplete=()=>{this.broadcast();resolve();};t.onerror=()=>{};t.onabort=()=>reject(Error(conflict?'配置已在其他窗口变化；当前草稿保留，请先重新读取配置。':'配置保存失败，原配置保留'));});}
 async putMany(values:RecordEntity[]){await this.command(()=>values);}
 async close(){this.invalidateRecordsCache();this.cachedDeviceId=null;this.syncSequenceReady=false;this.channel?.close();this.indexProgressChannel?.close();this.indexProgressListeners.clear();this.listeners.clear();if(typeof window!=='undefined')window.removeEventListener('storage',this.onStorage);(await this.connection).close();}
 async beginGeneration(sessionId:string,generationId:string){await this.setSettingIfUnchanged('activeGeneration:'+sessionId+':'+generationId,{sessionId,generationId,expires:this.now()+15000},[],records=>{const session=records.find(record=>record.id===sessionId&&record.kind==='session'&&!record.deletedAt);if(session?.kind!=='session')throw Error('会话已删除，不能开始生成');assertSessionWritable(session);});}
 async renewGeneration(sessionId:string,generationId:string){const key='activeGeneration:'+sessionId+':'+generationId,database=await this.connection;return new Promise<void>((resolve,reject)=>{const transaction=database.transaction(['meta','records'],'readwrite'),metaStore=transaction.objectStore('meta'),recordStore=transaction.objectStore('records');let failure:unknown,ready=0;const sessionReq=recordStore.get(sessionId),leaseReq=metaStore.get(key);const run=()=>{if(++ready<2)return;try{const session=sessionReq.result as RecordEntity|undefined;if(session?.kind!=='session'||session.deletedAt)throw Error('会话已删除，不能继续生成');assertSessionWritable(session);const lease=leaseReq.result as {sessionId?:string;generationId?:string;expires?:number}|undefined;if(!lease||lease.generationId!==generationId||!lease.expires||lease.expires<=this.now())return;metaStore.put({sessionId,generationId,expires:this.now()+15000},key);metaStore.put(newId(),'settingRevision:'+key);}catch(error){failure=error;transaction.abort();}};sessionReq.onsuccess=run;leaseReq.onsuccess=run;transaction.oncomplete=()=>resolve();transaction.onerror=()=>reject(failure??transaction.error??Error('生成租约续期失败'));transaction.onabort=()=>reject(failure??Error('生成租约续期失败'));});}
 async endGeneration(sessionId:string,generationId:string){const key='activeGeneration:'+sessionId+':'+generationId;await this.setSetting(key,{sessionId,generationId,expires:0});try{const database=await this.connection;await new Promise<void>((resolve,reject)=>{const transaction=database.transaction('meta','readwrite');transaction.objectStore('meta').delete(key);transaction.oncomplete=()=>resolve();transaction.onerror=()=>reject(transaction.error);});}catch{}}
 /** Cross-tab lease protecting newly downloaded cloud blobs before their referencing records commit. */
 async beginCloudSyncLease(leaseId:string,ttlMs=60_000):Promise<void>{
  await this.setSetting('activeCloudSync:'+leaseId,{leaseId,expires:this.now()+Math.max(5_000,ttlMs)},false,true);
 }
 async renewCloudSyncLease(leaseId:string,ttlMs=60_000):Promise<void>{
  await this.setSetting('activeCloudSync:'+leaseId,{leaseId,expires:this.now()+Math.max(5_000,ttlMs)},false,true);
 }
 async endCloudSyncLease(leaseId:string):Promise<void>{
  const key='activeCloudSync:'+leaseId;
  try{
   const database=await this.connection;
   await new Promise<void>((resolve,reject)=>{
    const transaction=database.transaction('meta','readwrite'),meta=transaction.objectStore('meta');
    meta.delete(key);
    meta.delete('settingRevision:'+key);
    transaction.oncomplete=()=>resolve();
    transaction.onerror=()=>reject(transaction.error);
   });
  }catch{}
 }
 /** Reserve validated record versions in memory; no records/changes are written until commit.
  * The closure owns the real batch; callers only receive a clone for prompt compilation. */
 private async listWithMutationVersion():Promise<{records:RecordEntity[];version:string|undefined}>{
  const d=await this.connection;
  return new Promise((resolve,reject)=>{const t=d.transaction(['records','meta']),records=t.objectStore('records').getAll(),version=t.objectStore('meta').get('settingRevision:dbMutationVersion');t.oncomplete=()=>resolve({records:records.result as RecordEntity[],version:version.result as string|undefined});t.onerror=()=>reject(t.error);});
 }
 async prepareCommand(update:(records:RecordEntity[])=>RecordEntity[],guards:{key:string;revision:string|undefined;message?:string}[]=[]){
  const {records:before,version:baseVersion}=await this.listWithMutationVersion();
  const baseRevisions=new Map(before.map(r=>[r.id,r.revision]));
  const values=finalizeMemoryWrites(before,update(structuredClone(before))),after=new Map(before.map(r=>[r.id,r]));values.forEach(r=>after.set(r.id,r));let used=false;
  return {records:structuredClone([...after.values()]),commit:async()=>{if(used)throw Error('预发送事务已经使用，请重新预览');used=true;const apply=(current:RecordEntity[])=>{if(current.length!==baseRevisions.size||current.some(r=>baseRevisions.get(r.id)!==r.revision))throw Error('编译期间资料已变化；消息未提交，输入草稿保留，请重试');return structuredClone(values);};this.preparedCommands.set(apply,values);try{await this.command(apply,{guards:[...guards,{key:'dbMutationVersion',revision:baseVersion,message:'编译期间资料已变化；消息未提交，输入草稿保留，请重试'}]});}finally{this.preparedCommands.delete(apply);}}};
 }
 async command(update:(records:RecordEntity[])=>RecordEntity[],meta:{chapterHistory?:boolean;idleSessions?:string[];guards?:{key:string;revision:string|undefined;message?:string}[];writes?:Record<string,unknown>|((records:RecordEntity[],finalized:RecordEntity[])=>Record<string,unknown>)}={}){
  const nowMs=()=>typeof performance!=='undefined'?performance.now():Date.now();const t0=nowMs();
  const deviceId=await this.deviceId(),database=await this.connection;
  return new Promise<void>((resolve,reject)=>{const transaction=database.transaction(['records','changes','meta',...(meta.chapterHistory?['history']:[])],'readwrite'),store=transaction.objectStore('records'),request=store.getAll(),sequenceRequest=transaction.objectStore('meta').get('syncSequence');let failure:unknown,nextSequence=0,ready=0,commitKinds:string[]=[],commitCount=0;let phaseAt=t0;const stages:Record<string,number>={};const mark=(stage:string)=>{const now=nowMs();stages[stage]=Math.round(now-phaseAt);phaseAt=now;};
   const run=()=>{if(++ready<2)return;const metadata=transaction.objectStore('meta'),tasks=metadata.getAll(IDBKeyRange.bound('activeGeneration:','activeGeneration:\uffff')),guardReads=(meta.guards??[]).map(guard=>({guard,request:metadata.get('settingRevision:'+guard.key)}));let waits=guardReads.length+1;const commit=()=>{if(--waits)return;try{if(tasks.result.some(task=>meta.idleSessions?.includes(task.sessionId)&&task.expires>Date.now()))throw Error('其他窗口仍在生成，不能切换回复版本');for(const {guard,request} of guardReads)if(request.result!==guard.revision)throw Error(guard.message??'预设宏旧状态已变化，本次事务未提交');mark('readAndGuards');const records=request.result as RecordEntity[],values=update(records);mark('update');for(const value of values)if(value.kind==='session'&&!value.deletedAt&&(value.branchState??'active')!=='active'&&tasks.result.some(task=>task?.sessionId===value.id&&task.expires>Date.now()))throw Error('其他窗口仍在生成，请停止后再结束或归档');for(const value of values)if(value.kind==='session'&&value.deletedAt&&tasks.result.some(task=>task?.sessionId===value.id&&typeof task.generationId==='string'&&task.expires>Date.now()))throw Error('其他窗口仍在生成，请停止后再删除会话');const merged=new Map(records.map(record=>[record.id,record]));for(const value of values)merged.set(value.id,value);for(const value of values)validateParents(value,id=>merged.get(id));mark('parents');const reserved=this.preparedCommands.has(update);if(reserved)validateMemoryChanges(records,[...merged.values()],values);const finalized=reserved?values:finalizeMemoryWrites(records,values);mark('finalizeAndValidate');const settingWrites=typeof meta.writes==='function'?meta.writes(records,finalized):(meta.writes??{});commitCount=finalized.length;commitKinds=[...new Set(finalized.map(r=>r.kind))];for(const record of finalized){if(meta.chapterHistory&&record.kind==='chapter'){const previous=records.find((r):r is import('../core/models').Chapter=>r.kind==='chapter'&&r.id===record.id);if(previous&&!sameChapterContent(previous,record)){transaction.objectStore('history').put({id:newId(),chapterId:record.id,savedAt:new Date().toISOString(),chapter:previous});}}store.put(record);transaction.objectStore('changes').put(changeFor(record,deviceId,nextSequence++));}transaction.objectStore('meta').put(nextSequence-1,'syncSequence');if(values.length)metadata.put(newId(),'settingRevision:dbMutationVersion');for(const [key,value] of Object.entries(settingWrites)){metadata.put(value,key);metadata.put(newId(),'settingRevision:'+key);}}catch(error){failure=error;transaction.abort();}};tasks.onsuccess=commit;for(const read of guardReads)read.request.onsuccess=commit;};
   request.onsuccess=run;sequenceRequest.onsuccess=()=>{nextSequence=Number(sequenceRequest.result??0)+1;run();};
   transaction.oncomplete=()=>{const ms=Math.round(nowMs()-t0);mark('persist');this.broadcast({source:'command',count:commitCount,kinds:commitKinds,ms,stages});resolve();};transaction.onerror=()=>reject(transaction.error);transaction.onabort=()=>reject(failure??Error('操作已撤销，原资料保留'));
  });
 }
 async restoreBatch(records:RecordEntity[],history:ChapterHistory[],settings:Record<string,unknown>={},expectedCurrent?:RecordEntity[],guards:{settings?:{key:string;revision:string|undefined}[];history?:ChapterHistory[]}={},syncBaseline?:{sourceDeviceId:string;sequence:number}){
  const secretPlan=settingsRestoreSecrets(settings);if(secretPlan&&secretPlan.repository!==this)throw Error('凭据保留计划不属于此目标仓储');
  const offloadedRecords=await Promise.all(records.map(async record=>{
   if((record.kind==='character'||record.kind==='persona')&&isDataImageUri(record.avatar)){
    return {...record,avatar:await storeDataUrlAsBlob(this,record.avatar)};
   }
   if(record.kind==='session'&&isDataImageUri(record.userAvatar)){
    return {...record,userAvatar:await storeDataUrlAsBlob(this,record.userAvatar)};
   }
   return record;
  }));
  const offloadedSettings={...settings};
  if(offloadedSettings.uiSettings&&typeof offloadedSettings.uiSettings==='object'){
   const ui=offloadedSettings.uiSettings as Record<string,unknown>;
   if(isDataImageUri(ui.background)){
    offloadedSettings.uiSettings={...ui,background:await storeDataUrlAsBlob(this,ui.background)};
   }
  }
  records=offloadedRecords;
  settings=offloadedSettings;
  const deviceId=await this.deviceId(),d=await this.connection;
  return new Promise<void>((resolve,reject)=>{const t=d.transaction(['records','history','changes','meta','credentials'],'readwrite'),store=t.objectStore('records'),meta=t.objectStore('meta'),requests=[store.getAll(),t.objectStore('history').getAll(),meta.getAllKeys(),meta.getAll(),t.objectStore('credentials').getAllKeys(),t.objectStore('credentials').getAll()];let failure:unknown,applied=false;
   const run=()=>{if(applied||requests.some(r=>r.readyState!=='done'))return;applied=true;try{
    const current=requests[0].result as RecordEntity[],saved=requests[1].result as ChapterHistory[],keys=requests[2].result as IDBValidKey[],values=requests[3].result as unknown[],metadata=new Map(keys.map((key,i)=>[String(key),values[i]])),credentials=new Map((requests[4].result as IDBValidKey[]).map((key,i)=>[String(key),(requests[5].result as unknown[])[i]])),mirror=records.some(record=>(record as any).__mirror);
    if(expectedCurrent&&!mirror&&(current.length!==expectedCurrent.length||current.some(record=>!expectedCurrent.some(old=>old.id===record.id&&old.revision===record.revision))))throw Error('恢复准备期间资料已变化，本次未写入，请重新确认恢复。');
    for(const guard of guards.settings??[])if(metadata.get('settingRevision:'+guard.key)!==guard.revision)throw Error('恢复检查后设置已变化，未写入任何资料或设置，请重新检查');
    const historyKey=(items:ChapterHistory[])=>JSON.stringify(uniqueHistory([...items].sort((a,b)=>b.savedAt.localeCompare(a.savedAt))).sort((a,b)=>a.id.localeCompare(b.id)));
    if(guards.history&&historyKey(saved)!==historyKey(guards.history))throw Error('恢复检查后正文历史已变化，请重新检查');
    for(const guard of secretPlan?.guards??[])if(JSON.stringify(credentials.get(guard.key))!==JSON.stringify(guard.value))throw Error('恢复检查后本机凭据已变化，未写入任何资料或设置');
    const merged=new Map([...current,...records].map(record=>[record.id,record]));for(const record of records)validateParents(record,id=>merged.get(id));validateMemoryState([...merged.values()]);
    for(const [key,value] of Object.entries(settings)){if(JSON.stringify(metadata.get(key))===JSON.stringify(value))continue;meta.put(value,key);meta.put(newId(),'settingRevision:'+key);}
    for(const [key,value] of Object.entries(secretPlan?.writes??{})){registerLogSecret(value);t.objectStore('credentials').put(value,key);}
    let next=Number(metadata.get('syncSequence')??0)+1;if(records.length){meta.put(next+records.length-1,'syncSequence');meta.put(newId(),'settingRevision:dbMutationVersion');}
    for(const record of records){const clean=structuredClone(record) as any;delete clean.__mirror;(mirror?store.put(clean):store.add(clean));t.objectStore('changes').add(changeFor(clean,deviceId,next++));}
    for(const item of history){if(saved.some(old=>old.chapterId===item.chapterId&&sameChapterContent(old.chapter,item.chapter)))continue;t.objectStore('history').add(item);saved.push(item);}
    if(mirror&&syncBaseline&&syncBaseline.sourceDeviceId&&syncBaseline.sourceDeviceId!==deviceId&&Number.isInteger(syncBaseline.sequence)&&syncBaseline.sequence>0){
     const cursorKey='syncCursor:'+syncBaseline.sourceDeviceId;
     const existingCursor=Number(metadata.get(cursorKey)??0);
     if(syncBaseline.sequence>existingCursor)meta.put(syncBaseline.sequence,cursorKey);
    }
   }catch(error){failure=error;t.abort();}};
   requests.forEach(r=>r.onsuccess=run);t.oncomplete=()=>{this.broadcast();resolve();};t.onerror=()=>reject(failure??t.error);t.onabort=()=>reject(failure??Error('导入未完成，全部变更已撤销，原数据保留。'));
  });
 }

}

// Older builds may already have duplicate snapshots; present one entry without deleting source data.
function sameChapterContent(a:{title:string;body:string;richBody?:string},b:{title:string;body:string;richBody?:string}){
 return a.title===b.title&&a.body===b.body&&(a.richBody??'')===(b.richBody??'');
}
function uniqueHistory(entries:ChapterHistory[]):ChapterHistory[]{
 const seen=new Set<string>();return entries.filter(h=>{const key=JSON.stringify([h.chapterId,h.chapter.title,h.chapter.body,h.chapter.richBody??'']);if(seen.has(key))return false;seen.add(key);return true;});
}
function validateParents(record:RecordEntity,find:(id:string)=>RecordEntity|undefined){for(const [id,kind] of parentRefs(record)){const parent=find(id);if(!parent||parent.deletedAt&&record.kind!=='memory'||parent.kind!==kind)throw Error('关联资料已删除或不存在，未保存');}}
function checkParents(transaction:IDBTransaction,record:RecordEntity,batch:RecordEntity[]=[]){for(const [id,kind] of parentRefs(record)){const pending=batch.find(item=>item.id===id);if(pending){if(pending.deletedAt||pending.kind!==kind)transaction.abort();continue;}const request=transaction.objectStore('records').get(id);request.onsuccess=()=>{if(!request.result||request.result.deletedAt||request.result.kind!==kind)transaction.abort();};}}
function changeFor(record:RecordEntity,deviceId:string,sequence:number):Change{return {id:newId(),sequence,entityId:record.id,deviceId,revision:record.revision,parentRevision:record.parentRevision,changedAt:record.updatedAt,operation:record.deletedAt?'delete':'put',record:structuredClone(record)};}
function syncKindOrder(kind:RecordEntity['kind']):number{return ({auxiliaryState:0,project:0,character:1,persona:2,worldBook:3,session:4,worldEntry:5,message:6,summary:7,chapter:8,writingNote:9,writingAssistantMessage:10,writingAssistantMemory:11,memory:12} as Record<RecordEntity['kind'],number>)[kind];}
