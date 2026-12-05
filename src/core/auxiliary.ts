import type {LogicalSourceIdentity} from './state-identity';
import type {PsychologyState} from './psychology';
/** JSON data shared by the native auxiliary and template modules. No executable values. */
export type VariableValue=null|boolean|number|string|VariableValue[]|{[key:string]:VariableValue};
export type Variables=Record<string,VariableValue>;
export type VariableScope='global'|'local'|'message'|'initial'|'cache';
export interface VariableSource extends LogicalSourceIdentity {id:string;text:string;variant:number}
export interface AuxiliaryState {version:1;local:Variables;message:Variables;sources:VariableSource[];generationId?:string;reason?:string;baselineId?:string;baselineOwner?:'auxiliary'|'psychology';psychology?:PsychologyState}
export interface AuxiliaryBaseline {state:AuxiliaryState;anchor:VariableSource}
export interface PsychologyBoundary {prefix:string;variant:number}
export interface AuxiliaryMessage {psychologyBoundary?:PsychologyBoundary;version:1;before:AuxiliaryState;after:AuxiliaryState;globalBefore:Variables;globalAfter:Variables;generationId:string}
export interface AuxiliaryPlan {version:1;sessionId:string;sessionRevision:string;globalRevision:string|null;before:AuxiliaryState;after:AuxiliaryState;globalBefore:Variables;globalInput:Variables;globalAfter:Variables;reset?:boolean;operations:number}

export interface AuxiliarySnapshot {scopes?:Partial<Record<VariableScope,Variables>>;message?:{id:string;revision:string;variant:number};world?:{id:string;name:string;content:string;bookId?:string;bookName?:string}[];auxiliary?:AuxiliaryPlan}
