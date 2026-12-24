export type Bucket='todo'|'sent'|'done';
export type Action='list'|'yes'|'no'|'accept'|'decline'|'file'|'restore';
export type RequestItem={
  id:string; source:string; name:string; peer:string; at:string|null; state:string; bucket:Bucket;
} & (
  {kind:'invite';group:boolean} |
  {kind:'poll';question:string;votes:number;members:number} |
  {kind:'settlement'|'payment'|'claim';amount:number;currency:string;outgoing:boolean}
);
export type Execute=(action:Action,item?:RequestItem)=>Promise<unknown>;

export function readInbox(response:unknown,viewer:string):RequestItem[] {
  const data=response as {viewer?:string;items?:RequestItem[]}|null;
  if(!viewer || data?.viewer!==viewer || !Array.isArray(data.items)) throw Error('Session changed');
  return data.items.filter(x=>x && x.id && x.source && typeof x.name==='string' && typeof x.peer==='string' &&
    ['todo','sent','done'].includes(x.bucket) &&
    (x.kind==='invite'||(x.kind==='poll'&&typeof x.question==='string')||
     (['settlement','payment','claim'].includes(x.kind)&&'amount' in x&&Number.isSafeInteger(x.amount)&&x.amount>0)))
    .sort((a,b)=>(Date.parse(b.at||'')||0)-(Date.parse(a.at||'')||0));
}
export function destination(item:RequestItem,settle=false) {
  const base=`/trip/${item.source}` as const;
  if(item.kind==='poll'||(item.kind==='invite'&&item.group))return `${base}/plan` as const;
  if(settle && item.kind==='settlement')return `${base}/info?tab=settle` as const;
  return base;
}
