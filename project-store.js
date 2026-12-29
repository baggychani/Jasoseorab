'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { isSubmitted, moveComments } = require('./public/writing');
const JasoDeadline = require('./public/deadline');
const { readJSON, writeJSONAtomic, newId, safeId, ID_RE, httpError, stamp, createDailyBackup } = require('./data-files');

const AUTO_SNAPSHOT_GAP_MS = 3 * 60 * 1000;
const validArchiveTime = value => value === null ||
  (Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime()));

// 파일명과 본문의 ID가 달라 다른 지원서를 열거나, 잘못된 문항 하나로 홈 전체가 멈추지 않게 한다.
function validProject(project, id) {
  if (typeof id !== 'string' || project?.id !== id || !Array.isArray(project.questions)) return false;
  const ids = new Set();
  for (const q of project.questions) {
    if (typeof q?.id !== 'string' || !ID_RE.test(q.id) || ids.has(q.id)) return false;
    if (q.content != null && typeof q.content !== 'string') return false;
    ids.add(q.id);
  }
  return true;
}

// 경로와 마지막 기록 캐시의 수명을 일치시킨다. 동기화 폴더를 바꿀 때마다 새 저장소를 만든다.
// 쓰기 순서와 연동 잠금은 호출하는 서버의 serial()에서 다룬다.
function createProjectStore({ dirs, log, daily = createDailyBackup(dirs, log) }) {
  const lastSnapCache = new Map();

  // ---------- 스냅샷(수정 기록) ----------
  // history/<projectId>/<questionId>.jsonl — 한 줄에 스냅샷 하나, 추가만 함(append-only)

  function historyFile(pid, qid) {
    return path.join(dirs.history, safeId(pid), `${safeId(qid)}.jsonl`);
  }

  async function readHistory(pid, qid) {
    let raw;
    try {
      raw = await fsp.readFile(historyFile(pid, qid), 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
    const out = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (typeof row?.content === 'string') out.push(row);
      } catch { /* 깨진 줄은 건너뜀 */ }
    }
    return out;
  }

  // 예전 중복도 문항 안에서 본문 그대로 묶는다. 최초 ID에 표시를 연결하고
  // 목록 순서와 시각은 마지막 기록을 따른다. 재전송 확인에는 모든 원본 ID가 필요하다.
  async function historyIndex(pid, qid) {
    const byContent = new Map(), ids = new Set();
    for (const row of await readHistory(pid, qid)) {
      const prev = byContent.get(row.content);
      // ID가 누락되거나 다른 본문과 겹치는 옛 기록에도 고유하고 재현 가능한 주소를 준다.
      const id = prev?.id || (typeof row.id === 'string' && ID_RE.test(row.id) && !ids.has(row.id)
        ? row.id : 'legacy-' + crypto.createHash('sha256').update(JSON.stringify(row.content)).digest('hex').slice(0, 32));
      if (row.id) ids.add(row.id);
      ids.add(id);
      const name = (row.type === 'manual' && row.label) || prev?.name || '';
      byContent.delete(row.content);
      byContent.set(row.content, { type: 'auto', ...row, id, name });
    }
    return { byContent, ids };
  }

  // 이름과 별표의 변경은 별도 파일에 보관한다. 본문·저장 시각·구버전의 추가 전용 기록은 건드리지 않는다.
  const marksFile = (pid, qid) => path.join(dirs.history, safeId(pid), 'marks', safeId(qid) + '.json');

  function markedEntry(row, marks) {
    const mark = Object.hasOwn(marks, row.id) ? marks[row.id] : null;
    const name = mark?.name ?? row.name ?? '';
    return { ...row, name, starred: mark?.starred === true, label: row.type === 'manual' ? name : row.label };
  }

  async function listHistory(pid, qid) {
    const { byContent } = await historyIndex(pid, qid);
    const marks = await readJSON(marksFile(pid, qid), {});
    return [...byContent.values()].reverse().map(row => markedEntry(row, marks));
  }

  async function saveMark(pid, qid, row, changes, phoneMarks) {
    const file = marksFile(pid, qid);
    const marks = phoneMarks ?? await readJSON(file, {});
    const entry = markedEntry(row, marks);
    const name = changes.name?.trim() ?? entry.name;
    const starred = changes.starred ?? entry.starred;
    // PC에서 표시를 다시 원래 값으로 돌려도 핸드폰이 옛 파일과 구별할 수 있도록 기록별로 센다.
    const saved = Object.hasOwn(marks, entry.id) ? marks[entry.id] : null;
    const previous = Number.isSafeInteger(saved?.revision) && saved.revision >= 0 ? saved.revision : 0;
    const changed = name !== entry.name || starred !== entry.starred;
    // 핸드폰은 처리 결과와 표시 파일을 함께 확인한다. 같은 값이라도 표시가 없으면 만들어 둔다.
    if (!changed && (!phoneMarks || (saved?.name === name && saved.starred === starred && saved.revision === previous))) {
      return { entry, revision: previous };
    }
    const revision = changed ? previous + 1 : previous;
    if (!Number.isSafeInteger(revision)) throw httpError(409, '수정 기록의 표시 번호를 확인해 주세요.');
    const next = { ...marks, [entry.id]: { ...saved, name, starred, revision } };
    await writeJSONAtomic(file, next);
    return { entry: markedEntry(row, next), revision };
  }

  async function editHistory(pid, qid, id, changes) {
    safeId(id);
    if (!changes || typeof changes !== 'object' || !Object.keys(changes).length ||
        Object.keys(changes).some(k => k !== 'name' && k !== 'starred') ||
        ('name' in changes && (typeof changes.name !== 'string' || changes.name.length > 100)) ||
        ('starred' in changes && typeof changes.starred !== 'boolean')) {
      throw httpError(400, '버전 이름과 별표만 변경할 수 있습니다.');
    }
    const { byContent } = await historyIndex(pid, qid);
    const row = [...byContent.values()].find(h => h.id === id);
    if (!row) throw httpError(404, '없는 수정 기록입니다.');
    return (await saveMark(pid, qid, row, changes)).entry;
  }

  // 같은 글도 핸드폰과 PC에서 따로 기록하면 번호가 다르다. 줄바꿈과 공백까지 같은 본문을 찾는다.
  async function applyPhoneMark(pid, qid, { id: noteId, snapshotId, content, base, next }) {
    const index = await historyIndex(pid, qid);
    const marks = await readJSON(marksFile(pid, qid), {});
    let row = index.byContent.get(content);
    if (!row) {
      const id = index.ids.has(snapshotId) || Object.hasOwn(marks, snapshotId) ? newId() : snapshotId;
      row = await appendSnap(pid, qid, { id, type: 'phone', label: '핸드폰에서 보관한 글', content, sourceNote: noteId }, index);
    }
    // 핸드폰에만 있던 기록은 기존 이름과 별표도 함께 가져온다. 본문 저장 직후 꺼졌을 때도 같다.
    const initial = row.sourceNote === noteId && !Object.hasOwn(marks, row.id);
    const current = markedEntry(row, marks), changes = {};
    let conflict = false;
    for (const field of ['name', 'starred']) {
      if (current[field] === next[field] || (!initial && base[field] === next[field])) continue;
      if (initial || current[field] === base[field]) changes[field] = next[field];
      else conflict = true;
    }
    const { entry: { id, name, starred }, revision } = await saveMark(pid, qid, row, changes, marks);
    return { conflict, mark: { id, name, starred }, markRevision: revision };
  }

  async function historyStamp(file) {
    try {
      const { mtimeMs, size } = await fsp.stat(file);
      return `${mtimeMs}:${size}`;
    } catch (e) {
      if (e.code === 'ENOENT') return '';
      throw e;
    }
  }

  // 다른 컴퓨터가 구글 드라이브로 기록을 추가했을 수 있으니, 파일이 바뀌었으면 캐시를 버림
  async function snapshotState(pid, qid) {
    const key = `${pid}/${qid}`;
    const stamp = await historyStamp(historyFile(pid, qid));
    const c = lastSnapCache.get(key);
    if (c && c.stamp === stamp) return c;
    const state = { last: (await readHistory(pid, qid)).at(-1), stamp };
    lastSnapCache.set(key, state);
    return state;
  }

  // 이전 쓰기가 줄 중간에 끊겼어도 다음 기록이 깨진 줄에 붙지 않게 한다.
  async function endsMidLine(file) {
    let handle;
    try { handle = await fsp.open(file, 'r'); } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
    try {
      const { size } = await handle.stat(), last = Buffer.alloc(1);
      if (!size) return false;
      await handle.read(last, 0, 1, size - 1);
      return last[0] !== 10;
    } finally { await handle.close(); }
  }

  async function appendSnap(pid, qid, snap, index) {
    const { byContent, ids } = index || await historyIndex(pid, qid);
    if (byContent.has(snap.content) || (snap.id && ids.has(snap.id))) return null;
    const file = historyFile(pid, qid);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const entry = { id: newId(), t: Date.now(), type: 'auto', label: '', content: '', ...snap };
    await fsp.appendFile(file, (await endsMidLine(file) ? '\n' : '') + JSON.stringify(entry) + '\n', 'utf8');
    byContent.set(entry.content, entry);
    ids.add(entry.id);
    lastSnapCache.set(`${pid}/${qid}`, { last: entry, stamp: await historyStamp(file) });
    return entry;
  }

  // 빈 문항을 처음 열 때는 기록하지 않는다. 이미 쓴 글을 비웠다면 그 상태도 복원할 수 있다.
  async function snapIfChanged(pid, qid, content, type, label) {
    if (!content.trim() && !(await snapshotState(pid, qid)).last) return null;
    return appendSnap(pid, qid, { type, label, content });
  }

  // 붙여넣기 직전 본문은 마지막 서버 저장본과 다를 수 있다. 본문을 쓰기 전에 순서대로 보관.
  // 연결 끊김 후 재전송되거나 종료 시 beacon과 겹쳐도 같은 작업 ID는 한 번만 반영한다.
  async function savePasteRecords(pid, records) {
    if (records === undefined) return;
    if (!Array.isArray(records)) throw httpError(400, '잘못된 붙여넣기 기록');
    for (const r of records) {
      if (!r || typeof r.content !== 'string' || typeof r.qid !== 'string' || typeof r.id !== 'string') {
        throw httpError(400, '잘못된 붙여넣기 기록');
      }
      safeId(r.qid);
      safeId(r.id);
    }
    const seen = new Map();
    for (const r of records) {
      if (!r.content.trim()) continue;
      if (!seen.has(r.qid)) seen.set(r.qid, await historyIndex(pid, r.qid));
      await appendSnap(pid, r.qid, { id: r.id, type: 'paste', label: '붙여넣기 직전', content: r.content }, seen.get(r.qid));
    }
  }

  // ---------- 지원서(프로젝트) ----------
  function projectFile(id) {
    return path.join(dirs.projects, `${safeId(id)}.json`);
  }

  // 지원서 파일만 (동기화 프로그램이 만든 'abc (1).json' 같은 충돌 사본은 빼고)
  const PROJECT_FILE_RE = /^[A-Za-z0-9_-]{1,64}\.json$/;

  // 같은 읽기에서 목록과 경고를 만든다. 동기화 드라이브에 한꺼번에 요청을 몰지 않고
  // 읽기 완료 순서와 무관하게 수정 시각이 같은 지원서의 기존 순서를 유지한다.
  async function scanProjects(ids) {
    const files = (await fsp.readdir(dirs.projects)).filter(f =>
      PROJECT_FILE_RE.test(f) && (!ids || ids.has(f.slice(0, -5))));
    const projects = [], broken = [];
    async function read(f) {
      try {
        const p = await readJSON(path.join(dirs.projects, f), undefined);
        if (p === undefined || validProject(p, f.slice(0, -5))) return p;
        log('[지원서 형식 오류 — 건너뜀]', f);
      } catch (e) {
        log('[지원서 파일 읽기 실패 — 건너뜀]', f, e.message);
      }
      return null;
    }
    const batchSize = 4;
    for (let i = 0; i < files.length; i += batchSize) {
      const batch = files.slice(i, i + batchSize);
      const rows = await Promise.all(batch.map(read));
      rows.forEach((p, j) => {
        if (p === null) broken.push('projects/' + batch[j]);
        else if (p) projects.push(p); // 읽기 직전 다른 창에서 삭제된 경우는 제외
      });
    }
    projects.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return { projects, broken };
  }
  const listProjects = async ids => (await scanProjects(ids)).projects;

  // 두 버전에서 내용이 다른 문항을 수정 기록에 보관
  async function keepVersions(pid, questions, otherQuestions, label) {
    for (const q of questions || []) {
      safeId(q.id);
      const content = String(q.content || '');
      const other = otherQuestions?.find((x) => x.id === q.id);
      if (content.trim() && content !== String(other?.content || '')) {
        await snapIfChanged(pid, q.id, content, 'guard', label);
      }
    }
  }

  // 문항 기록과 별도로 메모·설정·문항 순서까지 포함한 지원서 전체를 보관한다.
  // 충돌 응답을 받은 뒤 덮어쓰기를 선택하거나 재시도해도 같은 버전은 한 번만 남긴다.
  const versionDir = (pid) => path.join(dirs.history, safeId(pid), 'versions');
  const versionId = (type, project) => type + '-' + crypto.createHash('sha256')
    .update(JSON.stringify(project)).digest('hex').slice(0, 32);

  async function versionIds(pid) {
    try {
      const files = await fsp.readdir(versionDir(pid));
      return files.filter((f) => PROJECT_FILE_RE.test(f)).map((f) => f.slice(0, -5));
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
  }

  async function readProjectVersion(pid, id) {
    const v = await readJSON(path.join(versionDir(pid), `${safeId(id)}.json`), null);
    if (!v) throw httpError(404, '없는 지원서 기록입니다.');
    const p = v.project;
    if (v.id !== id || !validProject(p, pid) || versionId(v.type, p) !== id) {
      throw httpError(422, '지원서 기록이 손상되어 읽을 수 없습니다.');
    }
    return { ...v, name: p.name || '', status: p.status || 'writing', questionCount: p.questions.length };
  }

  async function listProjectVersions(pid) {
    const out = [];
    for (const id of await versionIds(pid)) {
      try {
        const { project, ...meta } = await readProjectVersion(pid, id);
        out.push(meta);
      } catch (e) {
        if (!(e instanceof SyntaxError) && ![404, 422].includes(e.status)) throw e;
        log('[지원서 기록 읽기 실패 — 건너뜀]', pid, id);
      }
    }
    return out.sort((a, b) => b.t - a.t);
  }

  async function archiveProject(project, type, label) {
    const id = versionId(type, project);
    const file = path.join(versionDir(project.id), `${id}.json`);
    if (fs.existsSync(file)) {
      await readProjectVersion(project.id, id); // 기존 파일이 온전할 때만 중복으로 처리
      return;
    }
    await writeJSONAtomic(file, { id, t: Date.now(), type, label, project });
  }

  // 구버전 창이 보내지 않은 서식만 보존한다. 내용 변경·서식 초기화·복원은 그대로 반영한다.
  function keepMemoFormat(current, previous) {
    if (previous?.memoRich && current.memo === previous.memo && current.memoRich === undefined) {
      current.memoRich = previous.memoRich;
    }
  }

  // opts.force: 충돌이어도 덮어씀. opts.restore: 직전 상태를 보관하고 버전을 복원.
  async function saveProject(p, opts = {}) {
    safeId(p.id);
    if (!validProject(p, p.id)) throw httpError(400, '지원서 문항 형식이 올바르지 않습니다.');
    if (opts.pastes !== undefined) await savePasteRecords(p.id, opts.pastes);
    const file = projectFile(p.id);
    let prev = null, broken = null;
    const bytes = await fsp.readFile(file).catch(err => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    if (bytes) {
      try { prev = JSON.parse(bytes.toString('utf8')); }
      catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
        if (opts.restore) throw httpError(409, '현재 지원서가 손상되어 복원 전 사본을 남길 수 없습니다.');
        // 처음 읽은 손상 원본을 정확히 보관한 뒤에만 화면 내용으로 복구한다.
        const copy = path.join(dirs.trash, `broken-project-${p.id}-${stamp()}-${newId()}.json`);
        try {
          await fsp.mkdir(dirs.trash, { recursive: true });
          await fsp.writeFile(copy, bytes, { flag: 'wx' });
          if (!bytes.equals(await fsp.readFile(copy))) throw new Error('사본이 다릅니다.');
        } catch (err) {
          throw httpError(409, '손상된 지원서 원본을 보관하거나 확인할 수 없어 저장을 중단했습니다. ' + err.message);
        }
        broken = bytes;
        log(`[깨진 지원서 원본 보관 확인] ${p.id}`);
      }
      if (!broken && !validProject(prev, p.id)) {
        throw httpError(409, '기존 지원서 형식을 확인할 수 없어 원본을 유지했습니다.');
      }
    }

    // 보관함 위치는 과거 지원서를 복원하거나 구버전 창이 저장해도 유지한다. 명시적인 null은 보관 해제다.
    if (opts.restore || p.archivedAt === undefined) {
      if (prev?.archivedAt === undefined) delete p.archivedAt;
      else p.archivedAt = prev.archivedAt;
    } else if (!validArchiveTime(p.archivedAt)) {
      throw httpError(400, '지원서 보관 시각이 올바르지 않습니다.');
    }

    // 이전 버전에서 저장한 마감은 본문 편집이나 보관본 복원을 막지 않는다.
    if (!opts.restore && p.deadline !== undefined && p.deadline !== prev?.deadline && !JasoDeadline.isValid(p.deadline)) {
      throw httpError(400, '마감은 네 자리 연도의 올바른 날짜와 시각으로 입력해 주세요.');
    }

    if (opts.restore) {
      if (!prev) throw httpError(404, '없는 지원서입니다.');
      if (p.updatedAt !== prev.updatedAt) throw httpError(409, '다른 곳에서 수정됐습니다. 최신 지원서를 확인한 뒤 다시 복원해 주세요.');
      await archiveProject(prev, 'before-restore', '지원서 복원 직전');
    }

    // 충돌 창에서 덮어쓰기를 선택하기 전에 다른 곳에서 지원서가 삭제된 경우도 되살리지 않는다.
    if (!prev && !broken && typeof p.updatedAt === 'number') {
      await keepVersions(p.id, p.questions, [], '삭제된 지원서에 저장하려던 버전 (자동 보관)');
      throw httpError(410, '다른 곳에서 삭제된 지원서라 저장하지 않았어요. 휴지통에서 복구할 수 있어요.');
    }

    // 충돌 검사: 화면이 마지막으로 본 버전(updatedAt) 이후에 다른 창·다른 컴퓨터가 저장했으면 거절.
    // 시계가 컴퓨터마다 다를 수 있어서 크기 비교가 아니라 "같은지"로 봄.
    if (prev && p.updatedAt !== prev.updatedAt) {
      await archiveProject(prev, 'conflict-server', '저장 충돌 · 다른 쪽 버전');
      await archiveProject(p, 'conflict-mine', '저장 충돌 · 이 화면 버전');
      if (!opts.force) {
        await keepVersions(p.id, p.questions, prev.questions, '충돌로 저장 못 한 버전 (자동 보관)');
        const e = httpError(409, '다른 곳에서 먼저 수정된 지원서입니다');
        e.data = { conflict: true, server: prev };
        throw e;
      }
      await keepVersions(p.id, prev.questions, p.questions, '덮어쓰기 전 다른 쪽 버전 (자동 보관)');
    }

    // 전체 기록 기능 도입 전에 제출한 지원서는 첫 수정 직전의 원본을 한 번만 보존한다.
    if (prev && isSubmitted(prev) &&
        !(await versionIds(p.id)).some((id) => id.startsWith('submitted-'))) {
      await archiveProject(prev, 'submitted', '기존 제출본 · 수정 전');
    }

    const now = Math.max(Date.now(), (prev?.updatedAt || 0) + 1);
    p.updatedAt = now;
    if (!p.createdAt) p.createdAt = prev?.createdAt || now;
    if (!opts.restore) keepMemoFormat(p, prev);

    const previous = new Map(prev?.questions.map(q => [q.id, q]));
    for (const q of p.questions) {
      const content = String(q.content || '');
      const prevQ = previous.get(q.id);
      previous.delete(q.id);
      const prevContent = String(prevQ?.content || '');
      if (!opts.restore) keepMemoFormat(q, prevQ);
      // 업데이트 전에 이미 열려 있던 창은 첨삭 필드를 모른다. 명시적으로 삭제한 경우([])와 구별한다.
      if (!opts.restore && q.comments === undefined && prevQ?.comments?.length) {
        q.comments = structuredClone(prevQ.comments);
        moveComments({ content: prevContent, comments: q.comments }, content);
      }

      // 한 번에 많이 지워지면, 지우기 직전 상태를 먼저 보관
      if (prevContent.length > 0 && prevContent.length - content.length > 50 && content.length < prevContent.length * 0.7) {
        await snapIfChanged(p.id, q.id, prevContent, 'guard', '대량 삭제 직전 자동 보관');
      }

      const state = await snapshotState(p.id, q.id);
      const { last } = state;
      if (content.trim() && state.duplicate !== content &&
          (!last || (last.content !== content && now - (last.t || 0) >= AUTO_SNAPSHOT_GAP_MS))) {
        // 예전 글로 돌아온 뒤 다른 문항만 고칠 때 매번 이 문항의 전체 기록을 다시 읽지 않는다.
        if (!await appendSnap(p.id, q.id, { type: 'auto', content })) state.duplicate = content;
      }
    }

    // 삭제된 문항은 내용을 기록에 남겨둠
    for (const prevQ of previous.values()) {
      if (String(prevQ.content || '').trim()) {
        await snapIfChanged(p.id, prevQ.id, prevQ.content, 'guard', `문항 삭제 전 보관: ${prevQ.title || ''}`);
      }
    }

    if (!opts.restore && p.status === 'submitted' && prev?.status !== 'submitted') {
      await archiveProject(p, 'submitted', '제출 완료');
    }
    if (broken && !broken.equals(await fsp.readFile(file))) {
      throw httpError(409, '보관 후 지원서 파일이 바뀌어 저장을 중단했습니다.');
    }
    await writeJSONAtomic(file, p);
    // 날짜별 백업(그날의 마지막 상태가 남음)
    await daily.save(file, `project-${p.id}.json`, p);
    return p;
  }

  function createProject(body) {
    const p = { ...body, id: newId(), createdAt: Date.now() };
    delete p.updatedAt; // 삭제된 지원서에 대한 갱신과 구별
    if (p.questions !== undefined && (!Array.isArray(p.questions) || p.questions.some(q => !q || typeof q !== 'object' || Array.isArray(q)))) {
      throw httpError(400, '지원서 문항 형식이 올바르지 않습니다.');
    }
    p.questions = (p.questions || []).map(q => ({ ...q, id: newId() }));
    return saveProject(p);
  }

  function readProject(id) {
    return readJSON(projectFile(id), null);
  }

  async function updateProject(id, body, force) {
    const { _pasteRecords, ...project } = body;
    return saveProject({ ...project, id }, { force, pastes: _pasteRecords });
  }

  async function deleteProject(id) {
    try {
      const key = `project-${id}-${stamp()}.json`;
      await fsp.rename(projectFile(id), path.join(dirs.trash, key));
      return key;
    } catch (e) {
      // 다른 창에서 이미 지운 지원서
      if (e.code === 'ENOENT' && !fs.existsSync(projectFile(id))) throw httpError(404, '이미 삭제된 지원서입니다.');
      throw e;
    }
  }

  async function restoreVersion(pid, id, updatedAt) {
    const { project } = await readProjectVersion(pid, id);
    return saveProject({ ...project, updatedAt }, { restore: true });
  }

  // 번호는 지원서별로 히스토리에 기록해 본문 수정 시각을 바꾸지 않는다.
  async function recordExport(id, updatedAt) {
    const current = await readProject(id);
    if (!current) throw httpError(404, '없는 지원서');
    if (updatedAt != null && updatedAt !== current.updatedAt) throw httpError(409, '지원서가 변경되었습니다.');
    const file = path.join(dirs.history, id, 'exports.json');
    const { version } = await readJSON(file, { version: 0 });
    if (!Number.isSafeInteger(version) || version < 0 || version >= Number.MAX_SAFE_INTEGER) {
      throw httpError(500, '내보내기 번호를 읽을 수 없습니다');
    }
    const next = { version: version + 1, exportedAt: Date.now() };
    await writeJSONAtomic(file, next);
    return next;
  }

  async function recordHistory(pid, qid, body) {
    const content = String(body.content ?? '');
    const type = ['manual', 'auto', 'restore'].includes(body.type) ? body.type : 'manual';
    const label = String(body.label || '').trim().slice(0, 100);
    if (type !== 'manual') return { entry: await snapIfChanged(pid, qid, content, type, label) };
    const index = await historyIndex(pid, qid);
    const existing = index.byContent.get(content);
    if (existing) {
      // 이름 없는 Ctrl+S는 앞서 붙인 이름을 지우지 않는다.
      const { entry } = await saveMark(pid, qid, existing, label ? { name: label } : {});
      return { entry, duplicate: true };
    }
    return { entry: await appendSnap(pid, qid, { type, label, content }, index) };
  }

  return {
    projectFile, listProjects, scanProjects, createProject, readProject, updateProject, deleteProject,
    listProjectVersions, readProjectVersion, restoreVersion, recordExport, readHistory, recordHistory, listHistory, editHistory,
    addHistory: appendSnap, applyPhoneMark, archiveProject,
  };
}

module.exports = { createProjectStore, validArchiveTime, validProject };
