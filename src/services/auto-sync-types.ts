import type {SyncChange} from './sync';
export interface AutoCheckpoint {serverId:string;sent:number;cursor:number}
export interface AutoEvent {sequence:number;sourceDeviceId:string;change:SyncChange;conflict:boolean}
export interface ExchangeResult {serverId:string;accepted:number;cursor:number;events:AutoEvent[];hasMore:boolean}
export const autoCheckpointKey='autoSyncCheckpoint';
