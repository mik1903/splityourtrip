// This identifier is local only. Database access always uses Supabase Auth.
let owner:string|null=null;
let epoch=0;
const listeners=new Set<()=>void>();
export const accountId=()=>owner;
export const accountEpoch=()=>epoch;
export function onAccountChange(listener:()=>void) {
  listeners.add(listener);
  return ()=>{listeners.delete(listener)};
}
export function activateAccount(id?:string|null){
  if((id||null)===owner)return;
  owner=id||null;
  epoch++;
  for(const notify of listeners)notify();
}
export function storageKey(key:string) {
  if(/^@splityourtrip_(theme|theme_mode|theme_onboarded|last_dismissed_version)$/.test(key))return key;
  return owner ? '@syt_account/'+encodeURIComponent(owner)+'/'+key : null;
}
