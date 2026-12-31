import {photoResearchBundle as collectedPhotos} from './photo-research-data';
import raw from '../data/document-research/bundle.json';
import manualPhotos from '../data/manual-photos.json';
import archivePhotos from '../data/seoul-archives/photos.json';
import museumPhotos from '../data/seoul-museum/photos.json';
import seongbukPhotos from '../data/seongbuk-archive/photos.json';
import adminDongMap from '../data/seoul-administrative-dongs.json';
import {manualPhotoItems} from './manual-photos';
import {buildDocentStory,composeByYear} from './docent-story';
import type {DocumentBundle} from './document-research';
import {ServiceError} from './providers';
import {photoResearchCredit,photoResearchImageCandidates,photoResearchThumbnail,type PhotoResearchItem} from './photo-research';
import {imageProxyOrigin,toProxyUrl} from './image-proxy';
import {createPhotoPlacement,placementNote,spansDistricts,titleContradictsCaption,titleNamesPlace,type PhotoPlacement} from './photo-placement';
const documents=raw as unknown as DocumentBundle;
// Team-registered photos plus the pre-collected 서울기록원 index (scripts/harvest-seoul-archives.mjs → build-seoul-archives-photos.mjs).
const registered=[...manualPhotoItems(manualPhotos),...manualPhotoItems(archivePhotos,'seoul-archives'),...manualPhotoItems(museumPhotos,'seoul-museum'),...manualPhotoItems(seongbukPhotos,'seongbuk')];
const misnamed=(item:PhotoResearchItem)=>item.recordType==='visual'&&titleContradictsCaption(item.values['자료명']||'',item.values['내용설명']||'');
const photoResearchBundle={...collectedPhotos,items:collectedPhotos.items.filter(item=>!misnamed(item))};
const manual=registered.filter(item=>!misnamed(item));
/** Original pages of the photos left out above, so the link-only references leave them out as well. */
export const misnamedPhotoSources:ReadonlySet<string>=new Set([...collectedPhotos.items,...registered].filter(misnamed).map(item=>item.sourceUrl||'').filter(Boolean));
const placePhoto=createPhotoPlacement(documents.targets.filter(t=>t.level==='법정동').map(t=>({district:t.district,dong:t.name})));
/** Every record of the dong (for the MCP answer tool, which picks its own evidence). */
export function getFullDocentStory(district:string,dong:string){
 if(!district||!dong||district.length>20||dong.length>30||!documents.targets.some(t=>t.level==='법정동'&&t.district===district&&t.name===dong))throw new ServiceError('STORY_LOCATION','서울 주소를 먼저 선택해 주세요.',400);
 return buildDocentStory(photoResearchBundle,documents,district,dong,manual,item=>placePhoto(item,district,dong));
}
const PHOTO_LIMIT=8;
const fileId=(item:PhotoResearchItem)=>{try{return new URL(item.sourceUrl||'').searchParams.get('fileId')||undefined;}catch{return undefined;}};
const dateFor=(item:PhotoResearchItem)=>item.values['촬영·제작일']||item.values['역사적대상시기']||'시기 미상';
const displayAllowed=(item:PhotoResearchItem)=>!!item.sourceUrl&&photoResearchImageCandidates(item).length>0;
const itemLegalDongs=(item:PhotoResearchItem)=>new Set([item.dong,...(item.regionLinks||[]).filter(link=>link['조사단계']==='법정동').map(link=>link['법정동'])].filter(Boolean));
/** Search every collected, rights-cleared image index for the requested legal dong, then widen to district context. */
export function getRegionalHistoricalPhotoPreviews(district:string,dong:string,limit=PHOTO_LIMIT){
 if(!district||!dong||district.length>20||dong.length>30)return [];
 const safeLimit=Math.max(0,Math.min(PHOTO_LIMIT,Math.floor(limit)));
 if(!safeLimit)return [];
 const bundlePhotos=photoResearchBundle.items.filter(item=>item.recordType==='visual'&&!item.candidate&&!item.correctionOf&&!item.conflictMentioned&&displayAllowed(item));
 const all=[...bundlePhotos,...manual].filter(displayAllowed);
 const exact=all.filter(item=>item.district===district&&itemLegalDongs(item).has(dong));
 const districtMap=(adminDongMap.districts as {name:string;mappings:{administrativeDong:string;legalDongs:string[]}[]}[]).find(item=>item.name===district);
 const adminMapping=districtMap?.mappings.find(item=>item.administrativeDong===dong);
 const mappedLegalDongs=new Set(adminMapping?.legalDongs||[]);
 const administrative=exact.length?[]:all.filter(item=>item.district===district&&[...itemLegalDongs(item)].some(name=>mappedLegalDongs.has(name)));
 // Keep the returned scope honest: indexed-in-dong photos are contextual illustrations, never building evidence.
 const local=(exact.length?exact:administrative).map(item=>({item,scope:'dong' as const}));
 const selected=local.length?local:all.filter(item=>item.district===district).map(item=>({item,scope:'district' as const}));
 // Each photo is judged against the 동 it was filed under; one whose title names another 구's place is dropped.
 const placed=selected.map(({item,scope})=>({item,scope,placement:item.dong?placePhoto(item,district,scope==='dong'&&exact.length?dong:item.dong):undefined})).filter(row=>row.placement!=='elsewhere');
 const order=(placement?:PhotoPlacement)=>placement==='mentioned'?1:placement==='nearby'?2:0;
 const ranked=placed.sort((a,b)=>{
  const mentions=(item:PhotoResearchItem)=>Number([dong,...mappedLegalDongs].some(term=>(item.values['자료명']+' '+item.values['내용설명']).includes(term)));
  return order(a.placement)-order(b.placement)||mentions(b.item)-mentions(a.item)||String(dateFor(a.item)).localeCompare(String(dateFor(b.item)))||a.item.id.localeCompare(b.item.id);
 });
 const seen=new Set<string>();
 return ranked.flatMap(({item,scope:indexScope,placement})=>{
  const key=photoResearchThumbnail(item);
  if(!key||seen.has(key))return [];
  const scope=indexScope==='dong'&&(placement==='nearby'||placement==='mentioned')?'nearby' as const:indexScope;
  const indexedDong=item.dong;
  const relationNote=scope==='nearby'?placementNote(placement,district,exact.length?dong:item.dong):scope==='dong'
   ? `${district} ${dong}${adminMapping&&!exact.length?` 행정동 관할 법정동(${item.dong})`:''} 색인에서 찾은 참고 사진입니다. 입력한 건물·필지의 직접 사진이나 승인된 직접 역사 근거는 아닙니다. 원문에서 촬영 장소를 확인해 주세요.`
   : `${district} 배경 참고 사진입니다${indexedDong?`(자료 색인 위치: ${indexedDong})`:''}. ${dong}이나 입력한 건물·필지의 직접 사진 또는 직접 역사 근거가 아닙니다.`;
  const preview=photoPreview(item,scope,scope==='dong'?'dong_context':scope==='nearby'?'nearby_context':'district_context',relationNote);
  if(!preview)return [];
  seen.add(key);
  return [preview];
 }).slice(0,safeLimit);
}
type PreviewScope='place'|'dong'|'nearby'|'district';
function photoPreview(item:PhotoResearchItem,scope:PreviewScope,relationType:string,relationNote:string){
 const original=photoResearchThumbnail(item),sourceUrl=item.sourceUrl;
 if(!original||!sourceUrl)return null;
 const id=fileId(item)||item.id, title=item.values['자료명']||item.id, date=dateFor(item);
 const imageUrl=toProxyUrl(imageProxyOrigin(),original),credit=photoResearchCredit(item),license=item.values['이용조건']||'';
 const caption=[date,title,credit].filter(Boolean).join(' · ');
 return {evidenceId:item.id,mediaId:id,sourceRecordId:id,title,date,scope,relationType,relationNote,imageUrl,alternateUrls:[original],sourceUrl,credit,terms:license,license,verificationStatus:'source_metadata_only' as const,previewPurpose:'illustration_only' as const,formalEvidenceApproval:'unchanged' as const,caption,relatedEvidenceIds:[] as string[]};
}
/**
 * Photos whose title names the place itself, wherever the index filed them. 성수대교's photos sit under
 * 압구정동 and 옥수동, so a search by 동 alone never reached them.
 */
export function getPlaceNamePhotos(name:string,district='',limit=PHOTO_LIMIT){
 const place=(name||'').trim();
 if(!place||place.length>60)return [];
 const bundlePhotos=photoResearchBundle.items.filter(item=>item.recordType==='visual'&&!item.candidate&&!item.correctionOf&&!item.conflictMentioned);
 const seen=new Set<string>(),rows:{item:PhotoResearchItem;around:boolean}[]=[];
 for(const item of [...bundlePhotos,...manual]){
  const title=item.values['자료명']||'';
  if(!title.normalize('NFKC').replace(/\s+/g,'').includes(place.normalize('NFKC').replace(/\s+/g,'')))continue;
  const relation=titleNamesPlace(title,place,item.district);
  if(!relation||!displayAllowed(item))continue;
  // Two 구 can each have a 중앙시장; only bridges and the like may be filed under another 구.
  if(district&&item.district!==district&&!spansDistricts(place))continue;
  if(item.dong&&!spansDistricts(place)&&placePhoto(item,item.district,item.dong)==='elsewhere')continue;
  const image=photoResearchThumbnail(item)!,key=title.replace(/\s+/g,'')+'|'+dateFor(item);
  if(seen.has(image)||seen.has(key))continue;
  seen.add(image);seen.add(key);rows.push({item,around:relation==='around'});
 }
 return rows.sort((a,b)=>Number(a.around)-Number(b.around)||String(dateFor(a.item)).localeCompare(String(dateFor(b.item)))||a.item.id.localeCompare(b.item.id)).flatMap(({item,around})=>{
  const preview=photoPreview(item,around?'nearby':'place',around?'place_surroundings':'place_name_match',around
   ? `${place} 주변을 찍은 자료 사진입니다. ${place} 자체의 사진이 아닙니다.`
   : `자료 제목에 ${place}이(가) 적힌 사진입니다. 제목으로 연결했으며 현재 건물·부지와 같은지는 원문에서 확인해 주세요.`);
  return preview?[{...preview,description:(item.values['내용설명']||'').replace(/\s+/g,' ').trim().slice(0,400)}]:[];
 }).slice(0,Math.max(0,Math.min(PHOTO_LIMIT,Math.floor(limit))));
}
/** Photos of this place and this 동 fill the eight slots first; loosely related ones only top up a thin set. */
const LOOSE_FILL=4;
export function selectDocentPhotos<T extends {scope:string;imageUrl:string;evidenceId:string;alternateUrls?:string[];sourceRecordId?:string}>(photos:readonly T[],limit=PHOTO_LIMIT):T[]{
 const seen=new Set<string>();
 const unique=photos.filter(photo=>{
  const keys=[photo.sourceRecordId,photo.alternateUrls?.[0]||photo.imageUrl,photo.evidenceId].filter((key):key is string=>!!key);
  if(keys.some(key=>seen.has(key)))return false;
  keys.forEach(key=>seen.add(key));return true;
 });
 const close=unique.filter(photo=>photo.scope==='place'||photo.scope==='dong').slice(0,limit);
 return [...close,...unique.filter(photo=>photo.scope!=='place'&&photo.scope!=='dong').slice(0,Math.max(0,Math.min(LOOSE_FILL,limit)-close.length))];
}
/** Backwards-compatible name for callers from the PR #81 implementation. */
export const getMaJangHistoricalPhotoHighlights=getRegionalHistoricalPhotoPreviews;
/** focus: names near the searched address (building name) whose records should be preferred in each year. */
export function getDocentStory(district:string,dong:string,focus:string[]=[]){
 if(!district||!dong||district.length>20||dong.length>30||!documents.targets.some(t=>t.level==='법정동'&&t.district===district&&t.name===dong))throw new ServiceError('STORY_LOCATION','서울 주소를 먼저 선택해 주세요.',400);
 const story=buildDocentStory(photoResearchBundle,documents,district,dong,manual,item=>placePhoto(item,district,dong));
 return {...story,scenes:composeByYear(story.scenes,focus)};
}
