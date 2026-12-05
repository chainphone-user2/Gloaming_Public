export interface ChunkManifest {format:'narrative-workbench-transfer-manifest';version:1;transferId?:string;sourceDeviceId:string;chunkBytes:number;chunkCount:number;totalBytes:number;payloadHash:string;recordsHash?:string;createdAt:string;expiresAt?:string}
export interface ChunkProgress {completed:number;total:number;bytes:number;totalBytes:number}
export function chunkCount(totalBytes:number,chunkBytes=4*1024*1024){if(!Number.isSafeInteger(totalBytes)||totalBytes<1||!Number.isSafeInteger(chunkBytes)||chunkBytes<1)return 0;return Math.ceil(totalBytes/chunkBytes);}
export function chunkBounds(totalBytes:number,index:number,chunkBytes=4*1024*1024){const count=chunkCount(totalBytes,chunkBytes);if(!count||!Number.isSafeInteger(index)||index<0||index>=count)throw Error('分块序号无效');const start=index*chunkBytes;return {start,end:Math.min(totalBytes,start+chunkBytes)};}
const SHA256_K=new Uint32Array([
0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
]);
export function fallbackSha256(input:ArrayBuffer){
 const bytes=new Uint8Array(input),length=bytes.length,padded=new Uint8Array((((length+9+63)>>>6)<<6)>>>0);
 padded.set(bytes);padded[length]=128;
 const view=new DataView(padded.buffer);
 view.setUint32(padded.length-4,(length<<3)>>>0);
 view.setUint32(padded.length-8,Math.floor(length/0x20000000));
 const h=new Uint32Array([1779033703,3144134277,1013904242,2773480762,1359893119,2600822924,528734635,1541459225]),w=new Uint32Array(64);
 // Keep all rounds in scalar arithmetic: allocating arrays/reducers per round
 // makes synchronous memory signatures block the browser on large histories.
 const ro=(x:number,n:number)=>((x>>>n)|(x<<(32-n)))>>>0;
 for(let offset=0;offset<padded.length;offset+=64){
  for(let i=0;i<16;i++)w[i]=view.getUint32(offset+i*4);
  for(let i=16;i<64;i++){const x=w[i-15],y=w[i-2],s0=ro(x,7)^ro(x,18)^(x>>>3),s1=ro(y,17)^ro(y,19)^(y>>>10);w[i]=(w[i-16]+s0+w[i-7]+s1)>>>0;}
  let a=h[0],b=h[1],c=h[2],d=h[3],e=h[4],f=h[5],g=h[6],j=h[7];
  for(let i=0;i<64;i++){
   const S1=ro(e,6)^ro(e,11)^ro(e,25),ch=(e&f)^(~e&g),t1=(j+S1+ch+SHA256_K[i]+w[i])>>>0;
   const S0=ro(a,2)^ro(a,13)^ro(a,22),maj=(a&b)^(a&c)^(b&c),t2=(S0+maj)>>>0;
   j=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;
  }
  h[0]=(h[0]+a)>>>0;h[1]=(h[1]+b)>>>0;h[2]=(h[2]+c)>>>0;h[3]=(h[3]+d)>>>0;
  h[4]=(h[4]+e)>>>0;h[5]=(h[5]+f)>>>0;h[6]=(h[6]+g)>>>0;h[7]=(h[7]+j)>>>0;
 }
 return Array.from(h,value=>value.toString(16).padStart(8,'0')).join('');
}
export async function sha256(value:ArrayBuffer|Blob){const buffer=value instanceof Blob?await value.arrayBuffer():value;const subtle=globalThis.crypto?.subtle;if(subtle){const digest=await subtle.digest('SHA-256',buffer);return [...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('');}return fallbackSha256(buffer);}
export async function uploadChunks(file:Blob,manifest:ChunkManifest,code:string,fetcher=fetch,onProgress?:(progress:ChunkProgress)=>void,signal?:AbortSignal){if(file.size!==manifest.totalBytes)throw Error('文件大小与 manifest 不一致');const expected=chunkCount(file.size,manifest.chunkBytes);if(!Number.isSafeInteger(manifest.chunkCount)||manifest.chunkCount!==expected)throw Error('manifest 分块数量与文件大小不一致');let bytes=0;for(let index=0;index<expected;index++){const {start,end}=chunkBounds(file.size,index,manifest.chunkBytes),chunk=file.slice(start,end),hash=await sha256(chunk),response=await fetcher(`/api/transfer/chunks/${code}/${index}`,{method:'PUT',headers:{'X-Chunk-SHA256':hash},body:chunk,signal});if(!response.ok)throw Error((await response.json().catch(()=>({}))).error??'分块上传失败');bytes+=end-start;onProgress?.({completed:index+1,total:expected,bytes,totalBytes:file.size});}if(bytes!==file.size)throw Error('分块上传字节数不完整');}
