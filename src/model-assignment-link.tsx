import {useEffect,useState} from 'react';
import {createPortal} from 'react-dom';
import type {Repository} from './data/repository';
import {ModelSettings} from './model-settings';
import {type ModelProfile, type GlobalRoleProfiles} from './services/model-profiles';
import type {ModelConfig} from './services/provider';

type Purpose = 'summary'|'memory'|'scene'|'arc'|'assistant'|'retrieval';
export function ModelAssignmentLink({repository,purpose}:{repository:Repository;purpose:Purpose}){
  const [open,setOpen]=useState(false),[name,setName]=useState('');
  useEffect(()=>{
    let live=true;
    const refresh=()=>{
      void repository.settingsSnapshot(['modelProfiles','modelConfig','activeModelProfile','globalRoleProfiles','writingModelConfig'],[]).then(snapshot=>{
        const items=(snapshot.values.modelProfiles??[]) as ModelProfile[];
        const roles=(snapshot.values.globalRoleProfiles??{}) as GlobalRoleProfiles;
        const legacyWriting=(snapshot.values.writingModelConfig??{}) as {profileId?:string};
        const ids={summary:roles.summaryProfileId,memory:roles.memoryProfileId||roles.summaryProfileId,scene:roles.sceneProfileId,
          arc:roles.arcProfileId||roles.summaryProfileId,assistant:roles.assistantProfileId||legacyWriting.profileId||roles.storyProfileId,retrieval:undefined};
        const model=items.find(p=>p.id===(ids[purpose]||snapshot.values.activeModelProfile));
        const legacyConfig=snapshot.values.modelConfig as ModelConfig|undefined;
        const label=model?model.name+' · '+model.config.model:(!items.length&&legacyConfig?.model?'原有连接 · '+legacyConfig.model:'未配置');
        if(live)setName(label);
      }).catch(()=>{if(live)setName('读取失败');});
    };
    refresh();
    const off=repository.onChange(refresh);
    return ()=>{live=false;off();};
  },[repository,purpose,open]);
  return <><button type="button" onClick={()=>setOpen(true)}>模型分配{purpose!=='retrieval'&&name?' · '+name:''}</button>
    {open&&createPortal(<ModelSettings initialAssignment focusPurpose={purpose} repository={repository} onSaved={()=>{}} onClose={()=>setOpen(false)}/>,document.body)}</>;
}
