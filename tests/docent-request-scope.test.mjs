import test from 'node:test';
import assert from 'node:assert/strict';
import {buildDocentTourV2, docentTourInstructions} from '../lib/docent-tour-builder.ts';

const tourFor = (question, questionType = null) => buildDocentTourV2({question, classification: {questionType}});
const scope = (question, questionType) => tourFor(question, questionType).responseScope;

test('asking for the story of a place gets the full visit, in every language visitors use', () => {
  for (const question of [
    '성수대교 이야기를 들려주세요', '여기 소개해 주세요', '이 건물에 얽힌 사연이 궁금해요', '여기는 어떤 곳이에요?',
    '이 주소에 대해 알려 주세요', '옛 사진과 함께 이 동네 이야기를 들려주세요', '성수대교 얘기 좀 해줘', '압구정동의 시간을 안내해 주세요.',
    'Tell me the story of this bridge', 'Tell me about this place', 'Tell me about the people who lived here',
    'Tell me the story of this market with old photos', 'Can you introduce this building?',
    'この橋の物語を聞かせてください', 'この場所について教えてください', 'ここはどんな場所ですか',
    '请讲讲这座桥的故事', '请介绍一下这个地方', '請介紹這個地方',
    'Hãy kể câu chuyện về cây cầu này', 'Giới thiệu về nơi này',
  ]) assert.equal(scope(question), 'comprehensive_tour', question);
  const instructions = docentTourInstructions(tourFor('성수대교 이야기를 들려주세요'));
  assert.match(instructions, /종합 도슨트 요청입니다/);
  assert.doesNotMatch(instructions, /좁은 질문입니다/);
});

test('a question about one detail still gets a short answer', () => {
  for (const question of [
    '이 건물은 언제 지어졌나요?', '성수대교는 왜 무너졌는지 이야기해 주세요', '이 동네 이름에 얽힌 이야기가 궁금해요', '지명 유래를 소개해 주세요',
    '옛 사진 보여 주세요', '옛 사진을 소개해 주세요', '이 건물은 몇 층이에요?', '누가 지었는지 알려 주세요',
    'When was this bridge built?', 'Why did the bridge collapse? Tell me the story', 'How many stories does this building have?',
    'Show me old photos of this market', 'この橋はいつできましたか', '这座桥是什么时候建的？', '讲讲这里的地名由来', 'Cầu này được xây khi nào?',
  ]) assert.equal(scope(question), 'focused_question', question);
});

test('a question type sent by the calling AI still decides', () => {
  assert.equal(scope('이 사진 이야기를 들려주세요', '사진 찾기'), 'focused_question');
  assert.equal(scope('마장동 이야기를 들려주세요', '지명 유래'), 'focused_question');
  assert.equal(scope('이 동네는 어땠나요?', '동네 역사'), 'comprehensive_tour');
});

test('a bare place name or address asks for the whole visit', () => {
  const named = (question, questionType = null) => buildDocentTourV2({question, address: '서울특별시 서대문구 신촌로 83', place: {name: '성수대교'}, classification: {questionType}}).responseScope;
  assert.equal(named('성수대교'), 'comprehensive_tour');
  assert.equal(named('서울특별시 서대문구 신촌로 83'), 'comprehensive_tour');
  assert.equal(named('성수대교', '사진 찾기'), 'focused_question');
  assert.equal(named('한남대교는 몇 년에 놓였나요?'), 'focused_question');
});
