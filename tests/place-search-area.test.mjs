import test from 'node:test';
import assert from 'node:assert/strict';
import {dongSqlPattern,exactAddressMatch,mentionsDong,mentionsParcel,mentionsPlaceName,mentionsRoad,mentionsRoadNumber,namesOtherDistrict,roadParts} from '../lib/place-mentions.ts';
import {searchDistrictArchive} from '../lib/district-archive.ts';
import {searchResearchRecords} from '../lib/research-catalog.ts';
import {bigQueryAreaCandidates,bigQueryPlaceCandidates} from '../lib/bigquery-place.ts';

const cases=[
 ['도화동 옛 사진','화동',false],['종로구 화동 23','화동',true],['종로구화동 언덕','화동',true],['화동·정독도서관','화동',true],
 ['상계1동 주민센터','상계동',true],['상계6·7동 정비거리','상계동',true],['월계·상계동','월계동',true],['상계동에서','상계동',true],['중계동','상계동',false],
 ['방학동안 열린 행사','방학동',false],['방학동 은행나무','방학동',true],['정동진 해돋이','정동',false],['중구 정동 공사관','정동',true],
 ['육군과 해군 합동 훈련','합동',false],['서대문구 합동 시장','합동',true],['마장동시장','마장동',true],['종로1가 전차','종로1가',true],['종로12가','종로1가',false],
];
test('a dong name matches only as a whole place name',()=>{
 for(const [value,dong,expected] of cases)assert.equal(mentionsDong(value,dong),expected,`${value} / ${dong}`);
});
test('the BigQuery pattern agrees on names that contain another name',()=>{
 for(const [value,dong,expected] of cases){
  if(value==='월계·상계동')continue; // Only the archive search reads shared-suffix lists.
  assert.equal(new RegExp(dongSqlPattern(dong),'u').test(value),expected,`${value} / ${dong}`);
 }
});
test('road numbers, parcels and names do not match longer neighbours',()=>{
 const road=roadParts('서울특별시 서대문구 신촌로 83 (창천동)');assert.deepEqual(road,{road:'신촌로',number:'83'});
 assert.equal(mentionsRoadNumber('신촌로 83에서',road),true);assert.equal(mentionsRoadNumber('신촌로 830',road),false);assert.equal(mentionsRoadNumber('신촌로 83-1',road),false);
 assert.equal(mentionsRoadNumber('신촌로83길 5',road),false);assert.equal(mentionsRoad('신촌로 확장',road),true);assert.equal(mentionsRoad('신촌로7길',road),false);
 assert.deepEqual(roadParts('서울특별시 종로구 북촌로5길 48 (화동)'),{road:'북촌로5길',number:'48'});
 assert.equal(mentionsParcel('창천동 30-33','창천동','30-33'),true);assert.equal(mentionsParcel('창천동 30-331','창천동','30-33'),false);
 assert.equal(mentionsPlaceName('옛 근린생활시설','근린생활시설'),false);assert.equal(mentionsPlaceName('세운 상가 철거','세운상가'),true);
 assert.equal(namesOtherDistrict('은평구 신사동','강남구'),true);assert.equal(namesOtherDistrict('강남구 신사동','강남구'),false);
});
test('a typed address is taken without a choice only when exactly one result is that address',()=>{
 const candidates=['신촌로 83 (창천동)','신촌로 83-1 (창천동)'].map(value=>({roadAddr:'서울특별시 서대문구 '+value,jibunAddr:'서울특별시 서대문구 창천동 1'}));
 assert.equal(exactAddressMatch('신촌로 83',candidates,2),candidates[0]);
 assert.equal(exactAddressMatch('서울 서대문구 신촌로 83',candidates,50),candidates[0]);
 assert.equal(exactAddressMatch('신촌로 83',candidates,50),null);
 assert.equal(exactAddressMatch('신촌로',candidates,2),null);
 assert.equal(exactAddressMatch('신촌로 83',[candidates[0],{...candidates[0],roadAddr:'서울특별시 마포구 신촌로 83 (노고산동)'}],2),null);
});
test('the district archive answers by neighborhood and says so on every record',async()=>{
 const result=await searchDistrictArchive({district:'서대문구',dong:'창천동',roadAddr:'서울특별시 서대문구 신촌로 83 (창천동)',lnbrMnnm:'30',lnbrSlno:'33',mtYn:'0'});
 assert.equal(result.status,'ready');assert.ok(result.total>40);
 for(const list of [result.photos,result.articles]){
  assert.equal(list.length,5);assert.equal(new Set(list.map(r=>r.sourceUrl)).size,5);
  for(const record of list){assert.match(record.sourceUrl,/^https?:/);assert.equal(record.usableAsVerifiedEvidence,false);assert.match(record.scopeNote,/미확인|이 건물의 기록이 아님/);assert.equal('imageUrl' in record,false);}
 }
 assert.ok(new Set(result.articles.map(r=>r.date?.slice(0,3))).size>=3,'articles should span decades');
 const next=await searchDistrictArchive({district:'서대문구',dong:'창천동'},{offset:5});
 assert.ok(next.photos.length&&next.photos[0].sourceUrl!==result.photos[0].sourceUrl);
 assert.equal((await searchDistrictArchive({district:'수원시',dong:'화서동'})).status,'unsupported_district');
});
test('repository research no longer mixes 도화동 into 화동',()=>{
 const result=searchResearchRecords({district:'종로구',dong:'화동',limit:12});
 for(const record of result.records)for(const o of record.observations)assert.doesNotMatch(`${o.title} ${o.location}`,/도화동/);
});

const settings={VERCEL:'1',GCP_PROJECT_ID:'p',GCP_PROJECT_NUMBER:'1',GCP_WORKLOAD_IDENTITY_POOL_ID:'pool',GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID:'prov',GCP_SERVICE_ACCOUNT_EMAIL:'reader@example.test',BIGQUERY_LOCATION:'asia-northeast3'};
async function withBigQuery(answers,run,schema){
 const saved={...process.env},original=globalThis.fetch,calls=[];Object.assign(process.env,settings);
 globalThis.fetch=async(url,init={})=>{
  url=String(url);if(url.includes('sts.'))return Response.json({access_token:'a'});if(url.includes('iamcredentials')){calls.exchanges=(calls.exchanges||0)+1;return Response.json({accessToken:'b'});}
  if(url.includes('/tables/'))return schema?Response.json({schema:{fields:schema.map(name=>({name,type:'STRING'}))}}):new Response('',{status:403});
  calls.push({url,method:init.method||'GET',body:init.body?JSON.parse(init.body):null});const answer=answers[Math.min(calls.length,answers.length)-1];
  return answer instanceof Response?answer:Response.json(answer);
 };
 try{await run(new Request('https://example.test/mcp',{headers:{'x-vercel-oidc-token':'t'}}),calls);}
 finally{globalThis.fetch=original;for(const key of Object.keys(settings))if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key];}
}
const address={sggNm:'종로구',emdNm:'화동',bdNm:'정독도서관',roadAddr:'서울특별시 종로구 북촌로5길 48 (화동)',jibunAddr:'서울특별시 종로구 화동 2 정독도서관',bdMgtSn:'1',pnu:'1111014000100020000'};
const row=(title,scope,extra={})=>({f:['id',title,'photo','1970','기관','https://example.test/'+encodeURIComponent(title),null,null,null,null,extra.place??null,extra.district??'종로구',extra.dong??null,null,null,scope].map(v=>({v}))});
test('BigQuery area search labels scope, waits for a slow job once and keeps the exact lookup separate',async()=>{
 await withBigQuery([{jobComplete:false,jobReference:{jobId:'job_1',location:'asia-northeast3'}},{jobComplete:true,rows:[row('정독도서관','same_name'),row('화동 골목','neighborhood'),row('도화동 골목','neighborhood')]}],async(request,calls)=>{
  const result=await bigQueryAreaCandidates(request,address,{latitude:37.58,longitude:126.98});
  assert.equal(result.status,'ready');assert.deepEqual(result.records.map(r=>r.scope),['same_name','neighborhood']);
  assert.ok(result.records.every(r=>r.usableAsVerifiedEvidence===false&&r.scopeNote));
  assert.deepEqual(calls.map(c=>c.method),['POST','GET']);
  const params=Object.fromEntries(calls[0].body.queryParameters.map(p=>[p.name,p.parameterValue.value]));
  assert.equal(params.road,'종로구북촌로5길48');assert.equal(params.place,'정독도서관');assert.equal(params.has_point,'true');
  assert.equal(calls[0].body.maximumBytesBilled,'1000000000');assert.doesNotMatch(calls[0].body.query,/\b(INSERT|UPDATE|DELETE|CREATE|MERGE|DROP)\b/);
 });
 await withBigQuery([new Response('',{status:500})],async request=>{
  const result=await bigQueryAreaCandidates(request,address,null);assert.equal(result.status,'unavailable');assert.equal(result.reason,'query_failed');
 });
 await withBigQuery([{jobComplete:true,rows:[]}],async(request,calls)=>{
  assert.equal((await bigQueryPlaceCandidates(request,address)).status,'ready');assert.match(calls[0].body.query,/= @road/);
 });
});
test('a failed BigQuery area search returns a fixed reason and never the upstream message',async()=>{
 const failure=(status,reason)=>new Response(JSON.stringify({error:{message:'private detail',errors:[{reason}]}}),{status});
 for(const [answer,reason] of [[failure(400,'bytesBilledLimitExceeded'),'scan_limit_exceeded'],[failure(400,'invalidQuery'),'query_rejected'],[failure(403,'accessDenied'),'access_denied'],[{jobComplete:false,jobReference:{jobId:'slow'}},'query_incomplete']]){
  const log=console.error;console.error=()=>{};
  try{await withBigQuery([answer],async(request,calls)=>{
   const result=await bigQueryAreaCandidates(request,address,null);assert.equal(result.reason,reason);assert.doesNotMatch(JSON.stringify(result),/private detail/);
   assert.equal(calls.filter(c=>c.method==='POST').length,1);
  });}finally{console.error=log;}
 }
});
test('the area search scans only columns the view has, and lookups of one request share one token exchange',async()=>{
 const columns=['record_id','record_title','source_url','road_address','district'];
 await withBigQuery([{jobComplete:true,rows:[]}],async(request,calls)=>{
  await Promise.all([bigQueryAreaCandidates(request,address,null),bigQueryPlaceCandidates(request,address)]);
  assert.equal(calls.exchanges,1);
  const sql=calls.map(c=>c.body.query).find(q=>q.includes('same_parcel'));
  assert.match(sql,/CAST\(r\.district AS STRING\) AS district/);assert.match(sql,/CAST\(NULL AS STRING\) AS pnu/);assert.doesNotMatch(sql,/TO_JSON_STRING/);
 },columns);
});
