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

test('홈의 만료 알림은 첫 지원서 작성 전과 모두 보관한 뒤에도 보인다', () => {
  const main = {}, S = { projects: [], specs: [{ id: 's', name: '예시', expires: '2024-03-31' }] };
  const ctx = vm.createContext({
    S, ACTIONS: {}, document: { addEventListener() {} }, $: key => key === '#main' ? main : null,
    SpecExpiry: { ...SpecExpiry, reminders: items => reminders(items, new Date(2024, 0, 1)) },
    liveItems: key => S[key], esc: String, clearTimeout, UPLOAD_I: '', P_STATUS: {},
    emptyArt: () => '', listRecoveryButton: () => '', fmtTime: () => '', toolIcon: () => '',
  });
  for (const name of ['specs', 'home']) {
    vm.runInContext(fs.readFileSync(require.resolve('../public/' + name + '.js'), 'utf8'), ctx);
  }
  const render = vm.runInContext('renderHome', ctx);
  for (const [projects, label] of [
    [[], /첫 지원서를 만들어 보세요/],
    [[{ archivedAt: 1 }], /모든 지원서를 보관했어요/],
    [[{ id: 'p', name: '지원처', questions: [] }], /최근 작성/],
  ]) {
    S.projects = projects;
    render();
    assert.match(main.innerHTML, label);
    assert.equal(main.innerHTML.match(/href="#\/specs\/s"/g)?.length, 1);
    assert.match(main.innerHTML, /D-90/);
  }
  S.projects = [];
  S.specs[0].expires = '2024-04-01';
  render();
  assert.doesNotMatch(main.innerHTML, /home-recent|#\/specs\/s/);
});
