import test from 'node:test';
import assert from 'node:assert/strict';
import app from '../deploy/public-mcp/entry.ts';
import {answerLanguage, detectLanguage, koreanSearchQuestion, languageInstructions, localizePhotoNotes} from '../lib/answer-language.ts';
import {pickScenes, validateAnswer} from '../lib/place-answer.ts';
import {getFullDocentStory} from '../lib/docent-data.ts';
import {buildDocentTourV2} from '../lib/docent-tour-builder.ts';

const call = async (name, args) => {
  const response = await app.fetch(new Request('https://public.test/mcp', {method: 'POST', headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}})}));
  return (await response.json()).result;
};
const packetOf = result => JSON.parse(result.content[0].text);
/** Outside services are unreachable in tests; the archive bundled with the server is what is checked. */
const offline = async run => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError('offline'); };
  try { return await run(); } finally { globalThis.fetch = original; }
};

test('the question decides the language, and a Korean place name inside it does not', () => {
  for (const [question, code] of [
    ['이 동네는 1960년대에 어땠나요?', 'ko'], ['세운상가', 'ko'], ['Tell me about 광장시장', 'en'], ['What was here in the 1960s?', 'en'],
    ['この場所の歴史を教えてください', 'ja'], ['这个市场是什么时候建的？', 'zh-Hans'], ['這個市場的歷史是什麼？', 'zh-Hant'],
    ['Lịch sử của khu chợ này như thế nào?', 'vi'], ["Quelle est l'histoire de ce quartier ?", 'fr'], ['¿Cuál es la historia de este lugar?', 'es'],
    ['Какая история у этого места?', 'ru'], ['เล่าประวัติของที่นี่', 'th'],
  ]) assert.equal(detectLanguage(question), code, question);
  assert.deepEqual(answerLanguage('zh-TW', 'What is this?'), {code: 'zh-Hant', name: '繁體中文', source: 'requested'});
  assert.equal(answerLanguage('English', undefined).code, 'en');
  assert.equal(answerLanguage('???', 'この場所の歴史は？').code, 'ja');
  assert.deepEqual(answerLanguage(undefined, undefined), {code: 'ko', name: '한국어', source: 'default'});
});

test('a question in another language finds the same records as the Korean one', () => {
  const korean = '1960년대 시장';
  assert.equal(koreanSearchQuestion(korean), korean);
  const story = getFullDocentStory('성동구', '마장동');
  const expected = pickScenes(story, korean, 8).map(scene => scene.id);
  for (const question of ['Markets in the 1960s?', '1960年代の市場について', 'Khu chợ thập niên 1960 thế nào?']) {
    const got = pickScenes(story, question, 8).map(scene => scene.id);
    assert.ok(got.filter(id => expected.includes(id)).length >= 6, `${question}: ${got.length}`);
  }
  const plan = question => buildDocentTourV2({question, district: '성동구', dong: '마장동', place: {name: '', records: []}, neighborhood: {records: []}, visuals: {photos: []}, videos: {records: []}}).responseScope;
  assert.equal(plan('Tell me the history of this place'), 'comprehensive_tour');
  assert.equal(plan('When was this market built?'), 'focused_question');
});

test('photo scope notes are localized without claiming more than the Korean note', () => {
  const photos = ['place', 'dong', 'nearby', 'district', 'building'].map(scope => ({scope, relationNote: '원문', title: '제목'}));
  assert.equal(localizePhotoNotes(photos, answerLanguage('ko', ''), '성동구', '마장동'), photos);
  for (const code of ['en', 'ja', 'zh-Hans', 'zh-Hant', 'vi', 'fr']) {
    const done = localizePhotoNotes(photos, answerLanguage(code, ''), '성동구', '마장동');
    assert.ok(done.slice(0, 4).every(photo => photo.relationNote !== '원문' && photo.title === '제목'), code);
    assert.equal(done[4].relationNote, '원문');
    assert.match(languageInstructions(answerLanguage(code, '')), new RegExp(`\\(${code}\\)`));
  }
  assert.match(localizePhotoNotes(photos, answerLanguage('en', ''), '성동구', '마장동')[1].relationNote, /not confirmed/);
});

test('Japanese and Chinese sentences count towards the same three-sentence limit', () => {
  const scene = {id: 'a', date: '1962', title: '시장', text: '1962', scope: 'dong'};
  const paragraph = text => validateAnswer({question_type: '기타', paragraphs: [{heading: '市場', text, evidence_ids: ['a']}], held: []}, [scene]);
  assert.equal(paragraph('1962年の市場です。人が集まりました。').omitted, 0);
  assert.equal(paragraph('一。二。三。四。').omitted, 1);
});

test('prepare_place_answer answers in the language asked for', async () => offline(async () => {
  const result = packetOf(await call('prepare_place_answer', {place: '성수대교', question: 'What is the history of this bridge?'}));
  assert.equal(result.language.code, 'en');
  assert.match(result.instructions, /\[답변 언어\] English\(en\)/);
  assert.ok(result.visuals.photos.length > 0);
  assert.ok(result.visuals.photos.every(photo => !/[가-힣]{5}/.test(photo.relationNote)), result.visuals.photos[0].relationNote);
  const korean = packetOf(await call('prepare_place_answer', {place: '성수대교', question: '이 다리의 역사를 알려 주세요'}));
  assert.equal(korean.language.code, 'ko');
  assert.doesNotMatch(korean.instructions, /\[답변 언어\]\s*한국어/);
  assert.match(korean.visuals.photos[0].relationNote, /성수대교/);
}));

test('a foreign place name asks the calling AI for the Korean one instead of guessing', async () => offline(async () => {
  for (const args of [{address: '16 Majang-ro 42-gil', language: 'en'}, {place: 'Gwangjang Market', question: 'Tell me about this market'}]) {
    const result = packetOf(await call('prepare_place_answer', args));
    assert.equal(result.needsChoice, true);
    assert.equal(result.needsKoreanName, true);
    assert.match(result.note, /No matching place/);
    assert.match(result.nextAction, /한국어 이름/);
  }
}));

test('the photo card carries translated labels and keeps the original title', async () => {
  const photo = {imageUrl: 'https://museum.seoul.go.kr/a.jpg', title: '성수대교 개통식', translatedTitle: 'Opening of Seongsu Bridge', sourceUrl: 'https://museum.seoul.go.kr/a'};
  const english = await call('show_place_photos', {language: 'en', photos: [photo]});
  assert.equal(english.structuredContent.labels.original, 'View original');
  assert.equal(english.structuredContent.photos[0].title, '성수대교 개통식');
  assert.equal(english.structuredContent.photos[0].translatedTitle, 'Opening of Seongsu Bridge');
  assert.equal((await call('show_place_photos', {photos: [photo]})).structuredContent.labels, undefined);
});
