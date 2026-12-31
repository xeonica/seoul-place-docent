/**
 * Language support for docent answers. The archive is Korean and the calling AI writes the prose, so the server's part is:
 * work out which language to answer in, let a question in another language find the same Korean records, and hand over the
 * fixed sentences (photo scope notes, card labels, "which address?" messages) already translated.
 */
const names = {
  ko: '한국어', en: 'English', ja: '日本語', 'zh-Hans': '简体中文', 'zh-Hant': '繁體中文', vi: 'Tiếng Việt',
  th: 'ไทย', id: 'Bahasa Indonesia', ru: 'Русский', ar: 'العربية', mn: 'Монгол', es: 'Español', fr: 'Français', de: 'Deutsch',
} as const;
type Known = keyof typeof names;
/** Languages whose fixed sentences are written out here; every other language gets the English ones to translate. */
type Localized = 'en' | 'ja' | 'zh-Hans' | 'zh-Hant' | 'vi';
export type AnswerLanguage = {code: string; name: string; source: 'requested' | 'question' | 'default'};

const spoken: Record<string, Known> = {
  korean: 'ko', english: 'en', japanese: 'ja', chinese: 'zh-Hans', vietnamese: 'vi', thai: 'th', indonesian: 'id', russian: 'ru',
  arabic: 'ar', mongolian: 'mn', spanish: 'es', french: 'fr', german: 'de', 영어: 'en', 일본어: 'ja', 중국어: 'zh-Hans', 베트남어: 'vi',
};
const nameOf = (code: string) => names[code as Known] ?? code;

/** Accepts BCP 47 codes and plain language names. Returns null for anything else, so detection can take over. */
function normalizeCode(value: string | undefined): string | null {
  const text = (value ?? '').trim();
  if (!text) return null;
  const named = spoken[text.toLowerCase()] ?? Object.entries(names).find(([, name]) => name.toLowerCase() === text.toLowerCase())?.[0];
  if (named) return named;
  if (!/^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/i.test(text)) return null;
  const lower = text.toLowerCase().replace(/_/g, '-');
  if (/^zh\b/.test(lower)) return /-(?:hant|tw|hk|mo)\b/.test(lower) ? 'zh-Hant' : 'zh-Hans';
  return lower.split('-')[0];
}

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;
/** Which language a question is written in. A Korean place name inside a foreign sentence does not make it Korean. */
export function detectLanguage(question: string): string | null {
  const text = question.normalize('NFC');
  if (count(text, /[ぁ-ゖァ-ヺ]/g) >= 2) return 'ja';
  const hangul = count(text, /[가-힣]/g), han = count(text, /\p{Script=Han}/gu), latin = count(text, /\p{Script=Latin}/gu);
  if (hangul && hangul >= han) {
    // Korean sentences carry particles and endings. A name alone ("Tell me about 광장시장") does not.
    const koreanSentence = /(?:요|까|다|줘|니|나|지|은|는|이|가|을|를|의|에|에서|로)(?=[\s?!.,]|$)/.test(text);
    if (hangul >= latin || koreanSentence && latin < hangul * 3) return 'ko';
  }
  if (han >= 2 && han * 2 >= latin) return /[這個麼樣歷會時對從國說過們嗎變長開關圖實]/.test(text) ? 'zh-Hant' : 'zh-Hans';
  if (count(text, /[\u0E00-\u0E7F]/g) > 2) return 'th';
  if (count(text, /\p{Script=Arabic}/gu) > 2) return 'ar';
  if (count(text, /\p{Script=Cyrillic}/gu) > 2) return /[өүӨҮ]/.test(text) ? 'mn' : 'ru';
  if (latin < 3) return null;
  if (/[ăđơưĂĐƠƯ\u1EA0-\u1EF9]/.test(text)) return 'vi';
  const words = new Set(text.toLowerCase().split(/[^\p{L}]+/u));
  const has = (list: string) => list.split(' ').filter(word => words.has(word)).length >= 2;
  if (has('qué cuál cómo dónde el la los las de del este esta historia lugar era fue en')) return 'es';
  if (has('quelle quel est les des du de la le ce cette histoire lieu était où comment')) return 'fr';
  if (has('was wie wo ist der die das dieser dieses geschichte ort und von war')) return 'de';
  if (has('apa bagaimana di mana ini itu sejarah tempat yang dan dari')) return 'id';
  return 'en';
}

export function answerLanguage(requested: string | undefined, question: string | undefined): AnswerLanguage {
  const asked = normalizeCode(requested);
  if (asked) return {code: asked, name: nameOf(asked), source: 'requested'};
  const detected = detectLanguage(question ?? '');
  if (detected) return {code: detected, name: nameOf(detected), source: 'question'};
  return {code: 'ko', name: names.ko, source: 'default'};
}

/** Foreign words visitors ask with, and the words the Korean records use for the same thing. */
const askedAs: [RegExp, string][] = [
  [/\b(?:when (?:was|were|did)|what year)\b|いつ|何年|什[么麼][时時]候|哪一?年|khi nào|năm nào/i, '언제'],
  [/\b(?:histor(?:y|ical)|past|used to be)\b|歴史|昔|历史|歷史|过去|過去|lịch sử|ngày xưa|\bhistoria\b|\bhistoire\b|\bgeschichte\b|\bsejarah\b|истори|ประวัติ|تاريخ|түүх/i, '역사 해설'],
  [/\b(?:tour|docent|guide me)\b|案内|ツアー|导览|導覽|hướng dẫn|tham quan/i, '도슨트'],
  [/\b(?:chang(?:e|es|ed|ing)|transform\w*)\b|変化|変わ|变化|變化|thay đổi/i, '변화'],
  [/\b(?:photos?|pictures?|photographs?)\b|写真|照片|相片|hình ảnh|bức ảnh|\bfotos?\b|фото|รูปภาพ/i, '사진'],
  [/\b(?:place ?name|name (?:come|origin)|etymology|named after)\b|地名|由来|由來|tên gọi|nguồn gốc/i, '지명 유래'],
  [/\bmarkets?\b|市場|市场|chợ(?!\p{L})/iu, '시장'], [/\b(?:factory|factories|industr\w+)\b|工場|工厂|工廠|nhà máy/i, '공장'],
  [/\bbridges?\b|大橋|大桥|\bcầu\b/i, '대교'], [/\b(?:streams?|creek)\b|小川|溪|\bsuối\b/i, '하천'],
  [/\b(?:rail(?:way|road)?s?|trains?|stations?)\b|鉄道|铁路|鐵路|車站|车站|đường sắt|nhà ga/i, '철도'],
  [/\b(?:trams?|streetcars?)\b|路面電車|电车|電車|tàu điện/i, '전차'], [/\broads?\b|道路|đường phố/i, '도로'],
  [/\b(?:schools?|universit\w+)\b|学校|學校|大学|大學|trường học|đại học/i, '학교'],
  [/\b(?:houses?|housing|apartments?)\b|住宅|アパート|公寓|nhà ở|chung cư/i, '주택'],
  [/\b(?:redevelop\w*|demoli\w*)\b|再開発|再开发|再開發|拆除|tái phát triển/i, '재개발'],
  [/\bwar\b|戦争|战争|戰爭|chiến tranh/i, '전쟁'], [/\bpalaces?\b|宮殿|王宮|宫殿|王宫|cung điện/i, '궁'],
  [/\b(?:theat(?:er|re)s?|cinemas?)\b|劇場|映画館|剧院|电影院|電影院|nhà hát|rạp/i, '극장'],
];
/** Adds the Korean words a foreign question stands for. A Korean question comes back unchanged. */
export function koreanSearchQuestion(question: string): string {
  if (!question || detectLanguage(question) === 'ko') return question;
  const added = askedAs.filter(([pattern]) => pattern.test(question)).map(([, korean]) => korean);
  const decade = question.match(/\b(1[89]\d0|20[0-2]0)(?:'?s\b|\s*年代)|(?:thập (?:niên|kỷ)|années|años)\s*(1[89]\d0|20[0-2]0)/i);
  if (decade) added.push(`${decade[1] ?? decade[2]}년대`);
  return added.length ? `${question} ${added.join(' ')}` : question;
}

type PhotoScope = 'place' | 'dong' | 'nearby' | 'district';
type Phrases = {
  photo: Record<PhotoScope, (district: string, dong: string) => string>;
  card: {original: string; untitled: string; failed: string; openSource: string; empty: string};
  choose: string; notFound: string;
};
const phrases: Record<Localized, Phrases> = {
  en: {
    photo: {
      place: () => 'The archive title names this place. Check the original record for exactly where it was taken.',
      dong: (_, dong) => `Archive photo of the ${dong} neighborhood. It is not confirmed to show this building or address.`,
      nearby: (_, dong) => `Related photo. It is not confirmed to have been taken in ${dong}, and it does not show this address.`,
      district: district => `Background photo of ${district}. It does not show this address.`,
    },
    card: {original: 'View original', untitled: 'Archive photo', failed: 'The photo could not be loaded', openSource: 'Please view the photo at its source', empty: 'No archive photos are linked to this place.'},
    choose: 'Several Seoul addresses match. Please choose one.',
    notFound: 'No matching place in Seoul was found. Please check the name or the street address.',
  },
  ja: {
    photo: {
      place: () => '資料名にこの場所の名前が記されています。正確な撮影地点は原文でご確認ください。',
      dong: (_, dong) => `${dong}の地域資料写真です。この建物・住所を写したものかは確認されていません。`,
      nearby: (_, dong) => `関連する参考写真です。${dong}で撮影されたかは確認されておらず、この住所の写真ではありません。`,
      district: district => `${district}の背景を伝える参考写真です。この住所の写真ではありません。`,
    },
    card: {original: '原文を見る', untitled: '記録写真', failed: '写真を読み込めませんでした', openSource: '写真は原文でご確認ください', empty: 'この場所に関連する記録写真はありません。'},
    choose: '一致するソウルの住所が複数あります。一つ選んでください。',
    notFound: 'ソウルの住所・場所が見つかりませんでした。名称または住所をご確認ください。',
  },
  'zh-Hans': {
    photo: {
      place: () => '资料标题中写有该地点的名称。确切拍摄位置请查看原文。',
      dong: (_, dong) => `${dong}一带的历史资料照片。尚未确认拍摄的是这栋建筑或该地址。`,
      nearby: (_, dong) => `相关参考照片。尚未确认是否摄于${dong}，也不是该地址的照片。`,
      district: district => `介绍${district}背景的参考照片，并非该地址的照片。`,
    },
    card: {original: '查看原文', untitled: '档案照片', failed: '照片加载失败', openSource: '请在原文中查看照片', empty: '没有与该地点相关的档案照片。'},
    choose: '有多个符合条件的首尔地址，请选择一个。',
    notFound: '未找到相符的首尔地址或地点。请核对名称或地址。',
  },
  'zh-Hant': {
    photo: {
      place: () => '資料標題中寫有該地點的名稱。確切拍攝位置請查看原文。',
      dong: (_, dong) => `${dong}一帶的歷史資料照片。尚未確認拍攝的是這棟建築或該地址。`,
      nearby: (_, dong) => `相關參考照片。尚未確認是否攝於${dong}，也不是該地址的照片。`,
      district: district => `介紹${district}背景的參考照片，並非該地址的照片。`,
    },
    card: {original: '查看原文', untitled: '檔案照片', failed: '照片載入失敗', openSource: '請在原文中查看照片', empty: '沒有與該地點相關的檔案照片。'},
    choose: '有多個符合條件的首爾地址，請選擇一個。',
    notFound: '找不到相符的首爾地址或地點。請確認名稱或地址。',
  },
  vi: {
    photo: {
      place: () => 'Tên tư liệu có nhắc đến địa điểm này. Vui lòng xem bản gốc để biết chính xác nơi chụp.',
      dong: (_, dong) => `Ảnh tư liệu về khu ${dong}. Chưa xác nhận ảnh chụp đúng tòa nhà hoặc địa chỉ này.`,
      nearby: (_, dong) => `Ảnh tham khảo liên quan. Chưa xác nhận ảnh được chụp tại ${dong}, và đây không phải ảnh của địa chỉ này.`,
      district: district => `Ảnh tham khảo về bối cảnh ${district}. Đây không phải ảnh của địa chỉ này.`,
    },
    card: {original: 'Xem bản gốc', untitled: 'Ảnh tư liệu', failed: 'Không tải được ảnh', openSource: 'Vui lòng xem ảnh tại nguồn gốc', empty: 'Không có ảnh tư liệu nào gắn với địa điểm này.'},
    choose: 'Có nhiều địa chỉ ở Seoul phù hợp. Vui lòng chọn một địa chỉ.',
    notFound: 'Không tìm thấy địa chỉ hoặc địa điểm phù hợp ở Seoul. Vui lòng kiểm tra lại tên hoặc địa chỉ.',
  },
};
const phrasesFor = (code: string) => code === 'ko' ? null : phrases[code as Localized] ?? phrases.en;

/** Photo scope notes go straight onto the photo card, so they must already be in the reader's language. */
export function localizePhotoNotes<T extends {scope: string; relationNote: string}>(photos: T[], language: AnswerLanguage, district: string, dong: string): T[] {
  const text = phrasesFor(language.code);
  if (!text) return photos;
  return photos.map(photo => {
    const note = text.photo[photo.scope as PhotoScope];
    return note ? {...photo, relationNote: note(district, dong || district)} : photo;
  });
}
export const cardLabels = (requested: string | undefined) => phrasesFor(normalizeCode(requested) ?? 'ko')?.card;
export const choiceNotes = (language: AnswerLanguage) => ({
  choose: phrasesFor(language.code)?.choose ?? '일치하는 서울 주소 후보',
  notFound: phrasesFor(language.code)?.notFound ?? '서울 주소나 장소를 찾지 못했어요. 도로명주소 또는 장소 이름을 확인해 주세요.',
});
export const hasHangul = (text: string) => /[가-힣]/.test(text);
export const KOREAN_NAME_HINT = '이 자료는 한국어 이름과 주소로만 찾을 수 있습니다. 사용자가 말한 곳의 한국어 이름(예: Gwangjang Market → 광장시장)이나 한국어 도로명주소로 바꿔 place 또는 address에 넣어 다시 호출하세요. question은 사용자가 쓴 언어 그대로 두세요.';

export function languageInstructions(language: AnswerLanguage): string {
  if (language.code === 'ko') return language.source === 'default'
    ? '[답변 언어] 사용자가 한국어가 아닌 언어로 물었다면 그 언어로 해설하고, 다음 호출부터 language에 그 언어 코드를 넣으세요.' : '';
  const ready = language.code in phrases;
  return `[답변 언어] ${language.name}(${language.code})로 제목·본문·캡션·출처 설명을 모두 쓰세요.${language.source === 'question' ? ' 질문에서 짐작한 언어이니 사용자가 실제로 쓴 언어와 다르면 사용자의 언어를 따르세요.' : ''}
- 이 도구가 준 한국어 기록은 뜻을 옮겨 쓰되 연도·수치·불확실하다는 표현을 바꾸지 말고, 번역문을 원문 인용처럼 쓰지 마세요.
- 장소·사람·기관 이름은 처음 나올 때 “통용 표기(한국어 원명)”로 적고, 공식 외국어 이름을 모르면 로마자로 옮기세요. 기록물 제목은 번역한 제목 뒤에 한국어 원제를 남기세요.
- 번역문처럼 옮기지 말고, 그 언어의 안내자가 관람객에게 말하는 자연스러운 구어로 쓰세요. 지침의 한국어 예문은 말투만 참고하세요.
- 전차·시민아파트·우시장처럼 낯선 말은 한 구절로 풀어 주세요. 도로명주소는 한국어 원문도 함께 적어 지도에서 찾을 수 있게 하세요.
- ${ready ? 'visuals.photos의 relationNote는 이미 이 언어로 되어 있습니다.' : 'visuals.photos의 relationNote는 영어입니다. 이 언어로 옮겨 쓰세요.'} show_place_photos를 부를 때 language에 ${language.code}를, 각 사진의 translatedTitle에 번역한 제목을 넣으세요. title은 원문 그대로 두세요.`;
}
