/** Native code imports only: no dynamic registration, plugin loader or second database. */
export type {AuxiliaryState,AuxiliaryBaseline,AuxiliaryMessage,AuxiliaryPlan,AuxiliarySnapshot,VariableValue,Variables,VariableScope,VariableSource} from '../../core/auxiliary';
export {beginAuxiliary,commitAuxiliary,globalState,globalVariableId,validSources,sourceOf,validateAuxiliaryRecord,saveVariableBaseline,remapAuxiliary,boundVariableHistory,variableHistoryLimits} from './state';
export type {VariablePolicy} from './state';
export {variableRuntime,jsonValue,variableObject,writePath,checkProtected} from './variables';
export {readPath} from './read-path';
export {readTemplateSnapshot} from './read';
