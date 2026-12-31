import test from 'node:test';
import assert from 'node:assert/strict';
import {titleContradictsCaption, titleNamesPlace, placementNote} from '../lib/photo-placement.ts';
import {getFullDocentStory, getPlaceNamePhotos, getRegionalHistoricalPhotoPreviews, misnamedPhotoSources, selectDocentPhotos} from '../lib/docent-data.ts';
import {buildDocentTourV2} from '../lib/docent-tour-builder.ts';

const titles = photos => photos.map(photo => photo.title);

test('a photo whose title names another district is not shown for this neighborhood', () => {
  const photos = getRegionalHistoricalPhotoPreviews('금천구', '독산동');
  assert.ok(photos.length > 0);
  assert.ok(!titles(photos).some(title => /마포|공덕/.test(title)), titles(photos).join('\n'));
  assert.ok(getFullDocentStory('금천구', '독산동').scenes.every(scene => scene.photos.every(photo => !/공덕시장/.test(photo.values['자료명'] || ''))));
});

test('a photo that only mentions the neighborhood is labelled as such, after the ones taken there', () => {
  const photos = getRegionalHistoricalPhotoPreviews('금천구', '독산동');
  const firstLoose = photos.findIndex(photo => photo.scope === 'nearby');
  assert.ok(firstLoose > 0);
  assert.ok(photos.slice(firstLoose).every(photo => photo.scope === 'nearby'));
  assert.match(photos[firstLoose].relationNote, /촬영 장소가 독산동인지는 확인되지 않았습니다|독산동 사진이 아닙니다/);
  assert.match(placementNote('nearby', '금천구', '독산동'), /독산동 사진이 아닙니다/);
});

test('photos of a bridge are found by name although they are filed under other neighborhoods', () => {
  const photos = getPlaceNamePhotos('성수대교');
  assert.ok(photos.length >= 6);
  assert.ok(photos.every(photo => /성수\s*대교/.test(photo.title) && photo.scope === 'place'));
});

test('a namesake or a view from the place is not the place', () => {
  assert.equal(titleNamesPlace('세운상가 준공식', '세운상가', '종로구'), 'place');
  assert.equal(titleNamesPlace('세운상가 주변지역', '세운상가', '종로구'), 'around');
  assert.equal(titleNamesPlace('남산 국회의사당 기공식', '국회의사당', '영등포구'), 'around');
  assert.equal(titleNamesPlace('용산역 쪽에서 십팔은행을 바라본 거리 풍경', '용산역', '용산구'), 'around');
  assert.equal(titleNamesPlace('서울역사박물관 전경', '서울역', '중구'), null);
  assert.equal(titleNamesPlace('신성수대교 개통', '성수대교', '성동구'), null);
  assert.equal(titleNamesPlace('101동 전경', '101동', '노원구'), null);
  assert.deepEqual(getPlaceNamePhotos(''), []);
});

test('loose photos only top up a thin set', () => {
  const photo = (id, scope) => ({evidenceId: id, imageUrl: `https://example.test/${id}`, scope});
  const near = Array.from({length: 6}, (_, i) => photo(`n${i}`, 'nearby'));
  assert.equal(selectDocentPhotos([...near, ...Array.from({length: 8}, (_, i) => photo(`d${i}`, 'dong'))]).filter(p => p.scope === 'nearby').length, 0);
  assert.deepEqual(selectDocentPhotos([...near, photo('d0', 'dong'), photo('d0', 'dong')]).map(p => p.scope), ['dong', 'nearby', 'nearby', 'nearby']);
});

test('a photo matched by place name never becomes evidence for the building', () => {
  const photos = getPlaceNamePhotos('세운상가', '종로구');
  const plan = buildDocentTourV2({address: '서울특별시 종로구 청계천로 159', district: '종로구', dong: '장사동', question: '이 장소의 역사를 도슨트로 안내해 주세요', place: {name: '세운상가', records: []}, neighborhood: {records: []}, visuals: {photos}, videos: {records: []}});
  assert.ok(plan.photoAssets.length > 0);
  assert.ok(plan.photoAssets.every(asset => !/exact_/.test(JSON.stringify(asset))));
});

test('a photo whose title and caption name different bridges is left out everywhere', () => {
  assert.equal(titleContradictsCaption('성수대교 공사 현장', '1979년 4월 마포구 망원동과 영등포구 양평동을 연결하는 성산대교 공사현장 모습이다.'), true);
  const bad = photo => photo.title === '성수대교 공사 현장' && misnamedPhotoSources.has(photo.sourceUrl);
  assert.ok(misnamedPhotoSources.size > 0);
  const byName = getPlaceNamePhotos('성수대교');
  assert.ok(byName.length > 0);
  assert.ok(!byName.some(bad), titles(byName).join('\n'));
  for (const [district, dong] of [['마포구', '망원동'], ['영등포구', '양평동']]) {
    assert.ok(!getRegionalHistoricalPhotoPreviews(district, dong).some(bad));
    assert.ok(getFullDocentStory(district, dong).scenes.every(scene => scene.photos.every(photo => !misnamedPhotoSources.has(photo.sourceUrl))));
  }
});

test('a caption that mentions another bridge without contradicting the title keeps its photo', () => {
  for (const [title, description] of [
    ['성수대교 전경', '영동대교 남단에서 바라본 성수대교 모습이다.'],
    ['동호대교 야경', '성수대교에서 바라본 한강 야경이다.'],
    ['성수대교 공사 현장', '공사 현장 모습이다. 같은 해 성산대교도 착공했다.'],
    ['서울대교 준공', '1970년 마포대교 개통식 모습이다.'],
    ['제3한강교 전경', '한남대교 모습이다.'],
    ['1973년 영동대교 준공', '영동교 개통식이 1973년 11월 8일 열렸다.'],
    ['한강 전경', '성산대교 공사현장 모습이다.'],
  ]) assert.equal(titleContradictsCaption(title, description), false, title);
});
