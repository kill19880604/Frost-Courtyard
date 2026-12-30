// Static same-origin worker for the exact original perimeter optical algorithm.
import {buildLensPixels} from './glass-optics.js';
self.onmessage = async ({data}) => {
 const {id,w,h,radius}=data;
 if(!Number.isSafeInteger(id)||!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<1||h<1||w>16384||h>16384||!Number.isFinite(radius)||radius<2||radius>8192)return;
 const {width,height,data:pixels}=buildLensPixels(w,h,radius);
 const canvas=new OffscreenCanvas(width,height),ctx=canvas.getContext('2d');
 ctx.putImageData(new ImageData(pixels,width,height),0,0);
 const blob=await canvas.convertToBlob({type:'image/png'});
 self.postMessage({id,blob});
};
