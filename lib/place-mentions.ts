import codes from '../data/seoul-district-codes.json';
/** Text rules for deciding whether a record names a place. Plain substring search made 화동 match 도화동. */
const districtNames=Object.keys(codes);
const gluedDistrict=new RegExp(`(${districtNames.join('|')})(?=[가-힣])`,'g');
const escape=(value:string)=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const text=(value:string)=>value.normalize('NFKC').replace(/[・ㆍ‧]/g,'·');
// These 법정동 names are also everyday words, so they count only right after a 구 name or as a place entry of their own.
const everydayWords=new Set(['합동','중동']);
const cache=new Map<string,RegExp>();
function dongPattern(dong:string){
 const known=cache.get(dong);if(known)return known;
 const base=/동$/.test(dong)?dong.slice(0,-1):'';
 let source:string;
 if(everydayWords.has(dong))source=`(?:구\\s?|(?:^|\\|)\\s*)${escape(dong)}(?![가-힣])`;
 else if(!base)source=`(?<![가-힣])${escape(dong)}(?!\\d)`;
 else{
  // 상계1동, 상계3·4동 are parts of 상계동; 방학동안 and 정동진 are other words.
  const tail=`(?!\\d+가|안(?![가-힣])|물|력|료|시(?!장)|진|영)`;
  source=`(?<![가-힣]|[가-힣]\\s?제)${escape(base)}(?:\\s?제?\\d{1,2}(?:[·,.~]\\d{1,2})*)?동${tail}`;
  if(base.length>1)source+=`|(?<![가-힣])${escape(base)}\\d{0,2}·(?:[가-힣]{1,5}\\d{0,2}·)*[가-힣]{1,5}\\d{0,2}동`;
 }
 const pattern=new RegExp(source,'u');cache.set(dong,pattern);return pattern;
}
export function mentionsDong(value:string,dong:string){
 const input=text(value).replace(gluedDistrict,'$1 ');
 return dongPattern(text(dong)).test(input);
}
/** The same rule for BigQuery, whose regular expressions have no lookaround. */
export function dongSqlPattern(dong:string){
 const name=text(dong).trim();if(!name)return '';
 const base=/동$/.test(name)?name.slice(0,-1):'';
 if(everydayWords.has(name))return `(?:구 ?|^|[|] ?)${escape(name)}(?:$|[^가-힣])`;
 if(!base)return `(?:^|[^가-힣]|[가-힣]구)${escape(name)}(?:$|[^0-9])`;
 return `(?:^|[^가-힣]|[가-힣]구)${escape(base)}(?: ?제?[0-9]{1,2}(?:[·,.~][0-9]{1,2})*)?동(?:$|시장|[^0-9안물력료시진영])`;
}
/** True when the text names some other 구 but never this one: 은평구 신사동 is not 강남구 신사동. */
export const namesOtherDistrict=(value:string,district:string)=>!value.includes(district)&&districtNames.some(name=>new RegExp(`(?<![가-힣])${name}`).test(value));
export type RoadParts={road:string;number:string};
export function roadParts(roadAddr?:string):RoadParts|null{
 const match=/([가-힣0-9·.]+(?:대로|로|길))\s+(?:지하\s*)?(\d+(?:-\d+)?)(?=\s|,|\(|$)/.exec(text(roadAddr||''));
 return match?{road:match[1],number:match[2]}:null;
}
const roadSource=(road:string)=>`(?<![가-힣0-9])${escape(road).replace(/(\d+)/,'\\s?$1')}`;
export const mentionsRoadNumber=(value:string,{road,number}:RoadParts)=>new RegExp(`${roadSource(road)}\\s*${escape(number)}(?![\\d-]|\\s*[가-힣]*길)`,'u').test(text(value));
export const mentionsRoad=(value:string,{road}:RoadParts)=>new RegExp(`${roadSource(road)}(?!\\s?\\d*[가-힣]?길)`,'u').test(text(value));
export function parcelText(place:{lnbrMnnm?:string;lnbrSlno?:string;mtYn?:string}){
 const main=Number(place.lnbrMnnm),sub=Number(place.lnbrSlno||0);
 return main?`${place.mtYn==='1'?'산':''}${main}${sub?`-${sub}`:''}`:'';
}
export const mentionsParcel=(value:string,dong:string,parcel:string)=>new RegExp(`(?<![가-힣])${escape(text(dong))}\\s*${parcel.startsWith('산')?'산\\s*'+escape(parcel.slice(1)):escape(parcel)}(?![\\d-])`,'u').test(text(value));
const compact=(value:string)=>text(value).toLocaleLowerCase().replace(/[\s·()\-_.,]/g,'');
const generic=/^(?:제?\d*(?:근린생활시설|오피스텔|다세대주택|다가구주택|주택|아파트|상가|빌딩|빌라|건물|주민센터|경로당|어린이집|관리사무소|교회|공영주차장)|[a-z\d]+동)$/;
export function mentionsPlaceName(value:string,name:string){
 const needle=compact(name);
 return needle.length>=3&&!generic.test(needle)&&compact(value).includes(needle);
}
const core=(value:string)=>text(value).replace(/\([^()]*\)/g,' ').replace(/^\s*서울(?:특별시|시)?(?=\s)/,'').split(',')[0].trim().split(/\s+/).join(' ');
/** The one search result whose address is exactly what the person typed, if there is exactly one. */
export function exactAddressMatch<T extends {roadAddr:string;jibunAddr:string}>(query:string,candidates:T[],total:number):T|null{
 const wanted=core(query),number=/\d(?:-\d+)?$/.test(wanted);
 // Without 구 the same road address can exist elsewhere, so every result must be on this page.
 if(!number||(!/[가-힣]구\s/.test(wanted+' ')&&total>candidates.length))return null;
 const same=(address:string)=>{const value=core(address);return value===wanted||value.endsWith(' '+wanted);};
 const road=candidates.filter(candidate=>same(candidate.roadAddr));
 const found=road.length?road:candidates.filter(candidate=>same(candidate.jibunAddr));
 return found.length===1?found[0]:null;
}
