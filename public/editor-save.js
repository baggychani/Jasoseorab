'use strict';

// app.js의 지원서 상태와 ACTIONS가 준비된 뒤 로드한다. 창 전환·종료 시점도 여기서 관리한다.
const EditorSave = (() => {
  // 창마다 독립적인 저장 대기열을 유지한다. 서버가 응답하기 전의 본문은 외부에 노출하지 않는다.
  const pasteRecords = new Map();
  let lastSaved = null, saveError = '';
  let saveTimer = null;
  let saveChain = Promise.resolve();
  let editRevision = 0;
  // 저장하는 사이 핸드폰에서 고친 글이 들어왔을 때, 이 창이 이어서 하는 저장을 서버가 알아보게 한다.
  const windowId = crypto.randomUUID?.() || uid();
  let composing = false, typedAt = 0;
  document.addEventListener('compositionstart', () => { composing = true; }, true);
  for (const type of ['compositionend', 'focusout']) document.addEventListener(type, () => { composing = false; }, true);
  document.addEventListener('input', () => { typedAt = Date.now(); }, true);
  // 한글 조합 중이거나 방금 쓴 글이 있으면 화면을 새로 그리지 않는다.
  const busyTyping = ms => composing || Date.now() - typedAt < ms;
  const savingProjects = new Set(), savingLists = new Set();
  let draftWarning = false;
  const LISTS = WorkspaceState.lists;
  const listTimers = {}, listChains = {};
  const anyListDirty = () => Object.values(LISTS).some((d) => S[d.dirty]);

  const folderKey = () => JasoDrafts.folderKey(S.dataDir, S.listFolderId);
  const drafts = JasoDrafts.create({
    storage: () => localStorage, owner: crypto.randomUUID?.() || uid(), locks: navigator.locks,
    listFolder: folderKey,
  });
  const versions = createEditorHistory({
    drafts, saveNow, beacon,
    onSaved() { lastSaved = Date.now(); },
    updateHistoryState() {
      if (!S.conflict && !S.dirty.size && !anyListDirty()) setSaveState('saved');
    },
  });
  const recovery = createEditorRecovery({
    drafts, LISTS, savingProjects, savingLists, saveNow, recoverHistory: versions.recoverHistory,
    resumeProject(p, pastes) {
      if (pastes?.length) pasteRecords.set(p.id, pastes);
      return markDirty(p);
    },
    resumeListSave(kind) {
      S[LISTS[kind].dirty] = true;
      editRevision++;
      return saveList(kind);
    },
  });
  const { leaveCurrent, renderHistTab, refreshHistory, checkpoint, submitCheckpoint } = versions;
  const { loadRecoveryDrafts, recoverListDrafts, listRecoveryButton, recoveryBanner } = recovery;

  // ---------- 지원서 저장 · 붙여넣기 직전 기록 ----------
  function rememberPaste(p, q) {
    if (!pasteRecords.has(p.id)) pasteRecords.set(p.id, []);
    const record = { id: uid(), qid: q.id, content: q.content };
    pasteRecords.get(p.id).push(record);
    return record;
  }

  function keepDraft(p) {
    const stored = drafts.save({ t: Date.now(), project: p, pastes: pasteRecords.get(p.id) });
    if (!stored && !draftWarning) toast('브라우저에 임시본을 보관하지 못했습니다. 저장될 때까지 창을 닫지 마세요.', 'error');
    draftWarning = !stored;
    return stored;
  }

  // sendBeacon은 본문이 브라우저 한도(약 64KB)를 넘거나 전송 대기열이 차 있으면 false를 돌려주고 아무것도 보내지 않는다.
  // true도 '전송 접수'일 뿐이라 서버 확인은 아니다. 그래서 false일 때는 반드시 브라우저 임시본으로 받쳐 둔다.
  function beacon(url, body) {
    // sendBeacon은 요청 헤더를 지정할 수 없다. 목록은 이미 본문에 폴더 정보가 있다.
    if (url.startsWith('/api/projects/')) body = { ...body, _folder: folderKey() };
    try { return navigator.sendBeacon(url, new Blob([JSON.stringify(body)], { type: 'application/json' })); }
    catch { return false; }
  }

  function savePayload(p) {
    const records = pasteRecords.get(p.id);
    return { ...p, _window: windowId, ...(records?.length && { _pasteRecords: records.slice() }) };
  }

  function markDirty(p) {
    if (!p) return;
    versions.onProjectChange(p);
    editRevision++;
    S.dirty.add(p.id);
    const stored = keepDraft(p);
    setSaveState('dirty');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 800);
    return stored;
  }

  function saveNow() {
    clearTimeout(saveTimer);
    saveChain = saveChain.then(doSave, doSave);
    return saveChain;
  }

  async function doSave() {
    if (!S.dirty.size) return;
    setSaveState('saving');
    const ids = [...S.dirty];
    let failed = false, gone = false;
    for (const id of ids) {
      const p = findProject(id);
      if (!p) { S.dirty.delete(id); continue; }
      // 충돌 해결을 기다리는 지원서는 저장하지 않고 붙잡아 둠
      if (S.conflict?.kind === 'project' && S.conflict.id === id) continue;
      S.dirty.delete(id);
      savingProjects.add(id);
      try {
        const payload = savePayload(p);
        const saved = await api('PUT', '/projects/' + id, payload);
        // 핸드폰에서 고친 글이 함께 저장됐으면 최신 지원서를 다시 불러온다. 그 전까지는 이 창이 본 버전을 그대로 둔다.
        if (saved._merged) PhoneNotes.merged();
        else p.updatedAt = saved.updatedAt;
        if (payload._pasteRecords) {
          const pending = pasteRecords.get(id);
          pending.splice(0, payload._pasteRecords.length);
          if (!pending.length) pasteRecords.delete(id);
          if (curProject() === p && S.prefs.tab === 'hist' && !S.prefs.sideHidden) refreshHistory();
        }
        if (S.dirty.has(id)) keepDraft(p);
        else drafts.clear(id);
      } catch (e) {
        // 다른 창에서 삭제된 지원서: 되살리지 않음 (보내려던 본문은 서버가 수정 기록에 보관함)
        if (e.status === 410) {
          pasteRecords.delete(id);
          S.dirty.delete(id);
          WorkspaceState.removeProject(id);
          drafts.clear(id);
          S.recoveryDrafts.delete(id);
          toast(e.message, 'error');
          gone = true;
          continue;
        }
        S.dirty.add(id);
        if (e.status === 409 && e.data?.conflict) {
          if (!S.conflict) { S.conflict = { kind: 'project', id, server: e.data.server }; openConflict(); }
          continue;
        }
        failed = true;
        saveError = e.message;
      } finally {
        savingProjects.delete(id);
      }
    }
    if (gone) {
      if (S.route.view === 'project' && !findProject(S.route.pid)) location.hash = '#/';
      else render();
    }
    if (S.conflict) {
      setSaveState('conflict');
    } else if (failed) {
      setSaveState('error');
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveNow, 5000);
    } else if (S.dirty.size) {
      setSaveState('dirty');
    } else {
      lastSaved = Date.now();
      setSaveState('saved');
    }
  }

  // ---------- 목록 저장: 소재 창고 · 자격·스펙 ----------
  // 목록을 통째로 저장. base(서버 버전 해시)가 다르면 서버가 409 → "어느 쪽을 쓸까요?"
  // 같은 목록의 저장은 줄을 세워 하나씩 (먼저 보낸 저장이 끝나기 전에 다음 저장이 옛 버전으로 가서 내 저장끼리 충돌하지 않게)
  const liveItems = (k) => S[LISTS[k].items].slice();
  const listPayload = (k, list = liveItems(k)) => ({
    base: S[LISTS[k].ver], list, dataDir: S.dataDir, folderId: S.listFolderId || undefined, _window: windowId,
  });

  function keepListDraft(k) {
    const stored = drafts.saveList({ kind: k, t: Date.now(), base: S[LISTS[k].ver], list: S[k] });
    if (!stored && !draftWarning) toast('목록 임시본을 보관하지 못했습니다. 저장될 때까지 창을 닫지 마세요.', 'error');
    draftWarning = !stored;
    return stored;
  }

  function acknowledgeList(k, version, merged) {
    const d = LISTS[k];
    if (merged) PhoneNotes.merged(); // doSave와 같다
    else WorkspaceState.setListVersion(k, version);
    lastSaved = Date.now();
    recovery.finishList(k, true);
    // 먼저 보낸 요청을 기다리는 동안 이어 쓴 글은 새 버전을 기준으로 다시 저장한다.
    if (S[d.dirty]) keepListDraft(k);
    else drafts.clearList(k);
  }

  function markListDirty(k) {
    editRevision++;
    S[LISTS[k].dirty] = true;
    setSaveState('dirty');
    clearTimeout(listTimers[k]);
    listTimers[k] = setTimeout(() => saveList(k), 800);
    return keepListDraft(k);
  }

  function saveList(k) {
    clearTimeout(listTimers[k]);
    const run = () => saveListNow(k);
    listChains[k] = (listChains[k] || Promise.resolve()).then(run, run);
    return listChains[k];
  }

  // 새 항목은 기존 수정과 같은 대기열을 거치되, 서버가 받기 전에는 목록에 넣지 않는다.
  function insertListItem(k, item) {
    const d = LISTS[k];
    const run = async () => {
      if (S[d.dirty] || S.conflict) throw new Error('기존 변경 사항을 먼저 저장해 주세요.');
      if (S[k].some(x => x.id === item.id)) throw new Error('이미 저장된 항목입니다.');
      editRevision++;
      savingLists.add(k);
      setSaveState('saving');
      try {
        const put = () => api('PUT', d.url, listPayload(k, [item, ...S[k].filter(x => x.id !== item.id)]));
        let r;
        try { r = await put(); }
        catch (e) {
          // 이 화면에는 고친 것이 없으므로, 먼저 바뀐 목록을 받아 새 항목만 얹는다.
          if (e.status !== 409 || !e.data?.conflict || S[d.dirty]) throw e;
          WorkspaceState.setList(k, e.data.server || [], e.data.version);
          r = await put();
        }
        WorkspaceState.setList(k, [item, ...S[k].filter(x => x.id !== item.id)]);
        acknowledgeList(k, r.version, r._merged);
      } finally {
        savingLists.delete(k);
        setSaveState(S.conflict ? 'conflict' : S.dirty.size || anyListDirty() ? 'dirty' : 'saved');
      }
    };
    const result = saveList(k).then(run);
    listChains[k] = result.catch(() => {}); // 실패는 호출한 양식에서 처리한다.
    return result;
  }

  async function saveListNow(k) {
    const d = LISTS[k];
    if (!S[d.dirty] || S.conflict?.kind === k) return;
    S[d.dirty] = false;
    savingLists.add(k);
    setSaveState('saving');
    try {
      const r = await api('PUT', d.url, listPayload(k));
      acknowledgeList(k, r.version, r._merged);
    } catch (e) {
      const conflict = e.status === 409 && e.data?.conflict;
      if (conflict && JSON.stringify(e.data.server) === JSON.stringify(S[k])) {
        // 종료 전 전송이나 다른 창의 복구가 먼저 끝났다. 같은 목록을 다시 덮어쓰지 않는다.
        S[d.dirty] = false;
        acknowledgeList(k, e.data.version);
      } else {
        S[d.dirty] = true;
        if (conflict) {
          if (!S.conflict) { S.conflict = { kind: k, server: e.data.server, version: e.data.version }; openConflict(); }
          setSaveState('conflict');
          return;
        }
        saveError = e.message;
        setSaveState('error');
        clearTimeout(listTimers[k]);
        listTimers[k] = setTimeout(() => saveList(k), 5000);
        return;
      }
    } finally {
      savingLists.delete(k);
    }
    setSaveState(S.conflict ? 'conflict' : S.dirty.size || anyListDirty() ? 'dirty' : 'saved');
  }

  const markMatDirty = () => markListDirty('materials');

  // ---------- 저장 상태 · 저장 완료 대기 ----------

  function hasPendingWrites() {
    return !!(S.dirty.size || anyListDirty() || pasteRecords.size || savingProjects.size ||
      savingLists.size || versions.hasPendingWrites());
  }

  function saveAll() { return Promise.all([saveNow(), ...Object.keys(LISTS).map(saveList), versions.saveAll()]); }

  async function requireSaved() {
    await saveAll();
    if (S.conflict || hasPendingWrites()) throw new Error('저장 실패 또는 충돌을 먼저 해결해 주세요.');
    recovery.requireResolved();
  }

  function setSaveState(st) {
    if (st === 'saved' && hasPendingWrites()) st = versions.error ? 'history-error' : 'saving';
    S.saveState = st;
    if (st === 'saved' && S.backupPending) st = 'backup-pending';
    if (st === 'saved' && S.recoveryDrafts.has(S.current?.pid)) st = 'recovery';
    const d = lastSaved ? new Date(lastSaved) : null;
    const text = {
      dirty: '수정 중…',
      saving: '저장 중…',
      saved: d ? `저장됨 ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` : '저장됨',
      error: '저장 실패 · 재시도 중',
      'history-error': '수정 기록 재시도 중',
      'backup-pending': '원본 저장됨 · 백업 재시도 중',
      conflict: '충돌 · 선택 필요',
      recovery: '임시본 확인 필요',
    }[st];
    for (const el of $$('.save-ind')) {
      el.textContent = text;
      el.dataset.state = st;
      if (st === 'conflict') el.dataset.act = 'conflict-open'; else delete el.dataset.act;
      el.title = st === 'history-error' ? versions.error : st === 'error' ? `${saveError}\n저장될 때까지 창을 닫지 마세요. 서버가 켜져 있는지 확인하세요.` : text;
    }
  }

  // ---------- 충돌 (다른 컴퓨터·다른 창에서 먼저 저장했을 때) ----------
  function conflictRows(mine, theirs) {
    const rows = [];
    for (const [key, label] of Object.entries(JasoProjectSchema.dateLabels)) {
      const a = mine[key] || '', b = theirs[key] || '';
      if (a !== b) rows.push(`<li>${label} · 이 화면 ${esc(a || '미정')} · 다른 쪽 ${esc(b || '미정')}</li>`);
    }
    const other = new Map((theirs.questions || []).map(q => [q.id, q]));
    for (const q of mine.questions) {
      const o = other.get(q.id);
      other.delete(q.id);
      const a = normText(q.content), b = normText(o?.content || '');
      if (!o || a !== b) rows.push(`<li><b>${esc(q.title || '제목 없음')}</b> — 이 화면 ${fmt(charLen(a))}자 · 다른 쪽 ${o ? fmt(charLen(b)) + '자' : '없음'}</li>`);
    }
    for (const o of other.values()) {
      rows.push(`<li><b>${esc(o.title || '제목 없음')}</b> — 다른 쪽에만 있는 문항</li>`);
    }
    return rows.length ? `<ul class="small">${rows.join('')}</ul>` : '<p class="small muted">본문은 같고 문항 설정·메모 등만 다릅니다.</p>';
  }

  function openConflict() {
    const c = S.conflict;
    if (!c) return;
    const dialog = editingModal();
    if (dialog) {
      // 충돌 안내가 편집 중인 창을 덮지 않도록 닫은 뒤 이어서 처리한다.
      const note = $('#note-dialog');
      dialog.addEventListener('modal-closed', ({ detail }) => {
        if (S.conflict !== c) return;
        if (c.kind === 'project' && note && detail.saved && c.id === curProject()?.id) {
          // 메모 반영 후에도 같은 버전 검사를 거쳐 최신 메모까지 양쪽 보관본에 남긴다.
          S.conflict = null;
          saveNow();
        } else openConflict();
      }, { once: true });
      return;
    }
    let what, detail;
    if (c.kind === 'project') {
      const p = findProject(c.id);
      what = `‘${esc(p?.name || '지원서')}’`;
      detail = `<p class="small muted">다른 쪽 마지막 저장: ${esc(fmtTime(c.server.updatedAt))}</p>${p ? conflictRows(p, c.server) : ''}`;
    } else {
      const d = LISTS[c.kind];
      what = d.label;
      detail = `<p class="small">이 화면 ${S[d.items].length}개 · 다른 쪽 ${(c.server || []).length}개</p>`;
    }
    openModal(`
      <div class="modal-head"><h3>다른 곳에서 먼저 수정됐어요</h3></div>
      <p>${what}을(를) 다른 컴퓨터(또는 다른 창)에서 이 화면보다 나중에 저장했습니다. 어느 쪽을 쓸까요?</p>
      ${detail}
      <p class="f-hint">${c.kind === 'project' ? '양쪽 지원서를 메모·문항 설정과 함께 <b>전체 읽기 → 보관본</b>에 남깁니다. 바뀐 본문은 문항별 수정 기록에서도 확인할 수 있습니다.' : '다른 쪽 목록은 데이터 폴더의 <code>trash/</code>에 통째로 보관됩니다.'}</p>
      <div class="modal-foot">
        <button class="btn" data-act="conflict-mine">이 화면 버전으로 덮어쓰기</button>
        <button class="btn primary" data-act="conflict-theirs">다른 쪽 버전 불러오기</button>
      </div>`, { locked: true });
  }

  async function resolveConflict(keepMine) {
    const c = S.conflict;
    if (!c || savingLists.has(c.kind)) return;
    try {
      if (c.kind === 'project') {
        const p = findProject(c.id);
        if (keepMine && p) {
          const saved = await api('PUT', `/projects/${c.id}?force=1`, savePayload(p));
          p.updatedAt = saved.updatedAt;
        } else if (p) {
          WorkspaceState.applyProject(p, c.server);
        }
        S.dirty.delete(c.id);
        pasteRecords.delete(c.id);
        drafts.clear(c.id);
      } else {
        const d = LISTS[c.kind];
        if (keepMine) {
          S[d.dirty] = false;
          savingLists.add(c.kind);
          try {
            const r = await api('PUT', `${d.url}?force=1`, listPayload(c.kind));
            acknowledgeList(c.kind, r.version);
          } catch (e) {
            S[d.dirty] = true;
            throw e;
          } finally { savingLists.delete(c.kind); }
        } else {
          WorkspaceState.setList(c.kind, c.server || [], c.version);
          S[d.dirty] = false;
          drafts.clearList(c.kind);
          // 서버 쪽을 선택한 경우에도 이전 창의 임시본은 직접 지우기 전까지 보관한다.
          recovery.finishList(c.kind, false);
        }
      }
    } catch (e) {
      toast('처리하지 못했습니다: ' + e.message, 'error');
      return;
    }
    S.conflict = null;
    closeModal();
    lastSaved = Date.now();
    setSaveState(S.dirty.size || anyListDirty() ? 'dirty' : 'saved');
    render();
    toast(keepMine ? '이 화면 버전으로 저장했습니다' : '다른 쪽 버전을 불러왔습니다');
    saveAll();
  }

  // ---------- 창 전환 · 종료 ----------

  // 창으로 돌아올 때·주기적으로, 다른 컴퓨터가 바꾼 내용을 불러옴 (이 화면에서 고치는 중이 아닐 때만)
  // 끝까지 확인했으면 true. quiet: 부르는 쪽에서 따로 알린다.
  let refreshing = false;
  async function refreshFromServer(quiet) {
    if (refreshing || S.conflict || document.visibilityState !== 'visible') return;
    if (hasPendingWrites() || $('#modal-root').children.length || busyTyping(1500)) return;
    refreshing = true;
    try {
      const revision = editRevision;
      await Promise.all([saveChain, ...Object.values(listChains)]);
      const { projects, info, mats, specs } = await loadWorkspace();
      if (![mats, specs, { dataDir: info.dataDir, folderId: info.sync?.folderId || '' }].every(sameListFolder)) {
        return toast('자료 폴더가 바뀌었습니다. 새로고침해 주세요.', 'error');
      }
      // 불러오는 사이에 입력이 시작됐으면 이번엔 건너뜀
      if (revision !== editRevision || hasPendingWrites() || S.conflict || $('#modal-root').children.length || composing) return;
      let changed = WorkspaceState.refresh({ projects, info, mats, specs });
      if (SpecFiles.setCounts(specs.files, specs.fileVersions) && S.route.view === 'specs') {
        if (!curSpec()) changed = true;
        else if (!changed) SpecFiles.load(curSpec().id, true);
      }
      if (changed) {
        const ed = $('#ed');
        const sel = ed && document.activeElement === ed ? [ed.selectionStart, ed.selectionEnd] : null;
        render();
        const ed2 = $('#ed');
        if (sel && ed2) { ed2.focus(); ed2.setSelectionRange(...sel); }
        if (quiet !== true) toast('다른 곳에서 바뀐 내용을 불러왔습니다');
      }
      return true;
    } catch (error) {
      if (error.data?.folderChanged) toast('자료 폴더가 바뀌었습니다. 새로고침해 주세요.', 'error');
      // 서버가 잠깐 꺼져 있으면 다음에 다시
    } finally {
      refreshing = false;
    }
  }
  // 주기적으로 묻지는 않음: 기기 연동 중에 자리를 비운 컴퓨터의 열린 창이 데이터를 계속 붙잡지 않게
  window.addEventListener('focus', refreshFromServer);

  window.addEventListener('beforeunload', (e) => {
    const c = S.current;
    let warn = hasPendingWrites();
    if (c?.qid && S.edited.has(`${c.pid}/${c.qid}`)) {
      const q = curQuestion();
      if (q && !versions.queueAutoHistory(c.pid, q, true)) warn = true;
    }
    if (warn) {
      let unsent = 0;
      for (const id of S.dirty) {
        if (savingProjects.has(id)) continue;
        const p = findProject(id);
        // 못 보냈으면 최신 본문을 임시본에 다시 적어 둔다. 다음에 열면 '임시본 복구' 안내가 뜬다.
        if (p && !beacon('/api/projects/' + id, savePayload(p))) { unsent++; keepDraft(p); }
      }
      for (const [k, d] of Object.entries(LISTS)) {
        if (!S[d.dirty]) continue;
        // 이미 저장 중이면 옛 버전으로 중복 전송하지 않는다. 전송이 접수돼도 사본은 유지한다.
        if (!recovery.matchesSource(k)) keepListDraft(k);
        if (!savingLists.has(k) && S.conflict?.kind !== k && !beacon('/api' + d.url, listPayload(k))) unsent++;
      }
      if (unsent) {
        // 닫기를 취소하고 머무르면 이 창에서 평소처럼 다시 저장한다.
        setTimeout(() => {
          toast('창을 닫는 동안 보내지 못한 변경이 있어 다시 저장합니다.', 'error');
          saveAll();
        }, 0);
      }
      e.preventDefault();
      e.returnValue = '';
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveAll();
    else refreshFromServer();
  });

  Object.assign(ACTIONS, {
    'conflict-mine': () => resolveConflict(true),
    'conflict-theirs': () => resolveConflict(false),
    'conflict-open': () => openConflict(),
  });

  return Object.freeze({
    markDirty, saveNow, saveAll, hasPendingWrites, requireSaved, setSaveState,
    liveItems, insertListItem, markListDirty, markMatDirty, saveList,
    loadRecoveryDrafts, recoverListDrafts, listRecoveryButton, recoveryBanner, refreshFromServer, busyTyping, clearDraft: drafts.clear,
    leaveCurrent, rememberPaste, renderHistTab, refreshHistory, checkpoint, submitCheckpoint,
  });
})();

// 소재·자격·첨삭·비교·동기화 화면에서 공유하는 저장 명령.
const {
  markDirty, saveNow, saveAll, hasPendingWrites, requireSaved, setSaveState,
  liveItems, markListDirty, markMatDirty, saveList, refreshHistory,
} = EditorSave;
