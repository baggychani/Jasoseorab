'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { createBackup } = require('../backup');
const { inspectBackup, readBackupProject, restoreProject, extractBackup } = require('../backup-inspect');
const { createProjectStore, versionId } = require('../project-store');

async function setup(t) {
  const prefix = path.join(os.tmpdir(), 'jasoseorab-inspect-');
  const home = await fs.mkdtemp(prefix);
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(home)), path.resolve(os.tmpdir()));
    assert.ok(home.startsWith(prefix));
    await fs.rm(home, { recursive: true, force: true });
  });
  const backup = path.join(home, 'backup'), root = path.join(home, 'current');
  await fs.mkdir(backup);
  await fs.mkdir(root);
  async function put(dir, name, data) {
    const dest = path.join(dir, name);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
  }
  async function zip() {
    const output = await createBackup(backup);
    t.after(output.dispose);
    return output.path;
  }
  return { home, root, backup, put, zip };
}

const project = (id, content = '가상 내용') => ({
  id, name: '시험 지원서 ' + id, role: '분야', memo: '비공개 메모',
  questions: [{ id: 'q', title: '강점', prompt: '소개해 주세요.', content }],
});

test('전체 백업의 생성 시각·개수와 내용 차이를 비교하고 요청한 지원서의 문항과 본문만 읽는다', async t => {
  const { backup, root, put, zip } = await setup(t);
  const dates = { status: 'hold', deadline: '2027-01-01', resultDate: '2027-01-02', interviewDate: '2027-01-04T11:30' };
  await put(backup, 'projects/p.json', { ...project('p'), ...dates });
  await put(backup, 'projects/a.json', project('a'));
  await put(root, 'projects/p.json', { ...project('p', '새 내용'), name: '현재 이름' });
  await put(root, 'projects/b.json', project('b'));
  await put(backup, 'materials.json', [{ id: 'old', title: '삭제된 소재' }, { id: 'kept', notes: '제목\n그 다음' }]);
  await put(root, 'materials.json', [{ notes: '제목\n그 다음', updatedAt: 42, id: 'kept' }]);
  await put(backup, 'specs.json', [{ id: 's', name: '가상 자격증', grade: '2' }]);
  await put(root, 'specs.json', [{ id: 's', name: '가상 자격증', grade: '1' }]);
  await put(backup, 'files/p/한국어 지원.pdf', Buffer.alloc(1048588, 1));
  await put(root, 'files/p/한국어 지원.pdf', Buffer.alloc(1048588, 2));
  await put(backup, 'files/spec_s/증명.tmp', '첨부');
  await put(root, 'files/spec_s/증명.tmp', '첨부');
  await put(backup, 'trash/files/지운 파일.txt', '휴지통');
  const now = Date.now(), file = await zip();
  const report = await inspectBackup(file, root);
  assert.ok(report.createdAt >= now - 2000 && report.createdAt <= Date.now());
  assert.equal(report.digest, createHash('sha256').update(await fs.readFile(file)).digest('hex'));
  assert.deepEqual(report.counts, { projects: 2, materials: 2, specs: 1, files: 2 });
  const state = kind => Object.fromEntries(report.changes[kind].map(x => [x.id, x.state]));
  assert.deepEqual(state('projects'), { a: 'backupOnly', b: 'currentOnly', p: 'changed' });
  assert.deepEqual(state('materials'), { old: 'backupOnly', kept: 'same' });
  assert.deepEqual(state('specs'), { s: 'changed' });
  assert.deepEqual(state('files'), { 'p/한국어 지원.pdf': 'changed', 'spec_s/증명.tmp': 'same' });
  const p = report.changes.projects.find(x => x.id === 'p');
  assert.equal(p.questionCount, 1);
  assert.equal(p.fileCount, 1);
  assert.equal(p.currentName, '현재 이름');
  assert.equal(report.changes.files.find(x => x.id.includes('spec_s')).ownerName, '가상 자격증');
  assert.doesNotMatch(JSON.stringify(report), /비공개 메모|가상 내용/);
  const preview = await readBackupProject(file, 'p', report.digest);
  assert.deepEqual(preview, { name: '시험 지원서 p', role: '분야', ...dates, questions: [
    { id: 'q', title: '강점', prompt: '소개해 주세요.', content: '가상 내용' },
  ] });
  await assert.rejects(readBackupProject(file, '../p', report.digest), { status: 404 });
});

test('이름이 자소설이던 시기의 전체 백업도 같은 방식으로 검사한다', async t => {
  const { root, backup, put, zip } = await setup(t);
  await put(backup, 'projects/p.json', project('p'));
  const file = await zip(), bytes = await fs.readFile(file);
  const start = 30 + bytes.readUInt16LE(26), end = start + bytes.readUInt32LE(18);
  const guide = bytes.subarray(start, end);
  guide.fill(32);
  guide.write('\uFEFF자소설 전체 백업 복구 안내\r\n');
  const crc = require('node:zlib').crc32(guide);
  bytes.writeUInt32LE(crc, 14);
  bytes.writeUInt32LE(crc, bytes.readUInt32LE(bytes.length - 6) + 16);
  await fs.writeFile(file, bytes);
  const info = await inspectBackup(file, root);
  assert.equal(info.counts.projects, 1);
  const copy = await restoreProject(file, root, 'p', info.digest);
  assert.equal(copy.project.questions[0].content, '가상 내용');
});

test('자료가 비어 있거나 구버전 백업에 목록과 폴더가 없어도 비교한다', async t => {
  const { backup, root, put, zip } = await setup(t);
  const empty = await inspectBackup(await zip(), root);
  assert.deepEqual(empty.counts, { projects: 0, materials: 0, specs: 0, files: 0 });
  await put(backup, 'projects/old.json', { id: 'old', questions: [{ id: 'q' }] });
  await put(root, 'projects/old.json', '읽을 수 없는 원본');
  const file = await zip(), report = await inspectBackup(file, root);
  assert.equal(report.changes.projects[0].state, 'changed');
  const { project: copy } = await restoreProject(file, root, 'old', report.digest);
  assert.notEqual(copy.id, 'old');
  assert.equal(await fs.readFile(path.join(root, 'projects/old.json'), 'utf8'), '읽을 수 없는 원본');
});

test('새 지원서로 복구해 메모·첨삭·문항 기록·별표·제출본과 첨부를 보존하고 다른 소재와의 연결은 끊는다', async t => {
  const { backup, root, put, zip } = await setup(t);
  const p = { ...project('p'), status: 'submitted', archivedAt: 123, url: 'https://example.com/jobs' };
  const q = p.questions[0];
  q.materialIds = ['a', 'b', 'c', 'd'];
  q.comments = [{ id: 'note1', start: 0, quote: '가상', text: '수정' }];
  q.memo = '문항 메모';
  await put(backup, 'projects/p.json', p);
  await put(backup, 'projects/notSelected.json', project('notSelected'));
  await put(root, 'projects/p.json', project('p', '현재 원본'));
  const rows = ['a', 'b', 'c', 'd'].map(id => ({ id, title: id }));
  await put(backup, 'materials.json', rows);
  await put(root, 'materials.json', [rows[0], { id: 'b', title: '다른 소재' }, rows[3]]);
  await put(backup, 'files/mat_d/사진.png', '옛 사진');
  await put(root, 'files/mat_d/사진.png', '새 사진');
  const attachment = Buffer.alloc(700111, 0x34);
  await put(backup, 'files/p/문서.pdf', attachment);
  await put(root, 'files/p/문서.pdf', '기존 문서');
  await put(backup, 'history/p/q.jsonl', JSON.stringify({ content: '구버전', t: 1 }) + '\n' +
    JSON.stringify({ id: 'v1', content: '가'.repeat(190000), t: 2, type: 'manual' }));
  await put(backup, 'history/p/marks/q.json', { v1: { name: '보존', starred: true } });
  const version = { id: versionId('submitted', p), type: 'submitted', t: 1234, label: '제출 완료', project: p };
  await put(backup, 'history/p/versions/' + version.id + '.json', version);
  const file = await zip(), report = await inspectBackup(file, root);
  const { project: restored, fileCount, unlinked } = await restoreProject(file, root, 'p', report.digest);
  const dirs = Object.fromEntries(['projects', 'history', 'files'].map(k => [k, path.join(root, k)]));
  const store = createProjectStore({ dirs, log() {} });
  assert.notEqual(restored.id, p.id);
  assert.equal(restored.name, p.name + ' (복구)');
  assert.equal(restored.archivedAt, null);
  assert.equal(restored.memo, p.memo);
  assert.equal(restored.url, p.url);
  assert.deepEqual(restored.questions[0], { ...q, materialIds: ['a'] });
  assert.equal(fileCount, 1);
  assert.equal(unlinked, 3);
  assert.deepEqual(await store.readProject(restored.id), restored);
  assert.deepEqual(await store.readProject('p'), project('p', '현재 원본'));
  assert.equal(await store.readProject('notSelected'), null);
  assert.equal(await fs.readFile(path.join(dirs.files, 'p/문서.pdf'), 'utf8'), '기존 문서');
  assert.deepEqual(await fs.readFile(path.join(dirs.files, restored.id, '문서.pdf')), attachment);
  const [newest, oldest] = await store.listHistory(restored.id, 'q');
  assert.equal(newest.name, '보존');
  assert.equal(newest.starred, true);
  assert.equal(newest.content.length, 190000);
  assert.equal(oldest.content, '구버전');
  const [meta] = await store.listProjectVersions(restored.id);
  assert.notEqual(meta.id, version.id);
  const saved = await store.readProjectVersion(restored.id, meta.id);
  assert.equal(saved.project.id, restored.id);
  assert.deepEqual(saved.project.questions[0].materialIds, ['a']);
});

test('압축을 별도 폴더에 풀면 매번 새 사본을 만들며 다른 ZIP에 이전 검사 결과를 쓸 수 없다', async t => {
  const { home, backup, root, put, zip } = await setup(t);
  await put(backup, 'projects/p.json', project('p'));
  await put(backup, 'trash/files/대상.tmp', '지운 내용');
  const file = await zip(), { digest } = await inspectBackup(file, root);
  await put(backup, 'projects/p.json', project('p', '바뀐 답변'));
  const other = await zip();
  await assert.rejects(extractBackup(other, home, digest), { status: 409 });
  await assert.rejects(readBackupProject(other, 'p', digest), { status: 409 });
  await assert.rejects(restoreProject(other, root, 'p', digest), { status: 409 });
  await assert.rejects(restoreProject(file, root, 'p', null), { status: 409 });
  const a = await extractBackup(file, home, digest), b = await extractBackup(file, home, digest);
  assert.notEqual(a.path, b.path);
  assert.equal(path.dirname(a.path), home);
  assert.equal(await fs.readFile(path.join(a.path, 'data/trash/files/대상.tmp'), 'utf8'), '지운 내용');
  assert.deepEqual(await fs.readdir(root), []);
});

test('손상·중복·경로 이탈·Windows 예약 이름·로컬 헤더 불일치가 있는 ZIP을 거부한다', async t => {
  const { home, backup, root, put, zip } = await setup(t);
  await put(backup, 'files/p/abc.txt', 'check-me');
  await put(backup, 'files/p/def.txt', 'other');
  const bytes = await fs.readFile(await zip());
  async function rejected(data) {
    const name = path.join(home, 'bad.zip');
    await fs.writeFile(name, data);
    await assert.rejects(inspectBackup(name, root), { status: 422 });
  }
  await rejected(bytes.subarray(0, -1));
  await rejected(Buffer.from('not a ZIP'));
  const crc = Buffer.from(bytes);
  crc[crc.indexOf('check-me')] ^= 1;
  await rejected(crc);
  const local = Buffer.from(bytes);
  local[local.indexOf('abc.txt')] ^= 1;
  await rejected(local);
  for (const replacement of ['DEF.txt', '../.txt', 'CON.txt', 'abc:txt', 'a\\b.txt']) {
    const changed = Buffer.from(bytes);
    for (const index of [bytes.indexOf('abc.txt'), bytes.lastIndexOf('abc.txt')]) changed.write(replacement, index);
    await rejected(changed);
  }
  assert.deepEqual(await fs.readdir(root), []);
});

test('식별자·자료 목록을 검사하고 실행 가능한 URL은 복구한 사본에 넣지 않는다', async t => {
  const { backup, root, put, zip } = await setup(t);
  const p = project('p');
  p.questions[0].comments = [{ id: '"><script>', text: '메모' }];
  await put(backup, 'projects/p.json', p);
  await assert.rejects(inspectBackup(await zip(), root), { status: 422 });
  await put(backup, 'projects/p.json', { ...project('p'), url: 'javascript:alert(1)' });
  await put(backup, 'materials.json', [{ id: 'dup' }, { id: 'dup' }]);
  await assert.rejects(inspectBackup(await zip(), root), { status: 422 });
  await put(backup, 'materials.json', []);
  const file = await zip(), { digest } = await inspectBackup(file, root);
  const result = await restoreProject(file, root, 'p', digest);
  assert.equal(result.project.url, '');
  assert.equal(result.urlRemoved, true);
});

test('보관본 검증 실패 시 새 첨부와 기록을 모두 정리하고 원본을 유지한다', async t => {
  const { backup, root, put, zip } = await setup(t);
  await put(root, 'projects/p.json', project('p', '원본'));
  await put(backup, 'projects/p.json', project('p'));
  await put(backup, 'files/p/복구.pdf', '내용');
  await put(backup, 'history/p/versions/v.json', { id: 'v', type: 'submitted', project: project('p') });
  const file = await zip(), { digest } = await inspectBackup(file, root);
  await assert.rejects(restoreProject(file, root, 'p', digest), { status: 422 });
  assert.deepEqual(await fs.readdir(path.join(root, 'projects')), ['p.json']);
  assert.deepEqual(await fs.readdir(path.join(root, 'files')), []);
  assert.deepEqual(await fs.readdir(path.join(root, 'history')), []);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'projects/p.json'), 'utf8')), project('p', '원본'));
});

test('현재 첨부와 기록 경로에 연결된 다른 폴더를 읽거나 복구 대상으로 쓰지 않는다', async t => {
  const { backup, home, root, put, zip } = await setup(t);
  await put(backup, 'projects/p.json', project('p'));
  await put(backup, 'files/p/첨부.txt', '가상 첨부');
  const file = await zip(), { digest } = await inspectBackup(file, root);
  const outside = path.join(home, 'outside');
  await fs.mkdir(outside);
  try {
    await fs.symlink(outside, path.join(root, 'files'), 'junction');
    await fs.symlink(outside, path.join(root, 'history'), 'junction');
  } catch (e) {
    if (e.code === 'EPERM') return t.skip('링크 생성 권한이 없습니다.');
    throw e;
  }
  await assert.rejects(inspectBackup(file, root), { status: 409 });
  await assert.rejects(restoreProject(file, root, 'p', digest), { status: 409 });
  assert.deepEqual(await fs.readdir(outside), []);
});
