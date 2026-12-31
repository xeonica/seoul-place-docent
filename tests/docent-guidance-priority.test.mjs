import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../lib/place-answer.ts',import.meta.url),'utf8');
const builder=readFileSync(new URL('../lib/docent-tour-builder.ts',import.meta.url),'utf8');
const code=stripTypeScriptTypes(builder.slice(builder.indexOf('export function docentTourInstructions')).replaceAll('export function','function'),{mode:'transform'});
const instructions=runInNewContext(code+';docentTourInstructions');

test('all supported languages retain contextual photos and localized captions',()=>{
 for(const phrase of ['한국어·중국어·일본어·베트남어 공통','주변 기록사진을 포함','요청 언어로 시기','중국어는 별도 요청이 없으면 간체자','필요한 중복을 허용']) assert.ok(source.includes(phrase),phrase);
 assert.ok(!source.includes('짧은 한글 캡션'));
 assert.ok(!source.includes('같은 URL은 한 번만'));
});

test('assembled tour guidance makes placement optional and preserves rendering fallback at every detail level',()=>{
 for(const detailLevel of ['brief','standard','full']){
  const plan={responseScope:'comprehensive_tour',detailLevel,photoAssets:[{id:'nearby-1',title:'주변 동네'}],opening:{placeImageIds:[]},sections:[{order:5,photoIds:['nearby-1']}]};
  const text=instructions(plan);
  assert.match(text,/자료 없는 부는 생략/);
  assert.match(text,/부 번호보다 해설과의 관련성을 우선/);
  assert.match(text,/Markdown 이미지/);
  assert.match(text,/nearby-1/);
  assert.doesNotMatch(text,/이 목록에 없는 부에는 사진을 넣지|자료가 없는 부도 생략하지|순으로 모두 유지/);
 }
});

test('focused answers remain focused without mandatory seven-part output',()=>{
 assert.match(instructions({responseScope:'focused_question'}),/7부 전체를 강제하지/);
});

test('place focus survives an outline containing many neighborhood photos and no own history',()=>{
 const plan={responseScope:'comprehensive_tour',detailLevel:'standard',photoAssets:[{id:'traffic',title:'불광동 교통난'}],opening:{placeImageIds:[]},sections:[{order:5,subtitle:'도시공간',evidenceIds:['traffic','reservoir'],photoIds:['traffic']}]};
 const text=instructions(plan);
 assert.match(text,/장소 자체의 역사를 먼저/);
 assert.match(text,/자료·사진 개수는 관련성 점수나 필수 분량이 아닙니다/);
 assert.match(text,/사진을 넣기 위해 배경 문단을 만들지/);
 assert.match(text,/0장도 허용/);
 assert.match(text,/source_link_only인 직접 관련 사진은 원문 링크로 우선/);
});

test('narrow and comprehensive guidance share the same place and language safeguards',()=>{
 for(const responseScope of ['focused_question','comprehensive_tour']){
  const text=instructions({responseScope,detailLevel:'brief',photoAssets:[],opening:{placeImageIds:[]},sections:[]});
  assert.match(text,/같은 동네라는 이유만으로 주변 배경을 넣지/);
  assert.match(text,/모든 답변 언어에 동일하게/);
 }
 assert.match(source,/place.records가 비어 있어도 건축물대장 연결 상태/);
 assert.match(source,/운영기관·지자체·기록원 원문을 보완/);
 assert.match(source,/개설·허가·등록 연도가 다르면/);
});

