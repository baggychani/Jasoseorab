'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { randomUUID } = require('node:crypto');
const { httpError, safeId } = require('./data-files');
const { inspectBackup, readBackupProject, restoreProject, extractBackup } = require('./backup-inspect');
const folderWindow = require('./folder-window');

// 새로 푼 폴더만 열 수 있다. 브라우저에서 임의의 경로를 넘겨받지 않는다.
const extracted = new Map();
async function openExtracted(token) {
  const dir = extracted.get(token);
  const stat = dir && await fsp.lstat(dir).catch(() => null);
  if (!stat?.isDirectory() || stat.isSymbolicLink() ||
      (await fsp.realpath(dir)) !== dir) throw httpError(404, '폴더를 열 수 없습니다. 표시된 경로를 확인해 주세요.');
  await folderWindow.openFolder(dir);
  return { ok: true };
}

async function backupApi(req, action, query, { root, daily, projectStore }, parent, serial) {
  if (action === 'open') return openExtracted(query.get('token'));
  if (!['inspect', 'preview', 'restore', 'extract'].includes(action)) throw httpError(404, '없는 API');
  if (!/^application\/(?:zip|x-zip-compressed|octet-stream)(?:;|$)/i.test(req.headers['content-type'] || '')) {
    throw httpError(415, '자소서랍 전체 백업 ZIP을 선택해 주세요.');
  }
  const length = Number(req.headers['content-length']);
  if (!length) throw httpError(400, '크기를 확인할 수 있는 백업 ZIP을 선택해 주세요.');
  if (length > 0xffffffff) throw httpError(413, '4GB 미만의 전체 백업 ZIP을 선택해 주세요.');
  const id = ['preview', 'restore'].includes(action) && safeId(query.get('projectId'));
  const digest = query.get('digest');
  if (action !== 'inspect' && !/^[0-9a-f]{64}$/.test(digest || '')) throw httpError(409, '파일을 먼저 검사해 주세요.');

  // 매 요청마다 같은 파일인지 다시 확인한다. 원본 이름과 임시 사본을 자료 폴더에 남기지 않는다.
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'jasoseorab-zip-'));
  const file = path.join(dir, 'backup.zip');
  try {
    await pipeline(req, fs.createWriteStream(file, { flags: 'wx', mode: 0o600 }));
    if (action === 'inspect') return await inspectBackup(file, root);
    if (action === 'preview') return await readBackupProject(file, id, digest, root);
    if (action === 'extract') {
      const result = await extractBackup(file, parent, digest);
      const token = randomUUID();
      if (extracted.size >= 32) extracted.delete(extracted.keys().next().value);
      extracted.set(token, await fsp.realpath(result.path));
      return { ...result, token };
    }
    return await serial(async () => {
      const result = await restoreProject(file, root, id, digest);
      const { project } = result;
      await daily.save(projectStore.projectFile(project.id), `project-${project.id}.json`, project);
      return result;
    });
  } finally {
    await fsp.rm(dir, { force: true, recursive: true, maxRetries: 3 });
  }
}

module.exports = { backupApi };
