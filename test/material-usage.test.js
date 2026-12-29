'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync(require.resolve('../public/materials.js'), 'utf8');

function page() {
  const S = {
    projects: [
      { id: 'a', questions: [{ id: 'q', materialIds: ['m', 'm', 'deleted'] }, { id: 'r', materialIds: ['m', 'm'] }] },
      { id: 'b', archivedAt: 1, questions: [{ id: 'q', materialIds: ['m'] }] },
    ],
    materials: [{ id: 'm', title: '연결한 소재' }, { id: 'n', title: '새 소재' }],
    sideMatQuery: '', matFilter: { q: '', tag: '' }, route: { view: 'materials' },
  };
  const nodes = {};
  const $ = key => nodes[key] ??= { addEventListener(name, fn) { this[name] = fn; } };
  const ctx = vm.createContext({
    S, WorkspaceState: require('../public/workspace-state').create(S), $, $$: () => [], ACTIONS: {},
    document: { addEventListener() {}, createElement: () => ({ get firstElementChild() { return this.innerHTML; } }) },
    curProject: () => S.projects[0], curQuestion: () => S.projects[0].questions[0],
    NoteEditor: { withoutEmbeds: text => text || '', embedNames: () => [] }, LibraryDrafts: { get() {} },
    deleteButton: () => '', fmtTime: () => '',
    PLUS_I: '', esc: String, listRecoveryButton: () => '', markDirty() {}, markMatDirty() {}, fmt: String,
  });
  const ui = vm.runInContext(script + '\n({renderMaterials, renderMatTab, materialCount})', ctx);
  return { S, $, actions: ctx.ACTIONS, ...ui };
}

test('문항의 소재 탭은 지원서가 다르면 문항 ID가 같아도 사용처에 포함한다', () => {
  const { $, actions, renderMatTab, materialCount } = page();
  renderMatTab({});
  const list = $('#side-mat-list');
  assert.equal(materialCount(), 1);
  assert.match(list.innerHTML, /이 지원서 2번에서도 사용 중/);
  assert.match(list.innerHTML, /다른 지원서 1곳에서 사용/);
  actions['toggle-mat']({ dataset: { mid: 'm' } });
  assert.equal(materialCount(), 0);
  assert.doesNotMatch(list.innerHTML, /이 문항에 쓰는 소재/);
  assert.match(list.innerHTML, /이 지원서 2번에서도 사용 중/);
});

test('소재 창고와 문항 탭은 소재 수와 무관하게 문항별 연결을 한 번씩 모은다', () => {
  const { $, S, renderMaterials, renderMatTab } = page();
  for (let i = 0; i < 50; i++) S.materials.push({ id: 'extra' + i, title: '추가 소재' });
  let reads = 0;
  const question = S.projects[1].questions[0];
  Object.defineProperty(question, 'materialIds', { get() { reads++; return ['m']; } });
  renderMaterials();
  assert.equal(reads, 1);
  assert.match($('#mat-cards').innerHTML, /3곳 사용/);
  assert.doesNotMatch($('#mat-detail').innerHTML, /연결한 소재/);
  reads = 0;
  renderMatTab({});
  assert.equal(reads, 1);
  reads = 0;
  $('#side-mat-search').input({ target: { value: '새 소재' } });
  assert.ok(reads <= 1);
  assert.match($('#side-mat-list').innerHTML, /새 소재/);
  assert.doesNotMatch($('#side-mat-list').innerHTML, /추가 소재/);
});

test('소재 제목 편집 중에는 문항을 다시 읽지 않고 기존 사용처 수를 유지한다', () => {
  const { $, S, renderMaterials } = page();
  S.route.mid = 'm';
  renderMaterials();
  const links = $('#mat-foot').innerHTML.match(/href="#\/p\/[^"]+"/g);
  assert.deepEqual(links, ['href="#/p/a/q"', 'href="#/p/a/r"', 'href="#/p/b/q"']);
  const card = $('.mcard[data-mid="m"]');
  card.dataset = { uses: $('#mat-cards').innerHTML.match(/data-mid="m" data-uses="(\d+)"/)[1] };
  card.replaceWith = html => { card.html = html; };
  Object.defineProperty(S.projects[0].questions[0], 'materialIds', { get() { assert.fail('사용처를 다시 읽었습니다.'); } });
  $('#mat-detail').input({ target: { tagName: 'INPUT', dataset: { mbind: 'title' }, value: '수정한 제목' } });
  assert.match(card.html, /수정한 제목/);
  assert.match(card.html, /3곳 사용/);
});
