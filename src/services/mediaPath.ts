export function mediaPath(uri:string,base:string) {
  const prefix=base.replace(/\/+$/,'')+'/storage/v1/object/';
  if(!uri.startsWith(prefix))return null;
  const parts=/^(?:public|authenticated|sign)\/(avatars|attachments)\/([^?#]+)/.exec(uri.slice(prefix.length));
  if(!parts)throw Error('Invalid storage reference');
  const path=decodeURIComponent(parts[2]);
  if(path.split('/').some(x=>!x||x==='..'||x==='.')||/[?#%\\]/.test(path))throw Error('Invalid media path');
  return {bucket:parts[1],path};
}
export function mediaReference(base:string,bucket:string,path:string){
  return base.replace(/\/+$/,'')+'/storage/v1/object/authenticated/'+bucket+'/'+path.split('/').map(encodeURIComponent).join('/');
}

export function allowedLocal(uri:string,viewer:string|null){
  if(!/^(file:|\/)/i.test(uri))return true;
  try{
    const path=decodeURIComponent(uri).split(/[?#]/)[0];
    if(/[\\%]/.test(path)||path.split('/').some(p=>p==='..'||p==='.'))return false;
    const parts=path.split('/').filter(Boolean);
    return parts.every((p,i)=>p.toLowerCase()!=='accounts'||(!!viewer&&parts[i+1]===viewer));
  }catch{return false}
}
export function cloudAttachment(uri?:string|null){
  return uri && /^(file:|content:|ph:|\/)/i.test(uri)?null:uri;
}
