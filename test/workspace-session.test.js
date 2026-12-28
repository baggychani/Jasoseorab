'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync(require.resolve('../public/workspace-session'), 'utf8');

function session() {
  const local = new Map();
  const store = {
    get: key => local.has(key) ? JSON.parse(local.get(key)) : null,
    set: (key, value) => local.set(key, JSON.stringify(value)),
    del: key => local.delete(key),
  };
  const S = { dataDir: 'folder', listFolderId: '', prefs: { sideHidden: false }, recoveryDrafts: new Map() };
  const projects = ['a', 'b'].map(id => ({ id, questions: [{ id: '1' }, { id: '2' }] }));
  const findProject = id => projects.find(p => p.id === id);
  const api = vm.runInNewContext(script + '\nWorkspaceSession', { store, S, findProject });
  const items = projects.flatMap(p => p.questions.map(q => ({ pid: p.id, qid: q.id })));
  const state = { items, active: items[1], pair: [items[3], items[1]], share: 56 };
  return { ...api, local, S, state, projects };
}

test('작업 창은 문항의 순서, 선택, 분할과 위치만 남기고 편집 내용은 저장하지 않는다', () => {
  const { save, load, local, state } = session();
  const pos = { start: 4, end: 17, direction: 'backward', scroll: 155, page: 10, list: 9, main: 0 };
  Object.assign(state.active, { ed: { value: '본문' }, model: { memo: '메모' }, pos: { ...pos, text: '선택한 글' }, root: state });
  save(state);
  assert.doesNotMatch([...local.values()][0], /본문|메모|선택한 글/);
  const result = load();
  assert.deepEqual(Array.from(result.items, t => t.pid + t.qid), ['a1', 'a2', 'b1', 'b2']);
  assert.equal(result.active, result.items[1]);
  assert.equal(result.pair[0], result.items[3]);
  assert.equal(result.pair[1], result.active);
  assert.deepEqual({ ...result.active.pos }, pos);
  assert.equal(result.share, 56);
  assert.equal(result.collapsed, undefined);
  assert.equal(result.inEditor, true);
});

test('분할을 잠시 떠나도 쌍을 기억하며 다른 폴더의 창은 복원하지 않는다', () => {
  const { save, load, S, state } = session();
  state.active = state.items[0];
  state.collapsed = true;
  save(state, false);
  S.listFolderId = 'another';
  assert.equal(load(), undefined);
  S.listFolderId = '';
  S.dataDir = 'other';
  assert.equal(load(), undefined);
  S.dataDir = 'folder';
  const result = load();
  assert.equal(result.inEditor, false);
  assert.equal(result.pair.length, 2);
  assert.ok(!result.pair.includes(result.active));
  assert.equal(result.collapsed, undefined);
});

test('이전 버전이 저장한 분할 편집의 패널 열림 상태는 새 창에 전달하지 않는다', () => {
  const { save, load, local, state } = session();
  for (const inEditor of [true, false]) {
    state.collapsed = false;
    save(state, inEditor);
    const [key, raw] = [...local][0];
    assert.ok(!('collapsed' in JSON.parse(raw)));
    local.set(key, JSON.stringify({ ...JSON.parse(raw), collapsed: false }));
    const result = load();
    assert.equal(result.collapsed, undefined);
    assert.equal(result.pair.length, 2);
    assert.equal(result.share, 56);
    assert.equal(result.inEditor, inEditor);
  }
});

test('삭제, 임시본 확인, 중복 탭을 처리하고 선택한 문항이 사라지면 반대쪽을 연다', () => {
  const { save, load, S, state, projects, local } = session();
  state.items.push({ ...state.items[2] });
  save(state);
  projects[0].questions.pop();
  const result = load();
  assert.deepEqual(Array.from(result.items, t => t.pid + t.qid), ['a1', 'b1', 'b2']);
  assert.equal(result.active, result.items[2]);
  assert.equal(result.pair.length, 0);
  S.recoveryDrafts.set('b', {});
  assert.equal(load().items.length, 1);
  S.recoveryDrafts.set('a', {});
  assert.equal(load(), undefined);
  assert.equal(local.size, 0);
});

test('잘못된 창 기록은 무시하며 이상한 크기나 인덱스는 유효한 단일 화면으로 복구한다', () => {
  const { save, load, local, state } = session();
  save(state);
  const [key, raw] = [...local][0];
  local.set(key, JSON.stringify({ ...JSON.parse(raw), share: 110, active: -1, pair: [0, 0] }));
  const result = load();
  assert.equal(result.share, 70);
  assert.equal(result.active, result.items[0]);
  assert.equal(result.pair.length, 0);
  local.set(key, '{"version":1,"items":{}}');
  assert.equal(load(), undefined);
});
