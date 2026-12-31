import test from 'node:test';
import assert from 'node:assert/strict';
import {DOCENT_RULES, generatePlaceAnswer} from '../lib/place-answer.ts';
import {landmarkStory} from '../lib/landmark-docent.ts';
import {buildPlaceDocentTourV2} from '../lib/docent-tour-integration.ts';
import {docentTourInstructions} from '../lib/docent-tour-builder.ts';
import {validateDocentTourV2} from '../lib/docent-tour-schema.ts';
import {languageInstructions} from '../lib/answer-language.ts';

async function landmarkPlan(question, links = true) {
  const {story, address, landmarkSceneIds} = landmarkStory('성수대교');
  const packet = await generatePlaceAnswer({address, story, question});
  return {landmarkSceneIds, plan: buildPlaceDocentTourV2({
    packet: {...packet, place: {name: '성수대교', records: []}, ...(links ? {landmarkEvidenceIds: landmarkSceneIds} : {})},
    placeRecords: [], photos: [], videos: {records: []}, placeEvidenceLinks: {items: []}, regionalHistoryFacts: {records: []},
  })};
}

test('the guidance opens with how a docent speaks, before evidence and photo rules', () => {
  const at = heading => DOCENT_RULES.indexOf(heading);
  assert.ok(at('[도슨트의 말하기]') > 0);
  assert.ok(at('[도슨트의 말하기]') < at('[사진·해설 구성 우선순위'));
  assert.ok(at('[사진·해설 구성 우선순위') < at('[이야기 짜기]'));
  for (const phrase of ['정거장 하나에 장면 하나', '보기 → 그때 이야기 → 그 뜻', '중심 질문 하나를 꺼내세요', '처음 가리킨 것으로 돌아가', '담담하고 정중하게']) assert.ok(DOCENT_RULES.includes(phrase), phrase);
});

test('the style example carries no real year or name that could be copied as fact', () => {
  const example = DOCENT_RULES.slice(DOCENT_RULES.indexOf('[도슨트의 말하기]'), DOCENT_RULES.indexOf('[사진·해설 구성 우선순위'));
  assert.doesNotMatch(example, /(?:18|19|20)\d{2}/);
});

test('part names stay a research index and are not offered as numbered stops', async () => {
  const {plan} = await landmarkPlan('성수대교의 역사를 도슨트로 안내해 주세요.');
  assert.ok(plan.sections.every(section => !/정거장/.test(section.subtitle)));
  const text = docentTourInstructions(plan);
  assert.match(text, /해설의 목차가 아닙니다/);
  for (const section of plan.sections.slice(0, 6)) assert.equal(text.includes(`${section.order}부(${section.subtitle}) 자료`), section.evidenceIds.length > 0);
});

test('a landmark own records fill the fourth part without becoming verified claims', async () => {
  const {plan, landmarkSceneIds} = await landmarkPlan('성수대교의 역사를 도슨트로 안내해 주세요.');
  const own = plan.sections[3];
  assert.ok(own.evidenceIds.length > 0);
  assert.ok(own.evidenceIds.every(id => landmarkSceneIds.includes(id)));
  assert.deepEqual(own.claimIds, []);
  assert.equal(own.verificationStatus, 'partial');
  assert.match(own.missingEvidenceReason, /검토 전/);
  assert.equal(validateDocentTourV2(plan).valid, true);
  assert.deepEqual((await landmarkPlan('성수대교 역사', false)).plan.sections[3].evidenceIds, []);
});

test('each empty part explains its own gap', async () => {
  const {plan} = await landmarkPlan('성수대교의 역사를 도슨트로 안내해 주세요.');
  const reason = id => plan.sections.find(section => section.id === id);
  const expected = {part_1_place: /현재 정보/, part_2_name: /지명 유래/, part_3_change: /사건·산업/, part_5_urban_space: /공간 변화/, part_6_present_change: /공식 사업/};
  for (const [id, pattern] of Object.entries(expected)) if (!reason(id).evidenceIds.length) assert.match(reason(id).missingEvidenceReason, pattern, id);
});

test('a narrow question is answered first, in one scene', async () => {
  const {plan} = await landmarkPlan('성수대교는 언제 개통했어?');
  assert.equal(plan.responseScope, 'focused_question');
  assert.match(docentTourInstructions(plan), /첫 문장에서 바로 답하고/);
});

test('other languages keep the spoken docent voice', () => {
  assert.match(languageInstructions({code: 'en', name: 'English', source: 'requested'}), /관람객에게 말하는 자연스러운 구어/);
});
