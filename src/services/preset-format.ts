import type {PromptPreset} from './preset';
export function usesSTStructure(preset:string|PromptPreset):boolean{return typeof preset!=='string'&&(preset.format==='st'||preset.blocks.some(block=>block.injectionPosition!==undefined||block.injectionTrigger?.length));}
