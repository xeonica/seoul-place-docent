import {env} from 'cloudflare:workers';
/** Read the same deployment's static assets, without an external HTTP request. */
export async function readVideoRecordAsset(key:string){
 if(!/^\d+$/.test(key)||!env.ASSETS)throw new Error('Video assets unavailable');
 const response=await env.ASSETS.fetch('https://assets.local/research/video-records/'+key+'.json.gz');
 if(!response.ok)throw new Error('Video provenance asset is missing');
 return new Uint8Array(await response.arrayBuffer());
}
export async function readDistrictArchiveAsset(code:string){
 if(!/^11\d{3}$/.test(code)||!env.ASSETS)throw new Error('District archive unavailable');
 const response=await env.ASSETS.fetch('https://assets.local/research/district-archive/'+code+'.json.gz');
 if(!response.ok)throw new Error('District archive is missing');
 return new Uint8Array(await response.arrayBuffer());
}
