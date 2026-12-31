import {readFileSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {gunzipSync,gzipSync} from 'node:zlib';
// Splits the photo and newspaper indexes that only the web archive read into one
// small file per 자치구, so a place answer can search its own district.
const root=new URL('../',import.meta.url);
const codes=JSON.parse(readFileSync(new URL('data/seoul-district-codes.json',root),'utf8'));
const read=name=>JSON.parse(gunzipSync(readFileSync(new URL('public/research/seoul-district-collection/'+name,root))));
const output=new URL('public/research/district-archive/',root);
const clean=value=>String(value??'').normalize('NFKC').replace(/\s+/g,' ').trim();
const placeKeys=new Set(['related_location','관련장소','장소명','현재주소','원문촬영장소','원문장소표기','현재지명','역사적지명','location_name','확인된_장소']);
/** Only the fields that name a place; the rest of this column is collection bookkeeping. */
const extraPlaces=value=>String(value??'').normalize('NFKC').split(' · ').flatMap(part=>{
 const at=part.indexOf(':');return at>0&&placeKeys.has(part.slice(0,at).trim())?[clean(part.slice(at+1))]:[];
});
const usableDate=value=>/^(미확인|촬영시기 미확인|개별 상세)/.test(clean(value))?'':clean(value).replace(/^원문 표시:\s*/,'').slice(0,60);
const safeUrl=value=>{try{const url=new URL(value);return url.protocol==='https:'||url.protocol==='http:'?url.href:'';}catch{return '';}};
const shards=Object.fromEntries(Object.keys(codes).map(district=>[district,new Map()]));
const counts={inputRows:0,withoutLink:0,otherDistrict:0,duplicates:0,records:0};
function add(kind,row,values,text){
 counts.inputRows++;
 const shard=shards[row.district],url=safeUrl(row.sourceUrl||values['원문URL']);
 if(!shard){counts.otherDistrict++;return;}
 if(!url){counts.withoutLink++;return;}
 const places=[...new Set([clean(values['원문 장소 표기']),...extraPlaces(values['추가 검색어'])].filter(value=>value&&!/^(미확인|미검증)$/.test(value)))].join(' | ').slice(0,400);
 // One album page can hold pictures of different places, so places are never merged across titles.
 const key=[kind,url,clean(values['자료명']),places].join('\n');
 if(shard.has(key)){counts.duplicates++;return;}
 shard.set(key,{id:row.id,kind,title:clean(values['자료명']).slice(0,200),url,places,text:clean(text).slice(0,400),
  date:usableDate(values[kind==='photo'?'촬영시기':'신문 발행일']),publisher:clean(values[kind==='photo'?'제공기관·채널':'신문사']).slice(0,80),
  rights:kind==='photo'?clean(values['이용조건']).slice(0,120):'',review:clean(values['검토상태']).slice(0,80)});
}
for(const row of read('photos-index.json.gz').items)add('photo',row,row.values,row.values['원문 설명']);
for(const row of read('articles-index.json.gz').rows)add('article',row,row.values,row.values['기사요약']);
rmSync(output,{recursive:true,force:true});mkdirSync(output,{recursive:true});
for(const [district,shard] of Object.entries(shards)){
 const records=[...shard.values()];counts.records+=records.length;
 writeFileSync(new URL(codes[district]+'.json.gz',output),gzipSync(JSON.stringify({district,records})));
}
console.log('District archive: '+JSON.stringify(counts));
