import {mentionsDong} from './place-mentions';
/**
 * Where was this archive photo taken, as far as its own title and description say?
 * The collected photo indexes attach a photo to every 법정동 its description mentions, so a photo of
 * 마포 공덕시장 landed in 독산동 because the caption says the meat comes from 독산동. The title is the
 * archive's own name for the subject, so it decides; the description only helps when the title names no place.
 */
export type PhotoPlacement='here'|'nearby'|'mentioned'|'elsewhere';
export type DongRef={district:string;dong:string};
type Item={district:string;dong:string;values:Record<string,string>;reviewStatus?:string};
const escape=(value:string)=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
/** The 구 each 구 was split from. A 1964 title may call 상계동 part of 성북구. */
const parentDistrict:Record<string,string[]>={마포구:['서대문구','용산구'],성북구:['동대문구'],도봉구:['성북구'],관악구:['영등포구'],강남구:['성동구'],강서구:['영등포구'],은평구:['서대문구'],강동구:['강남구'],동작구:['관악구'],구로구:['영등포구'],중랑구:['동대문구'],노원구:['도봉구'],서초구:['강남구'],송파구:['강동구'],양천구:['강서구'],광진구:['성동구'],강북구:['도봉구'],금천구:['구로구']};
export function formerDistricts(district:string){
 const found=new Set<string>(),queue=[district];
 for(let name=queue.pop();name;name=queue.pop())for(const parent of parentDistrict[name]||[])if(!found.has(parent)){found.add(parent);queue.push(parent);}
 return found;
}
type Rule=DongRef&{shared:boolean;own:RegExp|null;bare:RegExp|null;weak:RegExp|null;prefixed:RegExp|null};
// 본동 is also the word for a main building, so like a shared name it needs its 구 beside it.
const everydayNames=new Set(['본동']);
export function createPhotoPlacement(dongs:readonly DongRef[]){
 const count=new Map<string,number>();for(const {dong} of dongs)count.set(dong,(count.get(dong)||0)+1);
 const districts=[...new Set(dongs.map(item=>item.district))];
 const short=districts.map(name=>name.slice(0,-1)).filter(name=>name.length>1);
 const rules:Rule[]=dongs.map(({district,dong})=>{
  const base=dong.replace(/\d+가$/,'').replace(/동$/,'');
  // 청량리, 하왕십리, 여의도 stand alone. A two-syllable name needs a place word behind it (공덕시장) and the caption's agreement.
  const own=base.length>=2?new RegExp(`(?<![가-힣])${escape(base)}(?!\\d|대?로|길)`,'u'):null;
  const weak=base.length===2?new RegExp(`(?<![가-힣])(?:${short.join('|')})?${escape(base)}(?:시장|역(?!사)|고개|나루|유수지|근린공원|지구)`,'u'):null;
  // 마포공덕시장 carries its own 구, so the title alone is enough.
  const prefixed=base.length===2&&district.length>2?new RegExp(`(?<![가-힣])${escape(district.slice(0,-1))}\\s?${escape(base)}(?:시장|역(?!사)|고개|나루|유수지|근린공원|지구)`,'u'):null;
  return {district,dong,shared:(count.get(dong)||0)>1||everydayNames.has(dong),own,bare:base.length>=3?own:null,weak,prefixed};
 });
 const districtPattern=new Map(districts.map(name=>[name,new RegExp(`(?<![가-힣])${escape(name)}(?![가-힣]{2,}동)`,'u')]));
 const namesDong=(text:string,rule:Rule)=>(mentionsDong(text,rule.dong)&&(!rule.shared||text.includes(rule.district)))||(!!rule.bare&&rule.bare.test(text));
 const cache=new Map<string,{dongs:DongRef[];districts:string[]}>();
 function places(text:string){
  const known=cache.get(text);if(known)return known;
  const value={dongs:rules.filter(rule=>namesDong(text,rule)).map(({district,dong})=>({district,dong})),districts:districts.filter(name=>districtPattern.get(name)!.test(text))};
  if(cache.size>20000)cache.clear();
  cache.set(text,value);return value;
 }
 const sameDong=(name:string,dong:string)=>name===dong||name.replace(/\d+가?동?$/,'').replace(/동$/,'')===dong.replace(/\d+가?동?$/,'').replace(/동$/,'');
 return function placement(item:Item,district:string,dong:string):PhotoPlacement{
  const title=item.values['자료명']||'',description=item.values['내용설명']||'';
  const named=places(title),mine=rules.find(rule=>rule.district===district&&rule.dong===dong);
  if(named.dongs.some(place=>place.district===district&&sameDong(place.dong,dong))||mentionsDong(title,dong)||(!!mine?.own&&mine.own.test(title)))
   return mine?.shared&&named.districts.length&&!named.districts.includes(district)?'elsewhere':'here';
  // A weak title match (공덕시장) counts only when the caption also names that 동 or the title names its 구.
  const weak=rules.filter(rule=>(rule.prefixed?.test(title)||rule.weak?.test(title)&&mentionsDong(description,rule.dong))&&!(rule.district===district&&sameDong(rule.dong,dong)));
  // 영등포 in a 1972 title about 공항동 is the 구 that covered it then, not today's 영등포동.
  const former=formerDistricts(district);
  const subjects=[...named.dongs,...weak].filter(place=>!(former.has(place.dong.replace(/동.*$/,'구'))&&!mentionsDong(title,place.dong)));
  if(subjects.length)return subjects.some(place=>place.district===district)?'nearby':'elsewhere';
  const otherDistrict=named.districts.some(name=>name!==district&&!former.has(name))&&!named.districts.includes(district);
  if(otherDistrict)return 'elsewhere';
  // A person assigned these records to the 동; only the automatic indexes need the caption checked.
  if(item.reviewStatus!=='자동 수집')return 'here';
  const told=places(description);
  const others=told.dongs.filter(place=>!(place.district===district&&sameDong(place.dong,dong)));
  // "화곡동 등 8개 지역에 공급" lists the 동 as one example, and a visit to 서울시청 was photographed at 서울시청.
  const oneOfMany=new RegExp(`${escape(dong)}\\s*등(?=\\s*(?:\\d|여러|서울|각|지역|[가-힣]*\\s*지역))`,'u').test(normalize(description));
  const wholeCityMap=/(?:서울|경성)[가-힣]*\s*(?:전도|지도)(?![가-힣])/.test(title);
  if(others.length||oneOfMany||wholeCityMap||/서울\s*(?:시청|시장실)/.test(title)&&!/^(?:태평로|정동|무교동|서소문)/.test(dong))return 'mentioned';
  return 'here';
 };
}

/** What the visitor is told about where a photo was taken. Never claims more than the archive's own words. */
export function placementNote(placement:PhotoPlacement|undefined,district:string,dong:string){
 if(placement==='nearby')return `${district} 안의 다른 동네를 찍은 자료 사진입니다. ${dong} 사진이 아닙니다.`;
 if(placement==='mentioned')return `설명에 ${dong}이 함께 언급된 자료 사진입니다. 촬영 장소가 ${dong}인지는 확인되지 않았습니다.`;
 return '';
}
const normalize=(value:string)=>value.normalize('NFKC');
const wide=/(?:대교|교|고가도로|고가차도|천|강|터널|지하차도)$/;
const genericName=/^(?:제?\d*(?:근린생활시설|오피스텔|다세대주택|다가구주택|주택|아파트|상가|빌딩|빌라|건물|주민센터|경로당|어린이집|관리사무소|교회|공영주차장|중앙시장|제일시장|종합시장)|[a-z\d]+동)$/i;
/**
 * Does the title name this very place? 'around' = its surroundings (세운상가 주변지역), so not a photo of the place.
 * 서울역사박물관 is not 서울역, 신성수대교 is not 성수대교, and 남산 국회의사당 is not the 국회의사당 in 여의도.
 */
export function titleNamesPlace(title:string,name:string,district=''):'place'|'around'|null{
 const plain=normalize(name).replace(/\s+/g,'');
 if(plain.replace(/[^가-힣a-zA-Z0-9]/g,'').length<3||genericName.test(plain))return null;
 const source=[...plain].map(escape).join('\\s*');
 const match=new RegExp(`(?<![가-힣a-zA-Z0-9]|(?<![가-힣])[신제]\\s?)(?:서울|옛|구)?${source}(?=$|[^가-힣a-zA-Z0-9]|(?:의|은|는|이|가|을|를|와|과|에서|에|준공|개통|개관|기공|건설|공사|전경|화재|붕괴|복구)(?![가-힣]{3}))(.{0,14})`,'u').exec(normalize(title));
 if(!match)return null;
 // A different place name right in front means a namesake: 남산 국회의사당, 정동 세종대왕기념관.
 const before=district&&!wide.test(plain)?/([가-힣]+(?:산|동|로|가|구))\s+$/u.exec(normalize(title).slice(0,match.index))?.[1]:undefined;
 if(before&&!before.includes(district.replace(/구$/,''))&&!plain.includes(before.replace(/(?:동|로|가|구)$/,'')))return 'around';
 return /^\s*(?:의\s*)?(?:(?:정문|후문)\s*앞|주변|인근|일대|부근|근처|옆|맞은편|앞|뒤|입구|쪽|방면|방향|에서\s*(?:바라|본|보이|내려다))/.test(match[1])?'around':'place';
}
/** Bridges, rivers and tunnels span several 동, so their photos may be filed under any of them. */
export const spansDistricts=(name:string)=>wide.test(normalize(name).replace(/\s+/g,''));

/** 한강 bridges with the names they have carried, so 서울대교 (1970~84) and 마포대교 count as one bridge. */
const bridges=[['행주대교','신행주대교'],['방화대교'],['가양대교'],['월드컵대교'],['성산대교'],['양화대교','제2한강교'],['서강대교'],['마포대교','서울대교'],['원효대교'],['한강대교','제1한강교'],['동작대교'],['반포대교'],['한남대교','제3한강교'],['동호대교'],['성수대교'],['영동대교'],['청담대교'],['잠실대교'],['올림픽대교'],['천호대교'],['강동대교'],['광진교']];
const bridgePattern=(names:string[])=>names.map(name=>[...name].join('\\s*')).join('|');
// Only "성산대교 공사현장 모습" says what the photo shows. 영동대교 남단에서 바라본, 광진교가 노후하여 are background.
const bridgeRules=bridges.map(names=>({named:new RegExp(bridgePattern(names),'u'),shown:new RegExp(`(?:${bridgePattern(names)})\\s*(?:의\\s*)?(?:공사|건설|가설|기공|착공|준공|개통|전경|야경|모습|현장|상판|붕괴|복구)`,'u')}));
/**
 * The title says 성수대교 but the caption describes building 성산대교. One of the two is wrong and we cannot tell
 * which bridge is in the picture, so such a photo is left out. Only the caption's first sentence counts: later ones give background.
 */
export function titleContradictsCaption(title:string,description:string){
 const heading=normalize(title),caption=normalize(description);
 const titled=bridgeRules.filter(rule=>rule.named.test(heading));
 if(!titled.length||titled.some(rule=>rule.named.test(caption)))return false;
 const first=caption.split(/(?<=[.!?。])\s+/)[0]||'';
 return bridgeRules.some(rule=>rule.shown.test(first));
}
