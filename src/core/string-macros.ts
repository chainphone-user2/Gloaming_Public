import type {VariableSource} from './auxiliary';
export interface StringMacroState {variables:Record<string,string>;applied:string[];baselineId?:string;reason?:string;sources?:VariableSource[]}
export interface StringMacroReply {version:1;generationId:string;before:StringMacroState;after:StringMacroState;globalBefore:StringMacroState;globalAfter:StringMacroState}
