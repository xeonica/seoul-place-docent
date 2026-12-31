import codes from '../data/seoul-district-codes.json';
import {readDistrictArchiveAsset} from '@/lib/video-records-asset';
import {mentionsDong,mentionsPlaceName,mentionsRoadNumber,mentionsParcel,mentionsRoad,parcelText,roadParts} from './place-mentions';

type ArchiveRecord={id:string;kind:'photo'|'article';title:string;url:string;places:string;text:string;date:string;publisher:string;rights:string;review:string};
export type ArchiveScope='same_address'|'same_parcel'|'same_name'|'neighborhood'|'same_road';
/** What each match does and does not prove. Only text was compared, never the building itself. */
export const ARCHIVE_SCOPES:Record<ArchiveScope,string>={
 same_address:'같은 도로명주소가 적힌 자료(당시 건물이 지금 건물과 같은지는 미확인)',
 same_parcel:'같은 지번이 적힌 자료(당시 건물이 지금 건물과 같은지는 미확인)',
 same_name:'같은 장소 이름이 적힌 자료(동일 장소인지는 미확인)',
 neighborhood:'같은 동네 자료(이 건물의 기록이 아님)',
 same_road:'같은 길 이름이 적힌 자료(이 건물의 기록이 아님)',
};
const order=Object.keys(ARCHIVE_SCOPES) as ArchiveScope[];
export type ArchivePlace={district:string;dong?:string;placeName?:string;roadAddr?:string;lnbrMnnm?:string;lnbrSlno?:string;mtYn?:string};
const districtCodes:Record<string,string>=codes;
const loaded=new Map<string,Promise<ArchiveRecord[]>>();
async function load(district:string){
 const code=districtCodes[district];if(!code)return null;
 let ready=loaded.get(code);
 if(!ready){
  ready=(async()=>{
   const stream=new Blob([new Uint8Array(await readDistrictArchiveAsset(code))]).stream().pipeThrough(new DecompressionStream('gzip'));
   return (await new Response(stream).json() as {records:ArchiveRecord[]}).records;
  })();
  loaded.set(code,ready);
  if(loaded.size>3)loaded.delete(loaded.keys().next().value!);
  ready.catch(()=>loaded.delete(code));
 }
 return ready;
}
const year=(date:string)=>Number(/(?:1[89]|20)\d{2}/.exec(date)?.[0]||0);
// Crime and accident reports name a dong but say little about the place's history.
const incident=/구속|영장|살해|피살|숨진|숨져|사망|검거|피의자|절도|강도|성폭행|추행|자살|투신|가출|뺑소니|윤화/;
/** Take one record per decade in turn, oldest first, so one busy year cannot fill the list. */
function acrossDecades<T extends {record:ArchiveRecord;strength:number}>(items:T[]){
 const sorted=[...items].sort((a,b)=>b.strength-a.strength||(year(a.record.date)||9999)-(year(b.record.date)||9999)||a.record.id.localeCompare(b.record.id));
 const groups=new Map<number,T[]>();
 for(const item of sorted){const decade=Math.floor((year(item.record.date)||99990)/10);groups.set(decade,[...(groups.get(decade)||[]),item]);}
 const decades=[...groups.keys()].sort((a,b)=>a-b),result:T[]=[];
 for(let round=0;result.length<items.length;round++)for(const decade of decades){const item=groups.get(decade)![round];if(item)result.push(item);}
 return result;
}
export async function searchDistrictArchive(place:ArchivePlace,{limit=5,offset=0,query=''}:{limit?:number;offset?:number;query?:string}={}){
 const words=query.normalize('NFKC').toLocaleLowerCase().split(/\s+/).filter(Boolean);
 const empty={source:'district_archive' as const,photos:[],articles:[]};
 let records:ArchiveRecord[]|null;
 try{records=await load(place.district);}catch{return {...empty,status:'unavailable' as const,total:0,counts:{}};}
 if(!records)return {...empty,status:'unsupported_district' as const,total:0,counts:{}};
 const road=roadParts(place.roadAddr),parcel=parcelText(place);
 const matches=records.flatMap(record=>{
  const named=`${record.title} | ${record.places}`,all=`${named} | ${record.text}`;
  if(words.length&&!words.every(word=>all.toLocaleLowerCase().includes(word)))return [];
  const scope:ArchiveScope|null=road&&mentionsRoadNumber(all,road)?'same_address'
   :place.dong&&parcel&&mentionsParcel(all,place.dong,parcel)?'same_parcel'
   :place.placeName&&mentionsPlaceName(all,place.placeName)?'same_name'
   :place.dong&&mentionsDong(all,place.dong)?'neighborhood'
   :road&&mentionsRoad(named,road)?'same_road':null;
  if(!scope)return [];
  const strength=scope!=='neighborhood'?(record.title.includes(place.placeName||'\n')?3:2)
   :mentionsDong(record.title,place.dong!)?3:mentionsDong(record.places,place.dong!)?(record.places.length<=40?2:1):0;
  return [{record,scope,strength:incident.test(record.title)?-1:strength}];
 });
 const unique=(items:typeof matches)=>{const seen=new Set<string>();return items.filter(({record})=>!seen.has(record.url)&&!!seen.add(record.url));};
 const links=(items:typeof matches)=>new Set(items.map(({record})=>record.url)).size;
 const counts=Object.fromEntries(order.map(scope=>[scope,links(matches.filter(match=>match.scope===scope))]).filter(([,count])=>count));
 const pick=(kind:ArchiveRecord['kind'])=>unique(order.flatMap(scope=>acrossDecades(matches.filter(match=>match.scope===scope&&match.record.kind===kind))))
  .slice(offset,offset+limit).map(({record,scope})=>({id:record.id,kind:record.kind,scope,scopeNote:ARCHIVE_SCOPES[scope],title:record.title,date:record.date||null,publisher:record.publisher||null,
   place:record.places.slice(0,120)||null,summary:record.text.slice(0,200)||null,sourceUrl:record.url,rights:record.rights||null,reviewStatus:record.review,usableAsVerifiedEvidence:false}));
 return {source:'district_archive' as const,status:'ready' as const,total:links(matches),counts,photos:pick('photo'),articles:pick('article'),
  note:'구별로 모은 사진·신문기사 목록에서 주소, 지번, 장소 이름, 동 이름이 적힌 자료를 찾은 후보입니다. scope와 scopeNote의 범위를 넘어 이 건물의 기록처럼 서술하지 마세요. 기사 날짜는 발행일이며 사건 날짜와 다를 수 있습니다. 사진은 이용조건을 확인하기 전까지 원문 링크로만 안내하세요.'};
}
