'use strict';

// 복구 후보와 이전 창의 사본은 이 모듈에서 관리한다. 실제 저장은 평소와 같은 대기열을 거친다.
function createEditorRecovery({ drafts, LISTS, savingProjects, savingLists, recoverHistory, resumeProject, saveNow, resumeListSave }) {
  function projectDraftContent(p) {
    const { name, role, deadline, resultDate, interviewDate, url, memo, memoRich, status, pinned, archivedAt,
      defaultLimit, questions } = normalizeProject({ ...p });
    return JSON.stringify([name, role, deadline, resultDate || '', interviewDate || '', url, memo, memoRich, status,
      pinned, archivedAt ?? null, defaultLimit, questions.map(({ updatedAt, ...q }) => q)]);
  }

  // 구버전 임시본에 없는 항목은 유지한다. 사용자가 비운 일정('')은 그대로 반영한다.
  function draftProject(p, project) {
    return { archivedAt: p.archivedAt, deadline: p.deadline, resultDate: p.resultDate, interviewDate: p.interviewDate, ...project };
  }

  async function loadRecoveryDrafts() {
    const found = await drafts.scan('projects');
    const current = new Map();
    for (const entry of found.drafts) {
      const draft = entry.value, p = findProject(draft.project.id);
      if (!p || !JasoProjectSchema.validQuestions(draft.project.questions, { identified: !entry.legacy })) continue;
      if (!draft.pastes?.length) {
        // 여러 창이 남긴 사본을 대조할 때 같은 지원서 전체를 매번 다시 변환하지 않는다.
        if (!current.has(p)) current.set(p, projectDraftContent(p));
        if (projectDraftContent(draftProject(p, draft.project)) === current.get(p)) {
          if (!entry.legacy && entry.verified) drafts.remove(entry);
          continue;
        }
      }
      if (!S.recoveryDrafts.has(p.id)) S.recoveryDrafts.set(p.id, []);
      S.recoveryDrafts.get(p.id).push(entry);
    }
    recoverHistory(found.history);
  }

  // 같은 폴더에서 서버가 읽어 준 목록과 일치하거나 저장 응답을 받은 사본만 정리한다.
  const listSources = new Map(), listChoices = new Map();
  async function recoverListDrafts() {
    if (!S.dataDir) return false;
    const { lists } = await drafts.scan('lists');
    let started = false;
    for (const [kind, d] of Object.entries(LISTS)) {
      if (S[d.dirty] || savingLists.has(kind) || listSources.has(kind)) continue;
      const choices = [];
      let current;
      for (const entry of lists) {
        if (entry.value.kind !== kind || !drafts.unchanged(entry)) continue;
        if (!entry.legacy && entry.verified) {
          current ??= JSON.stringify(S[kind]);
          if (JSON.stringify(entry.value.list) === current) {
            drafts.remove(entry);
            continue;
          }
        }
        choices.push(entry);
      }
      listChoices.set(kind, choices);
      const [entry] = choices;
      if (choices.length !== 1 || entry.legacy || !entry.verified || entry.value.base !== S[d.ver]) continue;
      toast(`지난번 창을 닫을 때 저장하지 못한 ${d.label} 변경을 이어서 저장합니다`);
      resumeList(choices.pop());
      started = true;
    }
    return started;
  }

  function resumeList(entry) {
    const { kind, base, list } = entry.value;
    listSources.set(kind, entry); // 실패·재시작 때도 원래 창의 사본은 보존한다.
    WorkspaceState.setList(kind, structuredClone(list), base);
    return resumeListSave(kind);
  }

  function finishList(kind, saved) {
    const source = listSources.get(kind);
    if (!source) return;
    if (saved) drafts.remove(source);
    else listChoices.get(kind).push(source);
    listSources.delete(kind);
  }

  function matchesSource(kind) {
    const source = listSources.get(kind);
    return !!source && JSON.stringify(source.value.list) === JSON.stringify(S[kind]);
  }

  function listRecoveryButton(kind) {
    const n = listChoices.get(kind)?.length;
    return n ? `<button class="btn small" data-act="list-drafts" data-kind="${kind}">${LISTS[kind].label} 임시본 ${n}개 확인</button>` : '';
  }

  function openListDrafts({ dataset: { kind } }) {
    const items = listChoices.get(kind);
    if (!items?.length) return;
    const current = new Map(S[kind].map(item => [item.id, item]));
    const rows = items.map(({ value, legacy, verified }, index) => {
      const changed = value.list.filter(item => JSON.stringify(item) !== JSON.stringify(current.get(item.id)));
      const removed = current.size - value.list.filter(item => current.has(item.id)).length;
      const sample = changed.slice(0, 3).map(x => esc(String(x.title || x.name || x.notes || x.id).slice(0, 48))).join(' · ');
      return `<section>
        <h4>${index + 1}. ${fmtTime(value.t)} · ${value.list.length}개</h4>
        ${legacy ? '<p class="banner warn">이전 버전의 임시본으로 원래 폴더를 확인할 수 없습니다.</p>' : ''}
        ${!verified ? '<p class="banner warn">다른 창에서 사용 중일 수 있습니다. 먼저 다른 창을 닫아 주세요.</p>' : ''}
        <p class="small">추가·변경 ${changed.length}개 · 제외 ${removed}개${sample ? '<br>' + sample : ''}</p>
        <div class="modal-foot">
          ${deleteButton('list-draft-discard', '임시본 삭제', { data: { kind, index }, hint: '현재 목록은 유지합니다' })}
          <button class="btn" data-act="list-draft-restore" data-kind="${kind}" data-index="${index}">이 목록으로 복구</button>
        </div></section>`;
    });
    openModal(`<div class="modal-head"><h3>${LISTS[kind].label} 임시본</h3>
      <button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
      <p>선택한 임시본으로 현재 목록 전체를 교체합니다. 다른 임시본은 그대로 남습니다.</p>
      <code class="sy-path block">${esc(S.dataDir)}</code>${rows.join('')}`);
  }

  function resolveListDraft({ dataset: { kind, index } }, restore) {
    const choices = listChoices.get(kind), entry = choices?.[index];
    if (!entry) return;
    if (S[LISTS[kind].dirty] || savingLists.has(kind) || listSources.has(kind) || S.conflict) {
      return toast('먼저 현재 목록의 저장을 마쳐 주세요.', 'error');
    }
    closeModal();
    choices.splice(Number(index), 1);
    if (!drafts.unchanged(entry)) toast('다른 창에서 이 임시본을 변경하거나 처리했습니다.', 'error');
    else if (restore) resumeList(entry);
    else drafts.remove(entry);
    render();
  }

  function recoveryBanner(p) {
    const entries = S.recoveryDrafts.get(p.id);
    const questions = new Map(p.questions.map(q => [q.id, q]));
    const choices = entries.map(({ value: draft, legacy, verified }, index) => {
      const changed = draft.project.questions.find(q => {
        const previous = questions.get(q.id);
        return !previous || q.content !== previous.content || q.memo !== previous.memo;
      });
      const dates = Object.entries(JasoProjectSchema.dateLabels)
        .filter(([key]) => Object.hasOwn(draft.project, key) && draft.project[key] !== (p[key] || ''))
        .map(([key, label]) => label + ' ' + (draft.project[key] || '삭제')).join(' · ');
      const example = String(changed?.content || changed?.memo || dates || draft.project.memo || draft.project.name || '').trim().slice(0, 48);
      const warning = legacy ? '원래 폴더 확인 불가 · ' : !verified ? '다른 창에서 사용 중일 수 있음 · ' : '';
      return `<option value="${index}">${index + 1}. ${warning}${fmtTime(draft.t)} · ${esc(example)}</option>`;
    });
    return `<div class="banner warn" role="status" data-draft-banner>
      <span>서버본과 다른 임시본 ${entries.length}개
        <select aria-label="확인할 임시본" class="chip-select" style="max-width: min(70vw, 25em)">${choices.join('')}</select>
      </span>
      <span><button class="btn small primary" data-act="draft-restore">임시본 복구</button>
      ${entries.some(e => e.legacy || !e.verified) ? '<button class="btn small" data-act="draft-skip" title="선택한 임시본을 그대로 두고 다음 실행 때 다시 확인합니다">이번에는 건너뛰기</button>' : ''}
      ${deleteButton('draft-discard', entries.length > 1 ? '선택한 임시본 삭제' : '임시본 삭제', { hint: '현재 저장된 내용은 유지합니다' })}</span>
    </div>`;
  }

  async function resolveDraft(el, action) {
    const p = curProject(), banner = el.closest('[data-draft-banner]');
    const entries = p && S.recoveryDrafts.get(p.id);
    const index = Number($('select', banner).value), entry = entries?.[index];
    if (!entry || banner.inert) return;
    if (action === 'restore' && (S.dirty.has(p.id) || savingProjects.has(p.id) || S.conflict)) {
      return toast('먼저 현재 지원서의 저장이 끝나야 합니다.', 'error');
    }
    banner.inert = true;
    const valid = drafts.unchanged(entry);
    entries.splice(index, 1);
    if (!entries.length) S.recoveryDrafts.delete(p.id);
    if (!valid) {
      renderProject();
      return toast('다른 창에서 이 임시본을 이미 처리했거나 변경했습니다.', 'error');
    }
    if (action !== 'restore') {
      if (action === 'discard') drafts.remove(entry);
      renderProject();
      return;
    }
    const d = entry.value;
    WorkspaceState.applyProject(p, { ...draftProject(p, d.project), updatedAt: d.project.updatedAt ?? p.updatedAt });
    // 복구 후보의 유일한 사본이 사라지지 않도록 이 창에 복사하거나 서버 저장을 확인한 뒤 정리한다.
    const copied = resumeProject(p, d.pastes);
    if (copied) drafts.remove(entry);
    renderProject();
    await saveNow();
    if (S.conflict?.id === p.id) return;
    if (S.dirty.has(p.id)) toast('임시본을 불러왔습니다. 서버 저장을 재시도 중입니다.', 'error');
    else if (findProject(p.id)) {
      if (!copied) drafts.remove(entry);
      toast('임시본을 복구했습니다');
    }
  }

  function requireResolved() {
    if (S.recoveryDrafts.size) throw new Error('지원서에 남은 임시본을 먼저 확인해 주세요.');
    for (const [k, choices] of listChoices) {
      if (choices.some(entry => !entry.legacy && drafts.unchanged(entry))) throw new Error(`${LISTS[k].label}에 남은 임시본을 먼저 확인해 주세요.`);
    }
  }

  Object.assign(ACTIONS, {
    'draft-restore': el => resolveDraft(el, 'restore'),
    'draft-discard': el => resolveDraft(el, 'discard'),
    'draft-skip': el => resolveDraft(el, 'skip'),
    'list-drafts': openListDrafts,
    'list-draft-restore': el => resolveListDraft(el, true),
    'list-draft-discard': el => resolveListDraft(el, false),
  });

  return Object.freeze({
    loadRecoveryDrafts, recoverListDrafts, listRecoveryButton, recoveryBanner, finishList, matchesSource, requireResolved,
  });
}
