import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {collectDocentPhotoReferences,PHOTO_REFERENCE_INSTRUCTIONS} from '../lib/docent-photo-references.ts';

const url='https://data.si.re.kr/photo/01V00112Db2000';
const districtPhoto={id:'DISTRICT-PHOTO-은평구-epg-p07-0016',title:'1995년 연신내역 사거리 (연서시장) [01V00112Db2000]',date:'1995년 (월/일 미확인)',publisher:'서울연구데이터서비스',place:'연서시장·연신내역',sourceUrl:url,scope:'same_name',scopeNote:'같은 장소 이름이 적힌 자료(동일 장소인지는 미확인)',rights:'공식 다운로드·웹 서비스 재게시 허가 개별 확인 필요',reviewStatus:'첨부자료 표기 · 원문 독립 검증 안 됨'};
const areaPhoto={record_id:'PHOTO-6b43402bb73fca5b49a6',record_title:districtPhoto.title,media_type:'photo',historical_period_raw:'1995',source_institution:'서울시 사진기록화사업',source_url:url,scope:'same_name',scopeNote:districtPhoto.scopeNote,rights_status:districtPhoto.rights,review_status:'개별 상세페이지 서지 확인'};

test('Yeonseo 1995 source page survives outside image previews, without promoting rights or identity',()=>{
 const references=collectDocentPhotoReferences({placeName:'연서시장',districtArchive:{photos:[districtPhoto]},bigQueryAreaResearch:{records:[areaPhoto]}});
 assert.equal(references.length,1);
 const reference=references[0];
 assert.equal(reference.sourceUrl,url);
 assert.equal(reference.date,districtPhoto.date);
 assert.equal(reference.scope,'same_name');
 assert.equal(reference.scopeNote,districtPhoto.scopeNote);
 assert.equal(reference.rights,districtPhoto.rights);
 assert.equal(reference.usableAsVerifiedEvidence,false);
 assert.equal(reference.displayMode,'source_link_only');
 assert.ok(!('imageUrl' in reference));
});

test('BigQuery-only photo pages also surface while unrelated district photos and articles do not',()=>{
 const references=collectDocentPhotoReferences({placeName:'연서시장',districtArchive:{photos:[{...districtPhoto,title:'서부간선도로',place:'영등포구'}]},bigQueryAreaResearch:{records:[areaPhoto,{...areaPhoto,media_type:'article',source_url:'https://example.org/article'}]}});
 assert.equal(references.length,1);
 assert.equal(references[0].id,areaPhoto.record_id);
 assert.equal(references[0].date,'1995');
});

test('missing fields, unsafe URLs, generic names and absent data do not fabricate references',()=>{
 for(const input of [
  {placeName:'연서시장'},
  {placeName:'',districtArchive:{photos:[districtPhoto]}},
  {placeName:'상가',districtArchive:{photos:[{...districtPhoto,title:'상가',place:'상가'}]}},
  {placeName:'연서시장',districtArchive:{photos:[{...districtPhoto,sourceUrl:'javascript:alert(1)'},{...districtPhoto,sourceUrl:'https://user:password@example.org/photo'},{...districtPhoto,id:''}]}},
 ]) assert.deepEqual(collectDocentPhotoReferences(input),[]);
});

test('references are bounded, deduplicated and retain their own sources',()=>{
 const photos=Array.from({length:10},(_,i)=>({...districtPhoto,id:String(i),sourceUrl:url+'?id='+i}));
 assert.equal(collectDocentPhotoReferences({placeName:'연서시장',districtArchive:{photos}}).length,6);
 const references=collectDocentPhotoReferences({placeName:'연서시장',districtArchive:{photos:[districtPhoto,{...districtPhoto,id:'duplicate',sourceUrl:url+'#photo'}]}});
 assert.equal(references.length,1);
});

test('both address and landmark MCP paths expose references and tell clients how to handle them',()=>{
 const route=readFileSync(new URL('../app/mcp/route.ts',import.meta.url),'utf8');
 assert.equal((route.match(/collectDocentPhotoReferences\(\{/g)||[]).length,2);
 assert.equal((route.match(/visuals:\{photos,photoReferences/g)||[]).length,2);
 assert.equal((route.match(/structuredContent:\{photos,photoReferences/g)||[]).length,2);
 assert.match(PHOTO_REFERENCE_INSTRUCTIONS,/source_link_only/);
 assert.match(PHOTO_REFERENCE_INSTRUCTIONS,/show_place_photos에 넘기지/);
});
