import type {AuxiliaryMessage,AuxiliaryBaseline} from './auxiliary';
import type {PsychologyReport} from './psychology';
import type {StringMacroReply,StringMacroState} from './string-macros';
import type {ReplyIdentity} from './state-identity';
import type {CoreState,StepReport} from '../psychology-core';
export interface ReplyCandidate {version:1;identity:ReplyIdentity;contentVersion:string;speakerIdentityVersion?:1;speakerName?:string;text:string;incomplete?:boolean;capturedAt:string;availability:'complete'|'needs-recovery';auxiliary?:AuxiliaryMessage;auxiliaryBaseline?:AuxiliaryBaseline;psychologyReport?:PsychologyReport;characterStateSnapshot?:{before:CoreState;after:CoreState;report?:StepReport};presetMacroReply?:StringMacroReply;presetMacroBaseline?:{state:StringMacroState;anchor:import('./auxiliary').VariableSource}}
export interface CandidateRecovery {messageId:string;candidateId:string;reason:string;auxiliary?:boolean;psychology?:boolean;macros?:boolean}
