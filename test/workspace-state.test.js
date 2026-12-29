'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../public/workspace-state');

test('다른 창을 반영해도 탭에서 보던 지원서와 기존 순서는 유지하고 새 자료만 뒤에 둔다', () => {
  const state = { edited: new Set() }, ws = create(state, p => ({ ...p, normalized: true }));
  const before = {
    info: {}, projects: [
      { id: 'a', updatedAt: 1, interviewDate: '2027-01-03', archivedAt: 42 },
      { id: 'b', updatedAt: 1 }, { id: 'c', updatedAt: 1 },
    ], mats: { list: [], version: 'm1' }, specs: { list: [], version: 's1' },
  };
  ws.initialize(before);
  const a = ws.findProject('a');
  ws.selectQuestion('a', 'q');
  ws.markEdited('a', 'q');
  assert.equal(ws.refresh(before), false);
  const after = { ...before, info: { broken: ['lost.json'] }, projects: [
    { id: 'd', updatedAt: 1 }, before.projects[2], { id: 'a', updatedAt: 2, name: '새 이름' },
  ], mats: { list: [{ id: 'm' }], version: 'm2' } };
  assert.equal(ws.refresh(after), true);
  assert.deepEqual(state.projects.map(p => p.id), ['a', 'c', 'd']);
  assert.equal(ws.findProject('a'), a);
  assert.equal(a.name, '새 이름');
  assert.equal(a.interviewDate, '');
  assert.equal(a.archivedAt, null);
  assert.deepEqual(state.broken, ['lost.json']);
  assert.deepEqual(state.current, { pid: 'a', qid: 'q' });
  assert.ok(state.edited.has('a/q'));
  assert.equal(ws.addProject({ id: 'a' }), a);
  assert.equal(ws.refresh(after), false);
  assert.equal(state.matVersion, 'm2');
  assert.equal(state.materials[0].id, 'm');
  assert.throws(() => ws.applyProject(a, { id: 'other' }));
  assert.equal(a.id, 'a');
});

test('목록 버전이 어긋나거나 저장 중이면 복구 응답을 적용하지 않고 삭제 취소도 중복하지 않는다', () => {
  for (const kind of ['specs', 'materials']) {
    const state = {}, ws = create(state), { dirty, ver } = ws.lists[kind];
    const item = { id: 'one' }, reply = { previousVersion: 'old', version: 'new' };
    ws.setList(kind, [item], 'old');
    const rollback = ws.removeItem(kind, 0);
    state[dirty] = true;
    assert.equal(ws.restoreItem(kind, item, reply), false);
    state[dirty] = false;
    assert.equal(ws.restoreItem(kind, item, reply, true), false);
    assert.equal(ws.restoreItem(kind, item, reply), true);
    assert.equal(ws.restoreItem(kind, { id: 'two' }, reply), false);
    assert.equal(rollback(), false);
    assert.equal(state[ver], 'new');
    assert.deepEqual(state[kind], [item]);
    assert.equal(ws.removeItem(kind, 0)(), true);
    assert.deepEqual(state[kind], [item]);
  }
});
