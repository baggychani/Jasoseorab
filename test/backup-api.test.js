'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startServer } = require('../test-support/server');
const { today } = require('../data-files');

async function sample(t) {
  const { api, dataDir, url } = await startServer(t);
  const original = await api('POST', '/projects', {
    name: '시험 기관', resultDate: '2027-01-31', questions: [{ title: '동기', content: '백업에 있는 글' }],
  });
  const response = await fetch(url + '/api/backup');
  assert.equal(response.status, 200);
  const zip = Buffer.from(await response.arrayBuffer());
  const post = (route, body = zip, headers = {}) => fetch(url + '/api/backup/' + route, {
    method: 'POST', body, headers: { 'Content-Type': 'application/zip', ...headers },
  });
  return { api, post, original, dataDir, zip };
}

test('앱에서 만든 ZIP을 검사하고 한 건만 새 지원서로 복구하거나 전체를 별도 폴더로 푼다', async t => {
  const { api, post, original, dataDir } = await sample(t);
  const saved = await api('PUT', '/projects/' + original.id, { ...original, name: '현재 이름' });
  const info = await (await post('inspect')).json();
  assert.equal(info.changes.projects[0].state, 'changed');
  const params = '?digest=' + info.digest + '&projectId=' + original.id;
  const preview = await (await post('preview' + params)).json();
  assert.equal(preview.questions[0].content, original.questions[0].content);
  assert.equal(preview.current.name, saved.name);
  assert.deepEqual(await api('GET', '/projects'), [saved]);
  const { project } = await (await post('restore' + params)).json();
  assert.notEqual(project.id, original.id);
  assert.equal(project.resultDate, original.resultDate);
  const daily = path.join(dataDir, 'backups', today(), 'project-' + project.id + '.json');
  assert.deepEqual(JSON.parse(await fs.readFile(daily)), project);
  const result = await (await post('extract' + params)).json();
  assert.equal(path.dirname(result.path), path.join(path.dirname(dataDir), 'data-backups'));
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(result.path, 'data', 'projects', original.id + '.json'))), original);
  assert.deepEqual(await api('GET', '/projects/' + original.id), saved);
  assert.equal((await api('GET', '/projects')).length, 2);
});

test('폴더 열기는 방금 만든 독립 사본만 가리키며 사용자가 넘긴 경로는 무시한다', async t => {
  const { post, dataDir, zip } = await sample(t);
  const { digest } = await (await post('inspect')).json();
  const { backupApi } = require('../backup-api');
  const opened = [];
  t.mock.method(require('../folder-window'), 'openFolder', async dir => { opened.push(dir); });
  const req = require('node:stream').Readable.from([zip]);
  req.headers = { 'content-type': 'application/zip', 'content-length': String(zip.length) };
  const parent = path.join(path.dirname(dataDir), 'data-backups');
  const result = await backupApi(req, 'extract', new URLSearchParams({ digest }), { root: dataDir }, parent);
  assert.deepEqual(opened, []);
  const show = token => backupApi({}, 'open', new URLSearchParams({ token, path: dataDir }), {});
  await assert.rejects(show(dataDir), { status: 404 });
  await show(result.token);
  assert.deepEqual(opened, [await fs.realpath(result.path)]);
});

test('잘린 ZIP, 잘못된 요청, 다른 폴더 및 검사한 적 없는 파일로는 사본을 만들지 않는다', async t => {
  const { api, post, original, zip } = await sample(t);
  const restore = 'restore?projectId=' + original.id;
  assert.equal((await post('inspect', zip.subarray(0, -1))).status, 422);
  assert.equal((await post('inspect', 'html', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post('inspect', zip, { 'X-Jaso-Folder': 'other' })).status, 409);
  assert.equal((await post(restore)).status, 409);
  assert.equal((await post(restore + '&digest=' + 'a'.repeat(64))).status, 409);
  assert.equal((await post('open?token=..')).status, 404);
  assert.deepEqual(await api('GET', '/projects'), [original]);
});
