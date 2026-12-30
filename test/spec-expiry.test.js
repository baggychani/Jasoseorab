'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const SpecExpiry = require('../public/spec-expiry.js');
const { schedule, reminders } = SpecExpiry;

const entries = (...dates) => dates.map(expires => ({ expires }));

test('보관함은 오늘부터 내년 같은 날까지 만료되는 항목을 날짜순으로 보여 준다', () => {
  const now = new Date(2023, 2, 1, 23, 59);
  const list = [
    ...entries('2024-03-02', '2024-03-01', '2023-02-28', '2023-07-01', '2023-03-01'),
    ...entries('', '2023-04-31', '잘못된 날짜'),
    { expires: '2023-03-02', noExpiry: true },
  ];
  assert.deepEqual(schedule(list, now).map(({ n }) => n), [0, 122, 366]);
  assert.deepEqual(reminders(list, now).map(({ n }) => n), [-1, 0]);
});

test('윤일에 시작한 1년은 다음 해 2월 말에 끝난다', () => {
  const list = entries('2025-02-28', '2025-03-01');
  assert.deepEqual(schedule(list, new Date(2024, 1, 29)), [{ x: list[0], n: 365 }]);
});

function homePage() {
  const main = {}, S = { projects: [], specs: [{ id: 's', name: '예시', expires: '2024-03-31' }] };
  const ctx = vm.createContext({
    S, ACTIONS: {}, document: { addEventListener() {} }, $: key => key === '#main' ? main : null,
    SpecExpiry: { ...SpecExpiry, reminders: items => reminders(items, new Date(2024, 0, 1)) },
    liveItems: key => S[key], esc: String, clearTimeout, P_STATUS: {},
    listRecoveryButton: () => '', fmtTime: () => '', toolIcon: () => '',
  });
  for (const name of ['icons', 'specs', 'home']) {
    vm.runInContext(fs.readFileSync(require.resolve('../public/' + name + '.js'), 'utf8'), ctx);
  }
  const render = vm.runInContext('renderHome', ctx);
  return { S, main, render };
}

test('홈의 만료 알림과 검색은 항상 보이고 보관함은 보관한 지원서가 있을 때만 보인다', () => {
  const { S, main, render } = homePage();
  for (const [projects, label, archiveLinks] of [
    [[], /첫 지원서를 만들어 보세요/, 0],
    [[{ archivedAt: 1 }], /모든 지원서를 보관했어요/, 1],
    [[{ id: 'p', name: '지원처', questions: [] }], /최근 작성/, 0],
  ]) {
    S.projects = projects;
    render();
    assert.match(main.innerHTML, label);
    assert.equal(main.innerHTML.match(/href="#\/archive"/g)?.length ?? 0, archiveLinks);
    assert.equal(main.innerHTML.match(/href="#\/search"/g)?.length, 1);
    assert.doesNotMatch(main.innerHTML, /type="search"/);
    assert.equal(main.innerHTML.match(/href="#\/specs\/s"/g)?.length, 1);
    assert.match(main.innerHTML, /D-90/);
  }
  S.projects = [];
  S.specs[0].expires = '2024-04-01';
  render();
  assert.doesNotMatch(main.innerHTML, /home-recent|#\/specs\/s/);
});

test('홈은 지원서 목록이 끝난 뒤에만 보관함 글자 링크를 두고 최근 문항 아래에서 답변을 검색한다', () => {
  const { S, main, render } = homePage();
  S.projects = [
    { id: 'p', name: '지원처', questions: [{ id: 'q', content: '답변', updatedAt: 1 }] },
    { id: 'old', archivedAt: 1 },
  ];
  S.specs = [];
  render();
  const html = main.innerHTML;
  assert.equal(html.match(/href="#\/archive"/g)?.length, 1);
  assert.match(html, /class="pcards".*<\/div>\s*<a [^>]*href="#\/archive">보관함<\/a>\s*<\/section>/s);
  assert.match(html, /최근 작성.*href="#\/p\/p\/q".*href="#\/search".*전체 답변 검색/s);
  assert.doesNotMatch(html, /type="search"/);
});
