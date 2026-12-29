'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { isUtf8 } = require('node:buffer');
const { createHash } = require('node:crypto');
const { crc32 } = require('node:zlib');
const { ROOTS, safeBackupName } = require('./backup');
const { httpError, ignoreDataFile, newId } = require('./data-files');
const { validStoredName, MATERIAL_OWNER, SPEC_OWNER } = require('./attachment-store');
const { validProject, versionId } = require('./project-store');
const { validId: isId, validProjectFile, dateLabels } = require('./public/project-schema');
const { checkLink } = require('./public/jasoseo-file');

const invalid = (message = '전체 백업 ZIP이 손상되었거나 지원하지 않는 형식입니다.') => httpError(422, message);
const stale = () => httpError(409, '검사한 백업과 파일이 다릅니다. 다시 검사해 주세요.');
const hash = () => createHash('sha256');
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const MAX_JSON = 32 * 1024 * 1024;
const FIRST_LOOK = Symbol();
const PROJECTS = 'data/projects/';
const filePath = /^data\/files\/([^/]+)\/([^/]+)$/;

// ZIP32의 현지 시각. 백업을 만들면서 작성한 복구안내.txt의 시각을 사용한다.
function timestamp(header) {
  const time = header.readUInt16LE(10), date = header.readUInt16LE(12);
  const y = 1980 + (date >> 9), m = (date >> 5 & 15) - 1, d = date & 31;
  const h = time >> 11, min = time >> 5 & 63, s = (time & 31) * 2;
  if (m < 0 || m > 11 || !d || d > new Date(Date.UTC(y, m + 1, 0)).getUTCDate() ||
      h > 23 || min > 59 || s > 59) throw invalid();
  return new Date(y, m, d, h, min, s).getTime();
}

function checkPath(name, dir, entries, seen) {
  const value = dir ? name.slice(0, -1) : name;
  const parts = value.split('/'), key = value.normalize('NFC').toUpperCase();
  const parent = value.slice(0, value.lastIndexOf('/') + 1);
  const expected = ['복구안내.txt', 'data/'][entries.size];
  const valid = expected ? name === expected :
    parts[0] === 'data' && ROOTS.has(parts[1]) && entries.get(parent)?.dir &&
    (parts.length !== 2 || dir !== parts[1].endsWith('.json')) && !ignoreDataFile(name.slice(5));
  if (seen.has(key) || !parts.every(safeBackupName) || !valid) {
    throw invalid('자소서랍 전체 백업의 경로나 폴더 구성이 올바르지 않습니다.');
  }
  seen.add(key);
}

async function readAt(file, offset, length) {
  const bytes = Buffer.allocUnsafe(length);
  for (let i = 0; i < length;) {
    const { bytesRead } = await file.read(bytes, i, length - i, offset + i);
    if (!bytesRead) throw invalid();
    i += bytesRead;
  }
  return bytes;
}

// backup.js가 쓰는 UTF-8 STORE만 허용한다. 압축, 링크, 추가 필드와 겹치는 영역을
// 허용하지 않으며 중앙 디렉터리와 각 로컬 헤더를 실제 저장 순서대로 대조한다.
async function inspectZip(file) {
  if (!crc32) throw httpError(422, '전체 백업 검사에는 Node.js 22 이상이 필요합니다.');
  const stat = await file.stat();
  if (!stat.isFile() || stat.size < 22 || stat.size >= 0xffffffff) throw invalid();
  const end = await readAt(file, stat.size - 22, 22);
  const count = end.readUInt16LE(10), length = end.readUInt32LE(12), offset = end.readUInt32LE(16);
  if (end.readUInt32LE(0) !== 0x06054b50 || end.readUInt32LE(4) || end.readUInt16LE(20) ||
      count < 2 || count >= 0xffff || count !== end.readUInt16LE(8) ||
      offset + length + 22 !== stat.size || length > 32 * 1024 * 1024) throw invalid();
  const central = await readAt(file, offset, length);
  const seen = new Set(), entries = new Map(), fingerprint = hash();
  let pos = 0, start = 0;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > length) throw invalid();
    const c = central.subarray(pos, pos + 46);
    const n = c.readUInt16LE(28), size = c.readUInt32LE(20), crc = c.readUInt32LE(16);
    const data = start + 30 + n;
    if (pos + 46 + n > length || data + size > offset || !n || c.readUInt32LE(0) !== 0x02014b50 ||
        c.readUInt16LE(4) !== 20 || c.readUInt16LE(6) !== 20 || c.readUInt16LE(8) !== 0x800 ||
        c.readUInt16LE(10) || c.readUInt32LE(24) !== size || c.readUInt32LE(30) ||
        c.readUInt32LE(34) || c.readUInt32LE(42) !== start) throw invalid();
    const encoded = central.subarray(pos + 46, pos + 46 + n);
    if (!isUtf8(encoded)) throw invalid();
    const name = encoded.toString(), dir = name.endsWith('/');
    if (c.readUInt32LE(38) !== (dir ? 0x10 : 0x20) || (dir && size)) throw invalid();
    checkPath(name, dir, entries, seen);
    const local = await readAt(file, start, 30 + n);
    if (local.readUInt32LE(0) !== 0x04034b50 || !local.subarray(4, 30).equals(c.subarray(6, 32)) ||
        !local.subarray(30).equals(encoded)) throw invalid();
    fingerprint.update(local);
    const entry = { name, dir, data, size, crc, time: timestamp(local) };
    await visit(file, entry, chunk => fingerprint.update(chunk));
    entries.set(name, entry);
    start = data + size;
    pos += 46 + n;
  }
  if (start !== offset || pos !== length) throw invalid();
  const guide = entries.get('복구안내.txt');
  if (guide.size > 65536 || !/^\uFEFF(?:자소서랍|자소설) 전체 백업 복구 안내/.test((await readAt(file, guide.data, guide.size)).toString())) {
    throw invalid('자소서랍에서 만든 전체 백업 ZIP을 선택해 주세요.');
  }
  return { file, entries, createdAt: guide.time, digest: fingerprint.update(central).update(end).digest('hex') };
}

// 첨부·기록은 메모리에 올리지 않는다. 복사할 때도 검사한 내용과 일치해야 한다.
async function visit(file, entry, handle) {
  const checksum = hash();
  let crc = 0;
  for (let at = 0; at < entry.size;) {
    const chunk = await readAt(file, entry.data + at, Math.min(512 * 1024, entry.size - at));
    crc = crc32(chunk, crc);
    checksum.update(chunk);
    await handle(chunk);
    at += chunk.length;
  }
  if (crc !== entry.crc) throw invalid('ZIP 내부 파일이 손상되었습니다. 다른 백업을 선택해 주세요.');
  const digest = checksum.digest('hex');
  if (entry.digest && entry.digest !== digest) throw stale();
  entry.digest = digest;
}

async function withBackup(file, digest, action) {
  const input = await fsp.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const zip = await inspectZip(input);
    if (digest !== FIRST_LOOK && zip.digest !== digest) throw stale();
    return await action(zip);
  } finally { await input.close(); }
}

function parseJson(bytes) {
  if (!isUtf8(bytes)) throw invalid('백업 안의 데이터 파일을 읽을 수 없습니다.');
  try { return JSON.parse(bytes.toString().replace(/^\uFEFF/, '')); }
  catch { throw invalid('백업 안의 JSON 파일이 손상되었습니다.'); }
}

async function entryJson(zip, entry) {
  if (entry.size > MAX_JSON) throw invalid('백업 안에 앱에서 읽을 수 있는 크기를 넘는 JSON 파일이 있습니다.');
  const bytes = await readAt(zip.file, entry.data, entry.size);
  if (hash().update(bytes).digest('hex') !== entry.digest) throw stale();
  return parseJson(bytes);
}

const texts = (value, keys) => keys.every(k => value[k] == null || typeof value[k] === 'string');
function checkProject(p, id) {
  if (!validProject(p, id) || !texts(p, ['name', 'role', 'url', 'memo', ...Object.keys(dateLabels)]) ||
      (p.status && !isId(p.status)) || (p.defaultLimit && !validLimit(p.defaultLimit))) {
    throw invalid('지원서 정보 또는 문항 형식이 올바르지 않습니다.');
  }
  for (const q of p.questions) {
    if (!texts(q, ['title', 'prompt', 'memo']) || (q.status && !isId(q.status)) || (q.limit && !validLimit(q.limit)) ||
        (q.materialIds != null && (!Array.isArray(q.materialIds) || !q.materialIds.every(isId))) ||
        (q.comments != null && (!Array.isArray(q.comments) || !q.comments.every(c =>
          isId(c?.id) && texts(c, ['quote', 'text']) && (c.start == null || Number.isSafeInteger(c.start)))))) {
      throw invalid('지원서 문항의 분량·소재·첨삭 정보가 올바르지 않습니다.');
    }
  }
  return p;
}

function validLimit(limit) {
  return record(limit) && ['unit', 'enc'].every(k => limit[k] == null || isId(limit[k])) &&
    ['min', 'max', 'nl'].every(k => limit[k] == null || Number.isSafeInteger(limit[k]));
}

// 파일의 들여쓰기, 키 순서나 마지막 저장 시각만 달라진 경우는 같은 내용으로 표시한다.
function contentHash(data) {
  function sorted(value, depth) {
    if (depth > 64) throw invalid('항목의 데이터 구조가 너무 깊습니다.');
    if (Array.isArray(value)) return value.map(x => sorted(x, depth + 1));
    if (!record(value)) return value;
    const out = Object.create(null);
    for (const key of Object.keys(value).sort()) {
      if (key !== 'updatedAt') out[key] = sorted(value[key], depth + 1);
    }
    return out;
  }
  return hash().update(JSON.stringify(sorted(data, 0))).digest('hex');
}

function addList(items, kind, rows) {
  const material = kind === 'materials';
  const fields = material ? ['title', 'notes', 'situation', 'action', 'result', 'lesson'] : ['name', 'language', 'kind'];
  if (!Array.isArray(rows)) throw invalid('소재 또는 자격·스펙 목록 형식이 올바르지 않습니다.');
  for (const row of rows) {
    if (!isId(row?.id) || items.has(row.id) || !texts(row, fields)) throw invalid('소재 또는 자격·스펙의 형식이나 ID가 올바르지 않습니다.');
    const name = material
      ? row.title?.trim() || fields.slice(1).map(k => row[k]?.trim()).find(Boolean)?.split('\n')[0].slice(0, 40) || '제목 없는 소재'
      : row.name?.trim() || row.language?.trim() || '이름 없는 자격·스펙';
    items.set(row.id, { id: row.id, name, hash: contentHash(row) });
  }
}

function addProject(items, id, project) {
  const p = checkProject(project, id);
  items.set(id, { id, name: p.name || '이름 없는 지원서', questionCount: p.questions.length, fileCount: 0, hash: contentHash(p) });
}

function addFile(index, owner, name, size, digest) {
  let item;
  if (owner.startsWith(MATERIAL_OWNER)) item = index.materials.get(owner.slice(MATERIAL_OWNER.length));
  else if (owner.startsWith(SPEC_OWNER)) item = index.specs.get(owner.slice(SPEC_OWNER.length));
  else {
    item = index.projects.get(owner);
    if (item) item.fileCount++;
  }
  const id = owner + '/' + name;
  index.files.set(id, { id, name, ownerName: item?.name || owner, size, hash: digest });
}

const newIndex = () => ({ projects: new Map(), materials: new Map(), specs: new Map(), files: new Map() });

async function backupIndex(zip, materialsOnly) {
  const index = newIndex();
  for (const k of materialsOnly ? ['materials'] : ['materials', 'specs']) {
    const entry = zip.entries.get('data/' + k + '.json');
    if (entry) addList(index[k], k, await entryJson(zip, entry));
  }
  if (!materialsOnly) {
    for (const entry of zip.entries.values()) {
      if (!entry.name.startsWith(PROJECTS)) continue;
      const name = entry.name.slice(PROJECTS.length);
      if (validProjectFile(name)) addProject(index.projects, name.slice(0, -5), await entryJson(zip, entry));
    }
  }
  for (const entry of zip.entries.values()) {
    const match = filePath.exec(entry.name);
    if (match && isId(match[1]) && (!materialsOnly || match[1].startsWith(MATERIAL_OWNER))) {
      addFile(index, match[1], match[2], entry.size, entry.digest);
    }
  }
  return index;
}

async function localStat(file, dir = false) {
  let stat;
  try { stat = await fsp.lstat(file); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  if (dir ? !stat.isDirectory() : !stat.isFile()) throw httpError(409, '현재 자료의 파일 또는 폴더가 링크이거나 형식이 다릅니다.');
  return stat;
}

async function names(dir) {
  return await localStat(dir, true) ? fsp.readdir(dir) : [];
}

async function localJson(file) {
  const stat = await localStat(file);
  if (!stat) return undefined;
  if (stat.size > MAX_JSON) throw invalid();
  return parseJson(await fsp.readFile(file));
}

async function localIndex(root, backup, materialsOnly, warnings = []) {
  const index = newIndex();
  if (!await localStat(root, true)) return index;
  for (const k of materialsOnly ? ['materials'] : ['materials', 'specs']) {
    try {
      const rows = await localJson(path.join(root, k + '.json'));
      if (rows !== undefined) addList(index[k], k, rows);
    } catch (e) {
      if (e.status !== 422) throw e;
      index[k].clear();
      warnings.push('현재 ' + (k === 'materials' ? '소재' : '자격·스펙') + ' 목록이 손상되어 비교에서 제외했습니다.');
    }
  }
  if (!materialsOnly) {
    const dir = path.join(root, 'projects');
    for (const name of await names(dir)) {
      if (!validProjectFile(name)) continue;
      const id = name.slice(0, -5);
      try { addProject(index.projects, id, await localJson(path.join(dir, name))); }
      catch (e) {
        if (e.status !== 422) throw e;
        index.projects.set(id, { id, name: '읽을 수 없는 지원서 (' + id + ')', hash: null, fileCount: 0 });
      }
    }
  }
  const files = path.join(root, 'files');
  for (const owner of await names(files)) {
    if (!isId(owner) || (materialsOnly && !owner.startsWith(MATERIAL_OWNER))) continue;
    const dir = path.join(files, owner);
    for (const name of await names(dir)) {
      if (ignoreDataFile('files/' + owner + '/' + name)) continue;
      const file = path.join(dir, name), stat = await localStat(file);
      if (!stat) continue;
      // 동기화된 대용량 첨부 중 이름과 크기가 겹치는 파일만 실제로 읽는다.
      let digest = null;
      if (backup.files.get(owner + '/' + name)?.size === stat.size) {
        const checksum = hash();
        for await (const chunk of fs.createReadStream(file)) checksum.update(chunk);
        digest = checksum.digest('hex');
      }
      addFile(index, owner, name, stat.size, digest);
    }
  }
  return index;
}

function compare(backup, current) {
  const rows = [];
  for (const id of new Set([...backup.keys(), ...current.keys()])) {
    const b = backup.get(id), c = current.get(id);
    const { hash, ...item } = b || c;
    const state = !b ? 'currentOnly' : !c ? 'backupOnly' : hash === c.hash ? 'same' : 'changed';
    if (c && c.name !== item.name) item.currentName = c.name;
    rows.push({ ...item, state });
  }
  return rows;
}

async function inspectBackup(file, root) {
  return withBackup(file, FIRST_LOOK, async zip => {
    const warnings = [], counts = {}, changes = {};
    const backup = await backupIndex(zip), current = await localIndex(root, backup, false, warnings);
    for (const k of Object.keys(backup)) {
      counts[k] = backup[k].size;
      changes[k] = compare(backup[k], current[k]);
    }
    return { createdAt: zip.createdAt, digest: zip.digest, counts, changes, warnings };
  });
}

async function chosenProject(zip, id) {
  const entry = isId(id) && zip.entries.get(PROJECTS + id + '.json');
  if (!entry) throw httpError(404, '백업에서 선택한 지원서를 찾을 수 없습니다.');
  return checkProject(await entryJson(zip, entry), id);
}

async function readBackupProject(file, id, digest, root) {
  return withBackup(file, digest, async zip => {
    const preview = p => ({
      name: p.name || '이름 없는 지원서', role: p.role || '',
      status: p.status || 'writing', deadline: p.deadline || '', resultDate: p.resultDate || '', interviewDate: p.interviewDate || '',
      questions: p.questions.map(q => ({ id: q.id, title: q.title || '', prompt: q.prompt || '', content: q.content || '' })),
    });
    const result = preview(await chosenProject(zip, id));
    if (!root) return result;
    // 다른 창에서 저장했을 수 있으므로 선택 시점의 실제 파일과 대조한다.
    const dir = path.join(root, 'projects');
    try {
      const p = await localStat(root, true) && await localStat(dir, true) && await localJson(path.join(dir, id + '.json'));
      result.current = p == null ? null : preview(checkProject(p, id));
    } catch (e) {
      if (e.status !== 422) throw e;
      result.currentWarning = '현재 지원서 파일을 읽을 수 없어 백업만 표시합니다.';
    }
    return result;
  });
}

async function ensureDir(dir) {
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  await localStat(dir, true);
}

async function copyEntry(zip, entry, target, validate) {
  const out = await fsp.open(target, 'wx', 0o600);
  try {
    await visit(zip.file, entry, async chunk => {
      validate?.(chunk);
      await out.writeFile(chunk);
    });
    validate?.(null);
    const time = new Date(entry.time);
    await out.utimes(time, time);
  } finally { await out.close(); }
}

// 전체 사본은 항상 새 디렉터리에만 풀어 원래 이름·ID와 휴지통, 일자별 사본까지 보존한다.
async function extractBackup(file, parentDir, digest) {
  return withBackup(file, digest, async zip => {
    await ensureDir(parentDir);
    const root = await fsp.mkdtemp(path.join(parentDir, '자소서랍-백업-'));
    try {
      for (const entry of zip.entries.values()) {
        const target = path.join(root, entry.name);
        if (entry.dir) await fsp.mkdir(target, { mode: 0o700 });
        else await copyEntry(zip, entry, target);
      }
      return { path: root };
    } catch (e) {
      await fsp.rm(root, { recursive: true, force: true });
      throw e;
    }
  });
}

async function matchingMaterials(zip, root) {
  const backup = await backupIndex(zip, true);
  if (!backup.materials.size) return new Set();
  const current = await localIndex(root, backup, true);
  const same = new Set(compare(backup.materials, current.materials).filter(x => x.state === 'same').map(x => x.id));
  // 같은 번호와 글이라도 본문에 붙인 사진이나 파일이 달라졌다면 자동으로 연결하지 않는다.
  for (const { id, state } of compare(backup.files, current.files)) {
    if (state !== 'same') same.delete(id.slice(MATERIAL_OWNER.length, id.indexOf('/')));
  }
  return same;
}

function asCopy(p, id, materials, result) {
  p.id = id;
  for (const key of Object.keys(p)) if (key.startsWith('_')) delete p[key];
  if (p.url) {
    try { checkLink(p.url); }
    catch { p.url = ''; if (result) result.urlRemoved = true; }
  }
  for (const q of p.questions) {
    if (!q.materialIds) continue;
    const keep = q.materialIds.filter(x => materials.has(x));
    if (result) result.unlinked += q.materialIds.length - keep.length;
    q.materialIds = keep;
  }
  if (result) {
    p.name = (p.name || '이름 없는 지원서') + ' (복구)';
    p.createdAt = p.updatedAt = Date.now();
    p.archivedAt = null;
  }
  return p;
}

// 수정 기록은 한 파일이 커도 한 줄씩 확인한다. 구버전의 ID 없는 기록도 허용한다.
function historyValidator() {
  let parts = [], size = 0;
  function checkLine(line) {
    if (!line.toString().trim()) return;
    const row = parseJson(line);
    if (typeof row?.content !== 'string' || (row.id != null && !isId(row.id)) ||
        (row.type && !isId(row.type)) || !texts(row, ['label', 'name'])) throw invalid('문항의 수정 기록 형식이 올바르지 않습니다.');
  }
  return chunk => {
    if (!chunk) return checkLine(Buffer.concat(parts, size));
    let pos = 0, next;
    while ((next = chunk.indexOf(10, pos)) !== -1) {
      const line = chunk.subarray(pos, next);
      checkLine(size ? Buffer.concat([...parts, line]) : line);
      parts = [];
      size = 0;
      pos = next + 1;
    }
    if (pos < chunk.length) parts.push(chunk.subarray(pos));
    size += chunk.length - pos;
    if (size > MAX_JSON) throw invalid('문항 수정 기록 한 건의 크기가 너무 큽니다.');
  };
}

const writeJson = (file, data) => fsp.writeFile(file, JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600 });

async function copyHistory(zip, dir, oldId, newId, materials) {
  const prefix = 'data/history/' + oldId + '/';
  const versions = new Set();
  for (const entry of zip.entries.values()) {
    if (entry.dir || !entry.name.startsWith(prefix)) continue;
    const name = entry.name.slice(prefix.length);
    if (name.endsWith('.jsonl') && isId(name.slice(0, -6))) {
      await copyEntry(zip, entry, path.join(dir, name), historyValidator());
    } else if (name === 'exports.json') {
      const data = await entryJson(zip, entry);
      if (!Number.isSafeInteger(data?.version) || data.version < 0) throw invalid('내보내기 번호가 올바르지 않습니다.');
      await writeJson(path.join(dir, name), data);
    } else if (name.startsWith('marks/') && validProjectFile(name.slice(6))) {
      const marks = await entryJson(zip, entry);
      if (!record(marks) || Object.entries(marks).some(([key, mark]) =>
        !isId(key) || !record(mark) || !texts(mark, ['name']))) throw invalid('수정 기록의 별표나 이름이 올바르지 않습니다.');
      await ensureDir(path.join(dir, 'marks'));
      await writeJson(path.join(dir, name), marks);
    } else if (name.startsWith('versions/') && validProjectFile(name.slice(9))) {
      const v = await entryJson(zip, entry);
      if (v?.id !== name.slice(9, -5) || !isId(v.type) || !texts(v, ['label']) ||
          versionId(v.type, checkProject(v.project, oldId)) !== v.id) throw invalid('지원서의 제출본 또는 보관본이 손상되었습니다.');
      // 지원서 번호가 바뀌면 본문으로 계산하는 보관본 번호와 파일명도 함께 바뀐다.
      v.project = asCopy(v.project, newId, materials);
      v.id = versionId(v.type, v.project);
      if (versions.has(v.id)) continue;
      versions.add(v.id);
      await ensureDir(path.join(dir, 'versions'));
      await writeJson(path.join(dir, 'versions', v.id + '.json'), v);
    }
  }
}

// 서버의 저장 직렬화 안에서 실행한다. 복구용으로 직접 만든 두 디렉터리만 정리할 수 있다.
// 첨부와 모든 기록을 검증·복사한 뒤 지원서를 마지막에 등록한다. 기존 파일에는 쓰지 않는다.
async function restoreProject(file, root, projectId, digest) {
  return withBackup(file, digest, async zip => {
    const source = await chosenProject(zip, projectId);
    if (projectId.startsWith(MATERIAL_OWNER) || projectId.startsWith(SPEC_OWNER)) throw invalid('지원서와 첨부 폴더 번호가 충돌합니다.');
    const materials = await matchingMaterials(zip, root);
    const id = newId(), result = { fileCount: 0, unlinked: 0 };
    const project = asCopy(source, id, materials, result);
    const projects = path.join(root, 'projects'), files = path.join(root, 'files'), history = path.join(root, 'history');
    await ensureDir(root);
    for (const dir of [projects, files, history]) await ensureDir(dir);
    const made = [];
    const temp = path.join(history, id, 'project.tmp');
    try {
      for (const dir of [files, history]) {
        const target = path.join(dir, id);
        await fsp.mkdir(target, { mode: 0o700 });
        made.push(target);
      }
      for (const entry of zip.entries.values()) {
        const match = filePath.exec(entry.name);
        if (match?.[1] !== projectId) continue;
        if (!validStoredName(match[2])) throw invalid('지원서의 첨부파일 이름이 올바르지 않습니다.');
        await copyEntry(zip, entry, path.join(files, id, match[2]));
        result.fileCount++;
      }
      await copyHistory(zip, path.join(history, id), projectId, id, materials);
      await writeJson(temp, project);
      await fsp.copyFile(temp, path.join(projects, id + '.json'), fs.constants.COPYFILE_EXCL);
    } catch (e) {
      await Promise.all(made.map(target => fsp.rm(target, { recursive: true, force: true, maxRetries: 3 })));
      throw e;
    }
    await fsp.unlink(temp).catch(() => {});
    return { ...result, project };
  });
}

module.exports = { inspectBackup, readBackupProject, restoreProject, extractBackup };
