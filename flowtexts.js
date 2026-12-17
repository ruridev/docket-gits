'use strict';

// Text docket-gits writes into a user's own data, in the language of their screen: the sample requirement checks a
// workspace starts with (the user's to change or delete), and the headings put under a pinned requirement for the
// answers to its questions. Like i18n.js, these are the app's translated resources.

const LANGS = ['ko', 'ja', 'en'];
const pickLang = (lang) => (LANGS.includes(lang) ? lang : 'en');

// how: 'section' (a heading with this title must be in the document, checked by docket-gits)
//      'content' (an AI checks that the document covers it, when the condition applies)
const SAMPLES = {
  ko: [
    { id: 'done', name: '완료 조건', how: 'section', check: '완료 조건', when: '', required: true },
    { id: 'background', name: '배경', how: 'section', check: '배경', when: '', required: false },
    { id: 'permissions', name: '권한', how: 'content', check: '누가 이 기능을 쓸 수 있고, 누가 못 쓰나?', when: '사용자 데이터를 읽거나 쓸 때', required: true },
    { id: 'personal', name: '개인정보', how: 'content', check: '어떤 개인정보를 저장하고, 얼마나 보관하고, 어떻게 지우나?', when: '이름, 연락처, 주소를 새로 저장할 때', required: true },
    { id: 'performance', name: '성능', how: 'content', check: '데이터가 많을 때도 괜찮은가?', when: '목록, 검색, 대량 처리가 있을 때', required: false },
    { id: 'input', name: '입력 제한', how: 'content', check: '길이, 형식, 허용 문자는?', when: '사용자가 글을 입력할 때', required: false },
  ],
  ja: [
    { id: 'done', name: '完了条件', how: 'section', check: '完了条件', when: '', required: true },
    { id: 'background', name: '背景', how: 'section', check: '背景', when: '', required: false },
    { id: 'permissions', name: '権限', how: 'content', check: '誰がこの機能を使えて、誰が使えないか?', when: 'ユーザーのデータを読み書きするとき', required: true },
    { id: 'personal', name: '個人情報', how: 'content', check: 'どの個人情報を保存し、どれだけ保管し、どう消すか?', when: '名前、連絡先、住所を新たに保存するとき', required: true },
    { id: 'performance', name: '性能', how: 'content', check: 'データが多くても大丈夫か?', when: '一覧、検索、大量処理があるとき', required: false },
    { id: 'input', name: '入力の制限', how: 'content', check: '長さ、形式、使える文字は?', when: 'ユーザーが文字を入力するとき', required: false },
  ],
  en: [
    { id: 'done', name: 'Done when', how: 'section', check: 'Done when', when: '', required: true },
    { id: 'background', name: 'Background', how: 'section', check: 'Background', when: '', required: false },
    { id: 'permissions', name: 'Permissions', how: 'content', check: 'Who can use this feature, and who cannot?', when: 'It reads or writes user data', required: true },
    { id: 'personal', name: 'Personal data', how: 'content', check: 'What personal data is stored, for how long, and how is it deleted?', when: 'It newly stores names, contacts or addresses', required: true },
    { id: 'performance', name: 'Performance', how: 'content', check: 'Does it hold up with a lot of data?', when: 'There are lists, search or bulk work', required: false },
    { id: 'input', name: 'Input limits', how: 'content', check: 'Length, format, allowed characters?', when: 'Users type text', required: false },
  ],
};

const sampleViews = (lang) => SAMPLES[pickLang(lang)].map((v) => ({ ...v }));

const SUPPLEMENT = {
  ko: { title: '보충', skipped: '넘긴 질문 (계획 단계에서 정하고 보고서에 적는다)' },
  ja: { title: '補足', skipped: '飛ばした質問 (計画の段階で決めて報告書に書く)' },
  en: { title: 'Supplement', skipped: 'Skipped questions (decided while planning and written in the report)' },
};

const supplementText = (lang) => SUPPLEMENT[pickLang(lang)];

// The fixed words of what the requirements flow posts on its pull request (its review findings and the replies when
// they are fixed), in the language its posts go out in
const POST_TEXTS = {
  ko: { fix: '수정안', fixed: '대응했습니다', byLoop: 'docket-gits 요건 흐름의 셀프 리뷰 (AI)', byVerify: 'docket-gits 요건 흐름의 독립 리뷰 (AI)' },
  ja: { fix: '修正案', fixed: '対応しました', byLoop: 'docket-gits の要件フローのセルフレビュー (AI)', byVerify: 'docket-gits の要件フローの独立レビュー (AI)' },
  en: { fix: 'Fix', fixed: 'Fixed', byLoop: "docket-gits requirements flow's self-review (AI)", byVerify: "docket-gits requirements flow's independent review (AI)" },
};
const postText = (lang, key) => POST_TEXTS[pickLang(lang)][key];

module.exports = { LANGS, pickLang, sampleViews, supplementText, postText };
