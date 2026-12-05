export interface SettingsRestoreSecrets {repository:object;guards:{key:string;value:unknown}[];writes:Record<string,unknown>}
const plans=new WeakMap<object,SettingsRestoreSecrets>();
/** Host-only credential preservation. Never serialized into ordinary backups or inspection reports. */
export const registerSettingsRestoreSecrets=(settings:object,plan:SettingsRestoreSecrets)=>plans.set(settings,plan);
export const settingsRestoreSecrets=(settings:object)=>plans.get(settings);
