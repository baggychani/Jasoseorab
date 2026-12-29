'use strict';

// 수정 기록의 전송 순서, 이전 창의 미전송 기록, 버전 탭과 수동 저장을 한 곳에서 관리한다.
function createEditorHistory({ drafts, saveNow, beacon, onSaved, updateHistoryState }) {
  const savingVersions = new Set();
  const pendingHistory = [];
  let historyFlush, historyRetry, historyError = '';
  const historyChoices = new Map();

  function recoverHistory(sources) {
    for (const source of sources) {
      const record = source.value;
      if (!findProject(record.pid)?.questions.some(q => q.id === record.qid)) continue;
      if (source.legacy || !source.verified) {
        const key = record.pid + '/' + record.qid;
        if (!historyChoices.has(key)) historyChoices.set(key, []);
        historyChoices.get(key).push(source);
      } else pendingHistory.push({ record, source });
    }
    flushHistory();
  }

  // 요청을 보낸 뒤 새로 쓴 글까지 '기록 완료'로 지우지 않는다.
  function finishSnapshot(record, question) {
    const q = findProject(record.pid)?.questions.find(x => x.id === record.qid);
    if (q && q === question && q.updatedAt === record.updatedAt && q.content === record.content) {
      WorkspaceState.markEdited(record.pid, record.qid, false);
    }
  }

  function queueAutoHistory(pid, q, leaving = false) {
    if (pendingHistory.some(({ record }) => record.pid === pid && record.qid === q.id &&
      record.content === q.content && record.updatedAt === q.updatedAt)) return true;
    const record = { id: uid(), t: Date.now(), pid, qid: q.id, content: q.content, updatedAt: q.updatedAt };
    const stored = drafts.queue(record);
    pendingHistory.push({ record, question: q });
    if (leaving) {
      // sendBeacon의 true는 전송 접수다. 서버 확인 전까지 사본을 남기고, 종료를 취소하면 이 창에서 재시도한다.
      const sent = beacon(`/api/projects/${pid}/history/${q.id}`, { type: 'auto', content: q.content });
      setTimeout(flushHistory, 0);
      return stored || sent;
    }
    flushHistory();
    return stored;
  }

  // 이탈 직전 본문은 별도로 보관한다. 같은 문항의 동일한 본문은 서버에서 합친다.
  function flushHistory() {
    if (historyFlush || !pendingHistory.length) return historyFlush;
    clearTimeout(historyRetry);
    updateHistoryState();
    const run = async () => {
      // 같은 문항 안에서는 순서를 유지하고, 실패한 문항만 다음 시도로 넘긴다.
      const blocked = new Set();
      for (let i = 0; i < pendingHistory.length;) {
        const { record, source, question } = pendingHistory[i];
        const key = record.pid + '/' + record.qid;
        if (blocked.has(key)) { i++; continue; }
        try {
          if (!source || drafts.unchanged(source)) {
            await api('POST', `/projects/${record.pid}/history/${record.qid}`, { type: 'auto', content: record.content });
            if (source) drafts.remove(source);
            else drafts.acknowledge(record);
            finishSnapshot(record, question);
            onSaved();
          }
          pendingHistory.splice(i, 1);
        } catch (error) {
          blocked.add(key);
          i++;
          if (!historyError) toast('일부 문항의 수정 기록을 다시 저장하고 있습니다.', 'error');
          historyError = (question?.title || '문항 수정 기록') + ' · ' + error.message;
        }
      }
      if (blocked.size) historyRetry = setTimeout(flushHistory, 5000);
      else historyError = '';
    };
    historyFlush = run().finally(() => {
      historyFlush = null;
      updateHistoryState();
    });
    return historyFlush;
  }

  // 문항을 벗어날 때(다른 문항/화면 이동) 작성 세션 기록 남기기
  async function leaveCurrent() {
    const c = S.current;
    if (!c || !c.qid) return;
    await saveNow();
    const key = `${c.pid}/${c.qid}`;
    if (!S.edited.has(key)) return;
    const q = findProject(c.pid)?.questions.find((x) => x.id === c.qid);
    if (q) queueAutoHistory(c.pid, q);
  }

  // --- 수정 기록 탭
  async function renderHistTab(body) {
    const p = curProject(), q = curQuestion();
    const prior = $('#hist-list', body);
    if (prior) {
      // 붙여넣기 저장 응답이 와도 사용자가 입력 중인 버전 이름과 커서를 유지한다.
      const next = prior.cloneNode(false);
      next.innerHTML = '<li class="muted small">불러오는 중…</li>';
      prior.replaceWith(next);
    } else body.innerHTML = `
      <form class="hist-actions" data-form="checkpoint">
        <input name="label" aria-label="현재 버전 이름" placeholder="버전 이름 (선택)" maxlength="100">
        <button class="btn small primary" type="submit">버전 저장</button>
      </form>
      <p class="f-hint">같은 글은 한 번만 저장됩니다. 별표로 상단에 고정하고 기록을 눌러 현재 글과 비교하세요.</p>
      <ol class="hist-list" id="hist-list"><li class="muted small">불러오는 중…</li></ol>`;
    const list = $('#hist-list', body);
    const isCurrent = () => list.isConnected && p === curProject() && q === curQuestion();
    let entries;
    try {
      await Promise.all([saveNow(), flushHistory()]);
      if (!isCurrent()) return;
      entries = await api('GET', `/projects/${p.id}/history/${q.id}`);
    } catch (e) {
      if (isCurrent()) list.innerHTML = `<li class="muted small">기록을 불러오지 못했습니다: ${esc(e.message)}</li>`;
      return;
    }
    if (!isCurrent()) return;
    S.history = { p, q, list, entries };
    drawHistory(S.history);
  }

  function showMatchingVersion(history) {
    const match = history.matches.get(history.q.content);
    if (history.match === match) return;
    if (history.match) history.match.hidden = true;
    if (match) match.hidden = false;
    history.match = match;
  }

  function drawHistory(history) {
    const { p, q, list, entries } = history;
    history.matches = new Map();
    history.match = null;
    // 폴더 또는 창 종료를 확인하지 못한 기록은 본문을 보여 주고 사용자가 고른 것만 추가한다.
    const choices = historyChoices.get(p.id + '/' + q.id) || [];
    const review = choices.map(({ value, legacy }, index) => `
      <li class="hist-review">
        <details>
          <summary>미전송 기록 · ${fmtTime(value.t)}</summary>
          <p>${legacy ? '이전 버전에서 남긴 기록으로 원래 폴더를 확인할 수 없습니다.' : '다른 창이 아직 사용 중일 수 있습니다.'} 저장하면 이 문항의 수정 기록에만 추가됩니다.</p>
          <div class="hist-preview">${esc(value.content) || '(빈 글)'}</div>
          <button class="btn small" data-act="history-keep" data-index="${index}">수정 기록에 저장</button>
          ${deleteButton('history-discard', '미전송 기록 삭제', { data: { index }, iconOnly: true })}
        </details>
      </li>`).join('');
    if (!entries.length) {
      list.innerHTML = review || '<li class="muted small">아직 기록이 없습니다. 쓰기 시작하면 자동으로 쌓입니다.</li>';
      return;
    }
    const pinned = entries.filter(h => h.starred);
    const others = entries.filter(h => !h.starred);
    function card(h) {
      const v = measure(h.content, q.limit);
      const name = h.name ?? (h.type === 'manual' ? h.label : '');
      const star = h.starred ? '상단 고정 해제' : '별표로 상단 고정';
      const edit = name ? '버전 이름 변경' : '버전 이름 붙이기';
      const desc = esc(name || fmtTime(h.t));
      return `<li class="hist-row${h.starred ? ' pinned' : ''}" data-snap="${esc(h.id)}">
        <button class="hist-item" data-act="open-snap">
          <span class="hi-top"><span class="hi-time">${fmtTime(h.t)}</span><span class="snap-type st-${esc(h.type)}">${esc(SNAP_TYPE[h.type] || h.type)}</span></span>
          ${name ? `<span class="hi-label" title="${esc(name)}">${esc(name)}</span>` : ''}
          ${h.type !== 'manual' && h.label ? `<span class="hi-reason">${esc(h.label)}</span>` : ''}
          <span class="hi-sub">${fmt(v)}${UNIT_LABEL[q.limit.unit]}<span class="hi-current" hidden> · 현재와 같음</span> — ${esc(h.content.slice(0, 40).replace(/\s+/g, ' '))}${h.content.length > 40 ? '…' : ''}</span>
        </button>
        <div class="hist-tools">
          <button class="icon-btn" data-act="rename-snap" title="${edit}" aria-label="${edit} · ${desc}">${toolIcon('edit')}</button>
          <button class="icon-btn hi-star" data-act="star-snap" title="${star}" aria-label="${star} · ${desc}" aria-pressed="${!!h.starred}">
            <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" fill="none"><path d="m12 2 3 6.5 7 1-5 5 1.2 7L12 18l-6.2 3.5 1.2-7-5-5 7-1z"/></svg>
          </button>
        </div>
      </li>`;
    }
    const heading = text => `<li class="hist-heading">${text}</li>`;
    list.innerHTML = review + (pinned.length ? heading('고정한 버전') + pinned.map(card).join('') : '') +
      (pinned.length && others.length ? heading('그 외 버전') : '') + others.map(card).join('');
    const ordered = [...pinned, ...others];
    $$('.hi-current', list).forEach((el, i) => history.matches.set(ordered[i].content, el));
    showMatchingVersion(history);
  }

  async function resolveHistory(button, keep) {
    const h = S.history;
    if (!h?.list.contains(button) || h.p !== curProject() || h.q !== curQuestion()) return;
    const key = h.p.id + '/' + h.q.id, choices = historyChoices.get(key);
    const index = Number(button.dataset.index), source = choices?.[index];
    if (!source) return;
    choices.splice(index, 1);
    if (!choices.length) historyChoices.delete(key);
    if (!drafts.unchanged(source)) toast('다른 창에서 이미 처리했거나 변경했습니다.', 'error');
    else if (keep) pendingHistory.push({ record: source.value, source });
    else drafts.remove(source);
    drawHistory(h);
    if (keep) {
      await flushHistory();
      if (S.history === h) refreshHistory();
    }
  }

  function refreshHistory() {
    S.history = null;
    if (S.prefs.tab === 'hist') renderTabBody();
  }

  function checkpoint(label = '', input) {
    const p = curProject(), q = curQuestion();
    if (!q) return;
    // Ctrl+S를 누른 시점의 본문이다. 자동 저장 대기 중 입력된 글은 다음 기록에 남긴다.
    const record = { pid: p.id, qid: q.id, content: q.content, updatedAt: q.updatedAt };
    const request = saveNow().then(() => api('POST', `/projects/${p.id}/history/${q.id}`,
      { type: 'manual', label, content: record.content })).then(({ duplicate, entry }) => {
      finishSnapshot(record, q);
      if (input?.isConnected && input.value.trim() === label) input.value = '';
      onSaved();
      if (duplicate) toast(label ? `기존 버전 이름을 저장했습니다 · ${label}` : `이미 저장된 버전입니다 · ${entry.name || fmtTime(entry.t)}`, '', record);
      else toast(label ? `버전 저장됨: ${label}` : '버전 저장됨', '', record);
      if (curProject() === p && curQuestion() === q) refreshHistory();
      return true;
    }).catch(e => {
      toast('버전 저장 실패: ' + e.message, 'error', record);
    });
    return trackVersion(request);
  }

  function trackVersion(task) {
    const request = task.finally(() => {
      savingVersions.delete(request);
      updateHistoryState();
    });
    savingVersions.add(request);
    updateHistoryState();
    return request;
  }

  function selectSnap(button) {
    const history = S.history;
    if (!history || !history.list.contains(button) || history.p !== curProject() || history.q !== curQuestion()) return;
    const row = button.closest('[data-snap]');
    const h = history.entries.find(entry => entry.id === row.dataset.snap);
    if (!h) return;
    if (button.dataset.act === 'open-snap') return openComparison(history.p, history.q, h);
    if (button.dataset.act === 'star-snap') return trackVersion(changeSnap(history, h, { starred: !h.starred }, row));

    openModal(`<form data-form="rename-snap">
      <div class="modal-head"><h3>${h.name ? '버전 이름 변경' : '버전 이름 붙이기'}</h3><button type="button" class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
      <p class="hi-preview">${fmtTime(h.t)} · ${esc(h.content.slice(0, 80))}${h.content.length > 80 ? '…' : ''}</p>
      <label class="field"><span class="f-label">버전 이름</span><input name="name" value="${esc(h.name)}" maxlength="100" placeholder="예) 첨삭 반영 전"></label>
      ${h.name ? '<p class="f-hint">이름을 비우고 저장하면 이름만 지워집니다.</p>' : ''}
      <div class="modal-foot"><span class="grow"></span><button type="button" class="btn ghost" data-act="modal-close">취소</button><button class="btn primary" type="submit">저장</button></div>
    </form>`);
    const form = $('#modal-root form[data-form="rename-snap"]');
    const input = fv(form, 'name');
    input.select();
    form.onsubmit = async e => {
      e.preventDefault();
      if (form.inert) return;
      const saved = await trackVersion(changeSnap(history, h, { name: input.value.trim() }, form));
      if (!form.isConnected) return;
      if (saved) {
        closeModal({ saved: true });
        focusSnap(history, h, 'rename-snap');
      } else input.focus();
    };
  }

  function focusSnap(history, h, action) {
    if (S.history !== history || !history.list.isConnected) return;
    const row = $$('[data-snap]', history.list).find(el => el.dataset.snap === h.id);
    if (row) $(`[data-act="${action}"]`, row).focus();
  }

  async function changeSnap(history, h, changes, control) {
    const { p, q } = history;
    const source = { pid: p.id, qid: q.id };
    control.inert = true;
    try {
      const { entry } = await api('PUT', `/projects/${p.id}/history/${q.id}/${h.id}`, changes);
      if (p === curProject() && q === curQuestion()) {
        if (S.history === history && history.list.isConnected) {
          Object.assign(h, entry);
          drawHistory(history);
          if ('starred' in changes) focusSnap(history, h, 'star-snap');
        } else refreshHistory();
      }
      if ('name' in changes) toast(entry.name ? '버전 이름을 저장했습니다' : '버전 이름을 지웠습니다', '', source);
      return true;
    } catch (e) {
      toast('수정 기록을 변경하지 못했습니다: ' + e.message, 'error', source);
      return false;
    } finally { control.inert = false; }
  }

  async function submitCheckpoint(form) {
    if (form.inert) return;
    const input = fv(form, 'label');
    if (!form.closest('#modal-root')) return checkpoint(input.value.trim(), input);
    form.inert = true;
    const saved = await checkpoint(input.value.trim(), input);
    if (!form.isConnected) return;
    form.inert = false;
    if (saved) closeModal({ saved: true });
    else input.focus();
  }

  Object.assign(ACTIONS, {
    'history-keep': el => resolveHistory(el, true),
    'history-discard': el => resolveHistory(el, false),
    'open-snap': selectSnap,
    'star-snap': selectSnap,
    'rename-snap': selectSnap,
    checkpoint: () => {
      if (document.body.classList.contains('focus')) {
        openModal(`<form data-form="checkpoint">
          <div class="modal-head"><h3>버전 저장</h3><button type="button" class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
          <label class="field"><span class="f-label">버전 이름</span><input name="label" placeholder="예) 첨삭 반영 전" maxlength="100"></label>
          <div class="modal-foot"><span class="grow"></span><button class="btn primary" type="submit">저장</button></div>
        </form>`);
        return;
      }
      S.prefs.tab = 'hist'; S.prefs.sideHidden = false; savePrefs(); applyLayout(); renderSide();
      setTimeout(() => $('[data-form="checkpoint"] input')?.focus(), 30);
    },
  });

  return Object.freeze({
    recoverHistory, queueAutoHistory, leaveCurrent, renderHistTab, refreshHistory, checkpoint, submitCheckpoint,
    onProjectChange(p) {
      if (S.history?.p === p && S.history.list.isConnected) showMatchingVersion(S.history);
    },
    hasPendingWrites: () => !!(savingVersions.size || pendingHistory.length),
    saveAll: () => Promise.all([flushHistory(), ...savingVersions]),
    get error() { return historyError; },
  });
}
