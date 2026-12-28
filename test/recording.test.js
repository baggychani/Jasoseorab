'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startServer } = require('../test-support/server');
const { createSession } = require('../public/compare');
const { moveComments } = require('../public/writing');

test('같은 길이로 연속 붙여넣기, 자동 저장 직전 원문, 중복 재전송, 비교 및 백업', async t => {
  const { api, url } = await startServer(t);
  const a = '첫 수업에서 질문했습니다.';
  const b = '첫 수업에서 답변했습니다.';
  const c = '첫 수업에서 소개했습니다.';
  const d = '첫 수업에서 설명했습니다.';
  const p = await api('POST', '/projects', { name: '예시', questions: [{ content: a }] });
  const path = '/projects/' + p.id;
  const qid = p.questions[0].id;
  p.questions[0].content = b;
  const mid = await api('PUT', path, p);
  const records = [{ qid, content: b, id: 'paste-1' }, { qid, content: c, id: 'paste-2' }];
  mid.questions[0].content = d;
  const saved = await api('PUT', path, { ...mid, _pasteRecords: records });
  assert.equal(saved._pasteRecords, undefined);
  assert.deepEqual(await api('GET', path), saved);
  await api('POST', path, { ...saved, _pasteRecords: records });
  const history = await api('GET', path + '/history/' + qid);
  assert.deepEqual(history.filter(x => x.type === 'paste').map(x => x.content), [c, b]);
  const session = createSession(history[0].content, saved.questions[0].content);
  assert.equal(session.apply(), c);
  assert.equal(session.undo(), d);

  const zip = await fetch(url + '/api/backup');
  assert.equal(zip.status, 200);
  assert.equal(zip.headers.get('content-type'), 'application/zip');
  const bytes = Buffer.from(await zip.arrayBuffer());
  assert.ok(bytes.includes(Buffer.from('data/history/' + p.id + '/' + qid + '.jsonl')));
  assert.ok(bytes.includes(Buffer.from(c)));
  assert.ok(!bytes.includes(Buffer.from('config.json')));
});

test('문항별로 본문이 완전히 같은 기록만 합치고, 저장 경로가 달라도 원문을 중복해서 쓰지 않는다', async t => {
  const { api, dataDir } = await startServer(t);
  const a = '첫 문장', b = '둘째 문장';
  const p = await api('POST', '/projects', { questions: [{ content: a }, { content: a }] });
  const [q, other] = p.questions;
  const route = '/projects/' + p.id;
  const history = route + '/history/' + q.id;
  await api('POST', history, { type: 'manual', content: b });
  for (const type of ['manual', 'auto', 'restore']) await api('POST', history, { type, content: a });
  const records = [{ qid: q.id, id: 'paste-1', content: a }, { qid: q.id, id: 'paste-2', content: b }];
  const saved = await api('PUT', route, { ...p, _pasteRecords: records });
  await api('POST', route, { ...saved, _pasteRecords: records });
  await Promise.all(['manual', 'manual', 'auto'].map(type => api('POST', history, { type, content: a + ' ' })));
  await api('POST', history, { type: 'manual', content: a + '\n' });
  const contents = [a, b, a + ' ', a + '\n'];
  const raw = await fs.readFile(path.join(dataDir, 'history', p.id, q.id + '.jsonl'), 'utf8');
  assert.deepEqual(raw.trim().split('\n').map(line => JSON.parse(line).content), contents);
  assert.deepEqual((await api('GET', history)).map(h => h.content), contents.toReversed());
  assert.deepEqual((await api('GET', route + '/history/' + other.id)).map(h => h.content), [a]);
});

test('자동 기록에 이름과 별표를 붙이고 재저장해도 시각·이름·별표·지원서 본문이 유지된다', async t => {
  const { api, url } = await startServer(t);
  const content = '검토용 답변';
  const p = await api('POST', '/projects', { questions: [{ content }] });
  const route = '/projects/' + p.id;
  const history = route + '/history/' + p.questions[0].id;
  const [original] = await api('GET', history);
  await api('POST', history, { type: 'manual', content, label: '첨삭 전' });
  const [named] = await api('GET', history);
  assert.equal(named.name, '첨삭 전');
  const item = history + '/' + named.id;
  await api('PUT', item, { starred: true });
  await api('POST', history, { type: 'manual', content, label: '' });
  const entries = await api('GET', history);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].t, named.t);
  assert.equal(entries[0].id, original.id);
  assert.equal(entries[0].name, '첨삭 전');
  assert.equal(entries[0].starred, true);
  for (const invalid of [{ name: 1 }, { name: '가'.repeat(101) }, { starred: 'false' }, { name: '변경', content: '다른 글' }]) {
    await assert.rejects(api('PUT', item, invalid), { status: 400 });
  }
  await assert.rejects(api('PUT', history + '/missing', { starred: true }), { status: 404 });
  assert.deepEqual(await api('GET', history), entries);
  await api('PUT', item, { name: '첫 초안' });
  const [renamed] = await api('GET', history);
  assert.equal(renamed.name, '첫 초안');
  assert.equal(renamed.starred, true);
  const backup = Buffer.from(await (await fetch(url + '/api/backup')).arrayBuffer());
  assert.ok(backup.includes(Buffer.from(`data/history/${p.id}/marks/${p.questions[0].id}.json`)));
  assert.ok(backup.includes(Buffer.from('첫 초안')));
  await api('PUT', item, { name: '', starred: false });
  const [cleared] = await api('GET', history);
  assert.equal(cleared.name, '');
  assert.equal(cleared.starred, false);
  assert.equal(cleared.content, content);
  assert.equal(cleared.t, named.t);
  assert.deepEqual(await api('GET', route), p);
});

test('예전 중복 기록은 원본을 그대로 두고 수동으로 붙였던 이름을 유지한다', async t => {
  const { api, dataDir } = await startServer(t);
  const content = '같은 본문';
  const p = await api('POST', '/projects', { questions: [{ content }] });
  const qid = p.questions[0].id;
  const file = path.join(dataDir, 'history', p.id, qid + '.jsonl');
  const history = '/projects/' + p.id + '/history/' + qid;
  const rows = [
    { id: 'one', t: 1, type: 'manual', label: '제출 직전', content },
    { id: 'two', t: 2, type: 'auto', label: '', content: '다른 본문' },
    { id: 'three', t: 3, type: 'manual', label: '', content },
  ];
  const raw = rows.map(h => JSON.stringify(h) + '\n').join('');
  await fs.writeFile(file, raw);
  const entries = await api('GET', history);
  assert.deepEqual(entries.map(h => h.content), [content, '다른 본문']);
  assert.equal(entries[0].name, '제출 직전');
  await api('PUT', history + '/' + entries[0].id, { name: '', starred: true });
  await api('POST', history, { type: 'manual', content });
  const [updated] = await api('GET', history);
  assert.equal(updated.name, '');
  assert.equal(updated.starred, true);
  assert.equal(await fs.readFile(file, 'utf8'), raw);
});

test('ID 없는 옛 기록과 끊긴 줄 뒤에도 새 글을 보관하며 기존 별표와 보호 사유를 보존한다', async t => {
  const { api, dataDir } = await startServer(t);
  const p = await api('POST', '/projects', { questions: [{ content: '처음' }] });
  const qid = p.questions[0].id;
  const history = `/projects/${p.id}/history/${qid}`;
  const file = path.join(dataDir, 'history', p.id, qid + '.jsonl');
  await fs.writeFile(file, '{"content":"원고"}\n{"id":"끊긴');
  const [old] = await api('GET', history);
  await api('PUT', history + '/' + old.id, { starred: true });
  await api('POST', history, { type: 'restore', content: '다음 글', label: '복원 직전 상태' });
  const [next] = await api('GET', history);
  await api('PUT', history + '/' + next.id, { name: '최종 후보' });
  const entries = await api('GET', history);
  assert.deepEqual(entries.map(h => h.content), ['다음 글', '원고']);
  assert.equal(entries[0].label, '복원 직전 상태');
  assert.equal(entries[0].name, '최종 후보');
  assert.equal(entries[1].starred, true);
});

test('잘못된 붙여넣기 기록은 본문을 덮어쓰기 전에 거부한다', async t => {
  const { api } = await startServer(t);
  const p = await api('POST', '/projects', { name: '예시', questions: [{ content: '기존 답변' }] });
  const path = '/projects/' + p.id;
  await assert.rejects(api('PUT', path, { ...p, questions: [], _pasteRecords: [{}] }), { status: 400 });
  assert.deepEqual(await api('GET', path), p);
});

test('이전 버전의 창도 첨삭을 지우지 않고, 명시적으로 빈 메모를 저장하면 삭제된다', async t => {
  const { api } = await startServer(t);
  const original = { start: 0, quote: '참여', text: '바로 이 부분' };
  const p = await api('POST', '/projects', { name: '예시', questions: [{ content: '참여 활동', comments: [original] }] });
  const route = '/projects/' + p.id;
  delete p.questions[0].comments;
  p.questions[0].content = '수업 참여 활동';
  const saved = await api('PUT', route, p);
  assert.deepEqual(saved.questions[0].comments, [{ ...original, start: 3 }]);
  delete saved.questions[0].comments;
  saved.questions[0].content = '수업 참 활동';
  const edited = await api('PUT', route, saved);
  assert.deepEqual(edited.questions[0].comments, [{ ...original, start: 3, quote: '참', originalQuote: '참여' }]);
  assert.deepEqual(await api('GET', route), edited);
  edited.questions[0].comments = [];
  assert.deepEqual((await api('PUT', route, edited)).questions[0].comments, []);
});

test('구버전에서 메모 서식을 생략해도 보존하되 평문 변경과 명시적 초기화는 존중한다', async t => {
  const { api } = await startServer(t);
  const memo = '경험 정리';
  const memoRich = { version: 1, lines: [{ level: 0, soft: false, runs: [[memo, 1]] }] };
  const p = await api('POST', '/projects', { name: '가상 지원서', memo, memoRich, questions: [{ memo, memoRich }] });
  const route = '/projects/' + p.id;
  delete p.memoRich;
  delete p.questions[0].memoRich;
  const saved = await api('PUT', route, p);
  assert.deepEqual(saved.memoRich, memoRich);
  assert.deepEqual(saved.questions[0].memoRich, memoRich);
  saved.memoRich = null;
  saved.questions[0].memo = '새 내용';
  delete saved.questions[0].memoRich;
  const edited = await api('PUT', route, saved);
  assert.equal(edited.memoRich, null);
  assert.equal(edited.questions[0].memoRich, undefined);
});

test('전체 붙여넣기는 유일한 인용문만 따라가고 중복 인용문은 임의 선택하지 않는다', () => {
  const q = { content: '교실에서 사진을 골랐다.', comments: [{ start: 5, quote: '사진' }] };
  moveComments(q, '함께 사진을 봤다.', { start: 0, end: q.content.length });
  assert.equal(q.comments[0].start, 3);
  q.content = '함께 사진을 봤다.';
  moveComments(q, '사진 한 장과 사진 두 장', { start: 0, end: q.content.length });
  assert.equal(q.comments[0].start, -1);
});

test('첨삭 인용문 앞의 이모지 입력, 뒤쪽 편집과 인용문 삭제를 구분한다', () => {
  const q = { content: '첫 수업.\n두 번째 수업.', comments: [{ start: 2, quote: '수업', text: '사례 추가' }] };
  for (const [next, start] of [['📌첫 수업.\n두 번째 수업.', 4], ['📌첫 수업.\n두 번째 수업!', 4], ['📌첫 활동.\n두 번째 수업!', -1]]) {
    moveComments(q, next);
    q.content = next;
    assert.equal(q.comments[0].start, start);
    assert.equal(q.comments[0].quote, '수업');
  }
});
