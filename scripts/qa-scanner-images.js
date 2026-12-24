// Simulator-only entry. Seed Library/Caches/qa09-images with 0.png..4.png
// from the five synthetic samples and run qa-scanner-vision.swift locally.
import 'expo-router/entry';
import {router} from 'expo-router';
import * as FS from 'expo-file-system';
import {setLocalReceiptReader} from '../src/services/receiptOcr';
const dir=FS.cacheDirectory+'qa09-images/';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let index=4;
let finished=false;
setLocalReceiptReader(async data=>{
  const id=index;
  if(id<0||!data.startsWith('data:image/'))throw Error('Unexpected image request');
  await FS.writeAsStringAsync(dir+id+'.tmp',data.split(',')[1],{encoding:FS.EncodingType.Base64});
  await FS.moveAsync({from:dir+id+'.tmp',to:dir+id+'.jpg'});
  for(let i=0;i<240;i++){
    if((await FS.getInfoAsync(dir+id+'.json')).exists){
      const result=JSON.parse(await FS.readAsStringAsync(dir+id+'.json'));
      finished=true;
      return result;
    }
    await wait(500);
  }
  throw Error('Local Apple Vision reader timeout');
});
async function run(){
  for(;index>=0;index--){
    finished=false;
    router.push({pathname:'/shared-payment',params:{imageUri:dir+index+'.png',shareMode:'manual_review'}});
    for(let i=0;i<260&&!finished;i++)await wait(500);
    if(!finished)throw Error('Image review did not finish');
    await wait(1200);
  }
  await FS.writeAsStringAsync(dir+'done','5');
}
setTimeout(()=>run().catch(e=>FS.writeAsStringAsync(dir+'error',e.message)),10000);
