'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startServer } = require('../test-support/server');
const storage = require('../sync-storage');

test('폴더를 바꾼 다른 창의 오래된 목록 요청은 강제 저장·종료 저장에서도 거부한다', async t => {
  const { api, dataDir, preview, connect } = await fixture(t);
  const connection = await connect(await preview());
  assert.ok(connection.folderId);
  for (const list of ['/materials', '/specs']) {
    const state = await api('GET', list + '/state');
    assert.equal(state.folderId, connection.folderId);
    assert.equal(state.dataDir, connection.dir);
    for (const method of ['PUT', 'POST']) {
      for (const wrong of [{ dataDir }, { dataDir: state.dataDir, folderId: 'other' }]) {
        await assert.rejects(api(method, list + '?force=1', { ...wrong, list: [{ id: 'wrong' }], base: '' }), { status: 409 });
      }
    }
    assert.deepEqual(await api('GET', list), []);
  }
});

test('150자 중복 이름과 옛 버전의 긴 이름은 내려받기·삭제·휴지통 복구가 된다', async t => {
  const { api, dataDir, url } = await startServer(t);
  const project = await api('POST', '/projects', { name: '지원서', questions: [] });
  const route = '/projects/' + project.id + '/files';
  const name = '가'.repeat(146) + '.txt';
  const upload = async body => {
    const res = await fetch(url + '/api' + route + '?name=' + encodeURIComponent(name), { method: 'POST', body });
    assert.ok(res.ok);
    return (await res.json()).name;
  };
  assert.equal(await upload('원본'), name);
  const second = await upload('두 번째');
  assert.equal(second.length, 150);
  assert.ok(second.endsWith(' (2).txt'));
  const legacy = '가'.repeat(146) + ' (2).txt';
  await fs.writeFile(path.join(dataDir, 'files', project.id, legacy), '기존 첨부');
  for (const [file, text] of [[second, '두 번째'], [legacy, '기존 첨부']]) {
    const item = route + '/' + encodeURIComponent(file);
    assert.equal(await (await fetch(url + '/api' + item)).text(), text);
    await api('DELETE', item);
    const trash = (await api('GET', '/trash')).files.find(f => f.name === file);
    assert.ok(trash);
    assert.equal(await (await fetch(url + '/api/trash/files/' + encodeURIComponent(trash.key))).text(), text);
    await api('POST', '/trash/restore', { kind: 'file', key: trash.key });
  }
  const names = await api('GET', route);
  assert.equal(names.length, 3);
  assert.ok(names.every(file => file.name.length <= 150));
});

async function fixture(t) {
  const { api, dataDir, url } = await startServer(t);
  const drive = path.join(path.dirname(dataDir), 'Drive');
  await fs.mkdir(drive);
  const target = path.join(drive, 'Jasoseorab');
  const preview = () => api('POST', '/sync/preview', { path: drive });
  const connect = (pv, use = 'here', overwrite = false) =>
    api('POST', '/sync/connect', { path: drive, preview: pv.preview, use, overwrite });
  const disconnect = () => api('POST', '/sync/disconnect', {});
  return { api, dataDir, url, drive, target, preview, connect, disconnect };
}

test('일반 projects는 보존하고 전용 폴더만 연결한다. 낯선 파일·변경된 미리보기·잘못된 방향은 거부한다', async t => {
  const { api, drive, target, preview, connect, disconnect } = await fixture(t);
  const ordinary = path.join(drive, 'projects');
  await fs.mkdir(ordinary);
  await fs.writeFile(path.join(ordinary, 'work.txt'), '외부 작업');
  const pv = await preview();
  assert.equal(path.relative(pv.target, target), '');
  await assert.rejects(connect(pv, 'there'), { status: 409 });
  await fs.mkdir(path.join(target, 'projects'), { recursive: true });
  const unrelated = path.join(target, 'projects', 'README.txt');
  await fs.writeFile(unrelated, '외부 자료');
  await assert.rejects(connect(pv), { status: 409 });
  assert.equal(await fs.readFile(unrelated, 'utf8'), '외부 자료');
  await fs.rename(target, path.join(drive, 'other'));
  await api('POST', '/projects', { name: '지원서', questions: [{ content: '초안' }] });
  await assert.rejects(connect(pv), { status: 409 });
  await connect(await preview());
  assert.equal(await fs.readFile(path.join(ordinary, 'work.txt'), 'utf8'), '외부 작업');
  assert.equal(JSON.parse(await fs.readFile(path.join(target, storage.MARKER))).app, 'Jasoseorab');
  await disconnect();
  const existing = await preview();
  await assert.rejects(connect(existing), { status: 409 });
  await fs.rename(path.join(target, 'projects'), path.join(drive, 'moved'));
  await assert.rejects(connect(existing, 'there'), { status: 409 });
  assert.equal((await api('GET', '/projects')).length, 1);
});

test('기존 폴더의 소재만 있어도 보호하며, 사용 중·동기화 중·손상된 잠금은 연결과 해제에서 우회하지 않는다', async t => {
  const { api, target, preview, connect, disconnect } = await fixture(t);
  await api('PUT', '/materials', { list: [{ id: 'm' }], base: '' });
  await connect(await preview());
  await disconnect();
  const pv = await preview();
  assert.equal(pv.there.projects, 0);
  assert.equal(pv.there.materials, 1);
  assert.equal(pv.there.hasData, true);
  const file = path.join(target, storage.LOCK);
  const foreign = JSON.stringify({ id: 'other', name: '동료', held: true, at: Date.now() });
  const previous = await fs.readFile(file);
  const delayed = JSON.stringify({ ...JSON.parse(previous), id: 'other', filesHash: 'still-downloading' });
  for (const lock of [foreign, delayed, JSON.stringify({ id: 'other', at: Date.now(), held: false, hash: 'not-ready' }), '{']) {
    await fs.writeFile(file, lock);
    for (const use of ['here', 'there']) {
      await assert.rejects(connect(pv, use, true), e => e.status === (lock === '{' ? 409 : 423));
      assert.equal(await fs.readFile(file, 'utf8'), lock);
    }
  }
  await fs.writeFile(file, previous);
  await connect(pv, 'there');
  await fs.writeFile(file, foreign);
  await assert.rejects(disconnect(), { status: 423 });
  assert.equal(await fs.readFile(file, 'utf8'), foreign);
  assert.equal((await api('GET', '/info')).sync.on, true);
});

test('첨부 열거·복사 실패 시 이전 본문과 첨부를 보존하고 불완전한 사본으로 연결 해제하지 않는다', async t => {
  const { api, dataDir, target, preview, connect, disconnect } = await fixture(t);
  const project = await api('POST', '/projects', { name: '첫 버전', questions: [] });
  const folder = path.join(dataDir, 'files', project.id);
  const attachment = path.join(folder, 'a.txt');
  await fs.mkdir(folder);
  await fs.writeFile(attachment, '기존 첨부');
  await connect(await preview());
  await api('PUT', '/projects/' + project.id, { ...project, name: '다음 버전' });
  const oldName = async () => JSON.parse(await fs.readFile(path.join(dataDir, 'projects', project.id + '.json'))).name;
  const source = await storage.inspect(target);
  const fail = () => { throw Object.assign(new Error('읽기 실패'), { code: 'EIO' }); };
  for (const method of ['readdir', 'copyFile']) {
    const original = fs[method];
    const mocked = t.mock.method(fs, method, (p, ...args) => String(p).includes(path.join(target, 'files')) ? fail() : original(p, ...args));
    try { await assert.rejects(storage.mirror(source, dataDir, () => {}), /읽기 실패/); }
    finally { mocked.mock.restore(); }
    assert.equal(await oldName(), '첫 버전');
    assert.equal(await fs.readFile(attachment, 'utf8'), '기존 첨부');
  }
  const files = path.join(target, 'files');
  const moved = path.join(path.dirname(target), 'moved');
  await fs.rename(files, moved);
  await assert.rejects(disconnect(), { status: 409 });
  assert.equal((await api('GET', '/info')).sync.on, true);
  assert.equal(await oldName(), '첫 버전');
  await fs.rename(moved, files);
  await disconnect();
  assert.equal(await oldName(), '다음 버전');
  assert.equal(await fs.readFile(attachment, 'utf8'), '기존 첨부');
});

test('연결 설정 저장 실패 시 로컬과 전용 폴더 양쪽을 복구하고 명시한 덮어쓰기만 진행한다', async t => {
  const { api, dataDir, target, preview, connect, disconnect } = await fixture(t);
  const p = await api('POST', '/projects', { name: '드라이브 저장본', questions: [] });
  await connect(await preview());
  await disconnect();
  await api('PUT', '/projects/' + p.id, { ...p, name: '수정된 로컬본' });
  const name = async root => JSON.parse(await fs.readFile(path.join(root, 'projects', p.id + '.json'))).name;
  const obstacle = path.join(path.dirname(dataDir), 'config.json.tmp');
  await fs.mkdir(obstacle);
  for (const use of ['here', 'there']) {
    await assert.rejects(connect(await preview(), use, true));
    assert.equal(await name(dataDir), '수정된 로컬본');
    assert.equal(await name(target), '드라이브 저장본');
    assert.equal((await api('GET', '/info')).sync.on, false);
  }
  await fs.rmdir(obstacle);
  await connect(await preview(), 'here', true);
  assert.equal(await name(target), '수정된 로컬본');
});

test('구형 폴더에서 가져오다 실패하면 새로 만든 식별자와 잠금을 되돌려 다시 연결할 수 있다', async t => {
  const { dataDir, target, preview, connect } = await fixture(t);
  for (const d of ['projects', 'history', 'backups']) await fs.mkdir(path.join(target, d), { recursive: true });
  const project = JSON.stringify({ id: 'p', questions: [] });
  const file = path.join(target, 'projects', 'p.json');
  await fs.writeFile(file, project);
  const obstacle = path.join(path.dirname(dataDir), 'config.json.tmp');
  await fs.mkdir(obstacle);
  await assert.rejects(connect(await preview(), 'there'));
  for (const name of [storage.MARKER, storage.LOCK]) await assert.rejects(fs.stat(path.join(target, name)), { code: 'ENOENT' });
  assert.equal(await fs.readFile(file, 'utf8'), project);
  await fs.rmdir(obstacle);
  assert.ok((await connect(await preview(), 'there')).folderId);
  assert.equal(await fs.readFile(path.join(dataDir, 'projects', 'p.json'), 'utf8'), project);
});

test('목록은 파일과 같은 버전을 반환하고 이전 버전과 잘못된 배열을 거부한다', async t => {
  const { api, dataDir } = await startServer(t);
  for (const kind of ['materials', 'specs']) {
    const route = '/' + kind;
    const list = [{ id: 'a', name: '새 자료' }];
    const saved = await api('PUT', route, { list, base: '' });
    const state = await api('GET', route + '/state');
    assert.equal(saved.version, state.version);
    assert.deepEqual(state.list, list);
    await assert.rejects(api('PUT', route, []), { status: 409 });
    await assert.rejects(api('PUT', route, { list: [], base: '' }), e =>
      e.status === 409 && e.data.version === saved.version && e.data.server[0].name === '새 자료');
    const file = path.join(dataDir, kind + '.json');
    await fs.writeFile(file, '{}');
    await assert.rejects(api('PUT', route, { list: [], base: saved.version }), { status: 409 });
    assert.equal(await fs.readFile(file, 'utf8'), '{}');
  }
});

test('손상된 지원서는 원본 보관과 대조에 성공한 경우에만 교체한다', async t => {
  const { api, dataDir } = await startServer(t);
  const p = await api('POST', '/projects', { name: '수정', questions: [] });
  const file = path.join(dataDir, 'projects', p.id + '.json');
  const trash = path.join(dataDir, 'trash');
  const broken = Buffer.from([123, 34, 88, 255]);
  await fs.writeFile(file, broken);
  await fs.rename(trash, trash + '-original');
  await fs.writeFile(trash, '대체 파일');
  await assert.rejects(api('PUT', '/projects/' + p.id, p), { status: 409 });
  assert.deepEqual(await fs.readFile(file), broken);
  await fs.unlink(trash);
  await fs.rename(trash + '-original', trash);
  await api('PUT', '/projects/' + p.id, p);
  const [backup] = (await fs.readdir(trash)).filter(x => x.startsWith('broken-project-'));
  assert.deepEqual(await fs.readFile(path.join(trash, backup)), broken);
  assert.equal(JSON.parse(await fs.readFile(file)).id, p.id);
});

test('폴더 이름을 바꾼 뒤 예전 경로로 열린 창의 목록 저장도 같은 폴더면 받는다', async t => {
  const { api, target, drive, dataDir } = await fixture(t);
  const old = path.join(drive, '자소서데이터');
  await fs.mkdir(old);
  await api('POST', '/projects', { name: '회사' });
  const pv = await api('POST', '/sync/preview', { path: drive });
  assert.equal(pv.target, old);
  const { folderId } = await api('POST', '/sync/connect', { path: drive, preview: pv.preview, use: 'here' });
  assert.equal((await api('POST', '/sync/rename-folder', {})).dir, target);
  assert.deepEqual(await fs.readdir(drive), ['Jasoseorab']);
  const { version } = await api('GET', '/materials/state');
  const save = extra => api('PUT', '/materials', { base: version, list: [{ id: 'm', title: '소재' }], dataDir: old, ...extra });
  await assert.rejects(save({}), { status: 409 });
  await assert.rejects(save({ folderId: 'other' }), { status: 409 });
  await save({ folderId });
  assert.equal(JSON.parse(await fs.readFile(path.join(target, 'materials.json')))[0].title, '소재');
  assert.equal(JSON.parse(await fs.readFile(path.join(path.dirname(dataDir), 'config.json'))).dataDir, target);
});

test('한 번에 읽은 지원서와 오류 목록에서 형식 오류를 격리하고 이전 조회도 유지한다', async t => {
  const { api, dataDir } = await startServer(t);
  const dir = path.join(dataDir, 'projects');
  const write = (name, content) => fs.writeFile(path.join(dir, name + '.json'), content);
  const good = [{ id: 'new', updatedAt: 20, questions: [] }, { id: 'old', updatedAt: 10, questions: [{ id: 'q' }] }];
  for (const p of good) await write(p.id, JSON.stringify(p));
  await write('old (1)', '충돌 사본은 검사하지 않음');
  await write('truncated', '{');
  await write('empty', 'null');
  await write('mismatch', JSON.stringify(good[0]));
  await write('wrong', JSON.stringify({ id: 'wrong', questions: [null] }));
  await write('repeated', JSON.stringify({ id: 'repeated', questions: [{ id: 'q' }, { id: 'q' }] }));
  const { projects, info } = await api('GET', '/projects?state=1');
  assert.deepEqual(projects, good);
  assert.equal(info.dataDir, dataDir);
  assert.deepEqual(info.broken.toSorted(), ['empty', 'mismatch', 'repeated', 'truncated', 'wrong'].map(k => 'projects/' + k + '.json'));
  assert.deepEqual(await api('GET', '/projects'), projects);
  assert.deepEqual((await api('GET', '/info')).broken, info.broken);
  await write('wrong', JSON.stringify({ id: 'wrong', questions: [] }));
  const next = await api('GET', '/projects?state=1');
  assert.equal(next.projects.length, 3);
  assert.ok(!next.info.broken.includes('projects/wrong.json'));
});

test('잘못된 문항 목록을 빈 목록으로 덮어쓰지 않고 본문과 기록을 유지한다', async t => {
  const { api } = await startServer(t);
  const p = await api('POST', '/projects', { name: '목록 보호', questions: [{ content: '원래 본문' }] });
  const route = '/projects/' + p.id, q = p.questions[0], history = route + '/history/' + q.id;
  const records = await api('GET', history);
  for (const questions of [undefined, null, {}, [null], [q, q], [{ id: q.id, content: {} }]]) {
    await assert.rejects(api('PUT', route, { ...p, questions, _pasteRecords: [{ id: 'clip', qid: q.id, content: '붙여넣기' }] }), { status: 400 });
  }
  assert.deepEqual(await api('GET', route), p);
  assert.deepEqual(await api('GET', history), records);
});

test('폴더를 전환한 뒤 이전 창에서 보낸 지원서 저장·이력 조회·종료 요청은 같은 번호여도 거부한다', async t => {
  const { api, dataDir, url, preview, connect } = await fixture(t);
  const project = await api('POST', '/projects', { name: '복사한 지원서', questions: [{ content: '원문' }] });
  const route = '/projects/' + project.id, history = route + '/history/' + project.questions[0].id;
  const records = await api('GET', history);
  const { folderId } = await connect(await preview());
  const scoped = (method, key, path, body) => fetch(url + '/api' + path, {
    method, headers: { 'X-Jaso-Folder': encodeURIComponent(key), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  for (const key of ['dir:' + dataDir, 'id:다른 폴더']) {
    const payload = { ...project, name: '이전 창', _folder: key };
    for (const response of [
      await scoped('PUT', key, route + '?force=1', payload),
      await scoped('GET', key, history),
      await scoped('DELETE', key, route),
    ]) {
      assert.equal(response.status, 409);
      assert.equal((await response.json()).folderChanged, true);
    }
    await assert.rejects(api('POST', route, payload), { status: 409 });
    await assert.rejects(api('POST', history, { type: 'auto', content: '다른 폴더의 글', _folder: key }), { status: 409 });
  }
  assert.deepEqual(await api('GET', route), project);
  assert.deepEqual(await api('GET', history), records);
  assert.equal((await scoped('GET', 'id:' + folderId, history)).status, 200);
  const saved = await api('POST', route, { ...project, name: '현재 창', _folder: 'id:' + folderId });
  assert.equal(saved.name, '현재 창');
  assert.ok(!('_folder' in saved));
});
