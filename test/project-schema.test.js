'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const { startServer } = require('../test-support/server');
const { inspect } = require('../sync-storage');
const { validProject, validQuestions } = require('../public/project-schema');
const { parse } = require('../phone-notes');

test('구버전의 일정 생략과 직접 비우기를 구분하고 잘못된 새 날짜·시각은 저장하지 않는다', async t => {
  const { api, dataDir } = await startServer(t);
  const dates = { deadline: '2028-02-29', resultDate: '2028-03-04', interviewDate: '2028-03-06T14:30' };
  const input = { name: '일정 확인', questions: [{ content: '기존 글' }] };
  for (const field of ['resultDate', 'interviewDate']) {
    for (const value of [null, '2027-02-29', '2027-03-01T23:60', '2027-03-01T02:30:00']) {
      await assert.rejects(api('POST', '/projects', { ...input, [field]: value }), { status: 400 });
    }
  }
  assert.equal((await api('GET', '/projects')).length, 0);
  const p = await api('POST', '/projects', { ...input, ...dates });
  const route = '/projects/' + p.id, qid = p.questions[0].id;
  const history = route + '/history/' + qid, original = await api('GET', history);
  for (const field of ['resultDate', 'interviewDate']) {
    const _pasteRecords = [{ id: 'clip', qid, content: '붙여넣기 직전' }];
    await assert.rejects(api('PUT', route, { ...p, [field]: '잘못된 날짜', _pasteRecords }), { status: 400 });
  }
  assert.deepEqual(await api('GET', route), p);
  assert.deepEqual(await api('GET', history), original);
  const legacy = { ...p, memo: '구버전에서 수정' };
  for (const key of Object.keys(dates)) delete legacy[key];
  const saved = await api('PUT', route, legacy);
  for (const [key, date] of Object.entries(dates)) assert.equal(saved[key], date);
  const cleared = await api('PUT', route, { ...saved, resultDate: '', interviewDate: '' });
  assert.deepEqual([cleared.resultDate, cleared.interviewDate], ['', '']);
  // 잘못된 옛 값이 파일에 남았더라도 다른 부분은 계속 쓸 수 있다.
  const old = { ...cleared, interviewDate: '2027-02-29' };
  await fs.writeFile(path.join(dataDir, 'projects', p.id + '.json'), JSON.stringify(old));
  assert.equal((await api('PUT', route, { ...old, memo: '새 메모' })).interviewDate, old.interviewDate);
});

test('옛 제출본에 없던 발표일과 면접일은 본문을 복원해도 유지한다', async t => {
  const { api } = await startServer(t);
  const p = await api('POST', '/projects', { name: '구버전', questions: [{ content: '첫 원고' }] });
  const path = '/projects/' + p.id;
  const submitted = await api('PUT', path, { ...p, status: 'submitted' });
  const [old] = await api('GET', path + '/versions');
  const dates = { resultDate: '2028-03-04', interviewDate: '2028-03-06T14:30' };
  const next = await api('PUT', path, { ...submitted, ...dates, status: 'writing', questions: [] });
  const restored = await api('POST', path + '/versions/' + old.id + '/restore', { updatedAt: next.updatedAt });
  assert.equal(restored.questions[0].content, '첫 원고');
  assert.equal(restored.resultDate, dates.resultDate);
  assert.equal(restored.interviewDate, dates.interviewDate);
  assert.deepEqual(restored, await api('GET', path));
});

test('기기 연동 검사와 핸드폰 쪽지는 PC가 읽을 수 없는 문항을 함께 거른다', async t => {
  const { dataDir } = await startServer(t);
  const file = path.join(dataDir, 'projects', 'p.json');
  const note = { app: 'Jasoseorab', version: 1, kind: 'project.create', projectId: 'p', id: 'from-phone' };
  const old = { id: 'p', questions: [{ id: 'q1' }, { id: 'q2', content: null }] };
  await fs.writeFile(file, JSON.stringify(old));
  assert.equal((await inspect(dataDir)).summary.questions, 2);
  assert.ok(parse({ ...note, next: old }));
  for (const next of [
    { ...old, id: '다른번호' },
    { id: 'p', questions: [{ id: 'q1' }, { id: 'q1' }] },
    { id: 'p', questions: [{ id: 'q1', content: false }] },
    { id: 'p', questions: [{ id: '../q' }] },
  ]) {
    assert.equal(validProject(next, 'p'), false);
    assert.equal(parse({ ...note, next }), null);
    await fs.writeFile(file, JSON.stringify(next));
    await assert.rejects(inspect(dataDir), /지원서 형식/);
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), next);
  }
});

test('브라우저에서 공유 파일과 서버가 같은 문항 기준을 쓰고 개인 일정을 내보내지 않는다', async () => {
  const ctx = vm.createContext({ TextEncoder, URL });
  for (const name of ['deadline', 'project-schema', 'jasoseo-file']) {
    vm.runInContext(await fs.readFile(require.resolve('../public/' + name), 'utf8'), ctx);
  }
  const shared = vm.runInContext('JasoseoFile', ctx);
  const project = {
    name: '작성 중', url: 'https://example.org/', deadline: '2028-02-29',
    resultDate: '2028-03-04', interviewDate: '2028-03-06T14:30', questions: [{ content: '공유 답변' }],
  };
  const file = shared.pack(project, { answers: true, link: true });
  assert.equal(file.project.deadline, project.deadline);
  assert.equal(file.project.questions[0].content, '공유 답변');
  for (const key of ['resultDate', 'interviewDate']) {
    assert.ok(!Object.hasOwn(file.project, key));
    const bad = structuredClone(file);
    bad.project[key] = project[key];
    assert.throws(() => shared.parse(JSON.stringify(bad)), /지원 정보/);
  }
  assert.doesNotThrow(() => shared.checkLink(project.url));
  assert.throws(() => shared.checkLink('file:///local'), /링크/);
  file.project.questions[0].content = [];
  assert.equal(validQuestions(file.project.questions, { identified: false }), false);
  assert.throws(() => shared.parse(JSON.stringify(file)), /문항/);
});
