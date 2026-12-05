import type {Message} from './models';
import type {AuxiliaryState} from './auxiliary';
import type {StringMacroState} from './string-macros';
/** Frozen evidence is not a second visible chat history and never follows the parent's future. */
export interface StateBase {version:1;capturedAt:string;source:{sessionId:string;revision:string;atMessageId?:string;candidateId?:string;contentVersion?:string};evidence:Message[];auxiliary?:AuxiliaryState;presetMacros?:StringMacroState;state:'ready'|'needs-recovery';reason?:string}
