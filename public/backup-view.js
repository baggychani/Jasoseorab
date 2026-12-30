'use strict';

// 선택한 파일과 검사 결과는 이 화면이 열린 동안만 유지한다.
const renderBackup = (() => {
  const types = { projects: '지원서', materials: '소재', specs: '자격·스펙', files: '첨부파일' };
  const filters = { all: '전체', changed: '내용 다름', backupOnly: '백업에만 있음', currentOnly: '현재에만 있음', same: '동일' };
  const ranks = Object.keys(filters);
  const date = time => new Date(time).toLocaleString('ko-KR', {
    year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
  const archiveIcon = `<svg class="zip-icon" viewBox="0 0 60 60" fill="none" stroke="#243e83" stroke-width="2" stroke-linejoin="round" aria-hidden="true">
    <path d="M8 20V13a4 4 0 0 1 4-4h12l6 6h18a4 4 0 0 1 4 4v28H8Z" fill="#ffce71"/>
    <rect x="16" y="6" width="28" height="37" rx="3" fill="#fffefa"/>
    <path d="M28 7v15m4-15v15" stroke-dasharray="3 3" stroke-dashoffset="2"/>
    <path d="M6 25h48a2 2 0 0 1 2 2l-4 20q-.6 4-5 4H13q-4.4 0-5-4L4 27a2 2 0 0 1 2-2Z" fill="#ffde90"/>
    <circle cx="31" cy="37" r="9" fill="#e8edff"/><path d="m38 44 9 9" stroke-width="5" stroke-linecap="round"/>
    <path d="m27 37 3 3 5-6" stroke-linecap="round"/>
  </svg>`;

  // 왼쪽 메뉴에 있는 두 그림과 같은 크기로 원고와 클립을 그린다.
  const kindArt = {
    projects: `<svg viewBox="0 0 40 40" aria-hidden="true" stroke="#172854" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round">
      <g transform="rotate(-9 18 20)">
        <path fill="#5874e4" d="M7 8h20v27H7q-2 0-2-2V10q0-2 2-2Z"/>
        <path fill="#fffef6" d="M9 5q0-2 2-2h13l6 6v21q0 2-2 2H9Z"/>
        <path fill="#a5b9ff" d="M24 3v6h6Z"/>
        <path stroke="#3955b0" stroke-width="2.5" d="M14 11h5m-5 5h10m-10 5h6"/>
      </g>
      <g transform="rotate(36 29 24)">
        <path fill="#ffd165" d="M26 13h7v18l-3.5 5-3.5-5Z"/>
        <path fill="#ffac47" d="M26 17v-4q0-2 2-2h3q2 0 2 2v4Z"/>
        <path fill="#fff4dd" d="M26 30h7l-3.5 6Z"/>
        <path stroke="#fff6c5" stroke-width="1.4" d="M28.5 20v7"/>
      </g>
    </svg>`,
    materials: '<img src="/nav-materials-72.png" alt="" draggable="false">',
    specs: '<img src="/nav-specs-72.png" alt="" draggable="false">',
    files: `<svg viewBox="0 0 40 40" aria-hidden="true" stroke="#172854" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round">
      <path fill="#5874e4" d="M7 9q0-2 2-2h10l4 4h11q2 0 2 2v18q0 2-2 2H9q-2 0-2-2Z"/>
      <g transform="rotate(-8 17 23)">
        <rect x="4" y="12" width="26" height="23" rx="2" fill="#fffef6"/>
        <path fill="#ffda78" d="M8 16h18v13H8Z"/>
        <circle cx="21.5" cy="20" r="2.1" fill="#fffef6" stroke="none"/>
        <path fill="#819cf6" d="m8 26 6-5 5 5 3-2 4 3v2H8Z" stroke-width="1.4"/>
      </g>
      <path fill="none" stroke-width="3.8" d="M23 17V8a5 5 0 0 1 10 0v11a3 3 0 0 1-6 0V9"/>
      <path fill="none" stroke="#ffca4d" stroke-width="1.8" d="M23 17V8a5 5 0 0 1 10 0v11a3 3 0 0 1-6 0V9"/>
    </svg>`,
  };

  function projectInfo(p) {
    const dates = Object.entries(JasoProjectSchema.dateLabels)
      .filter(([key]) => p[key]).map(([key, label]) => label + ' ' + String(p[key]).replace('T', ' '));
    return `<div><div>${esc([p.name, p.role].filter(Boolean).join(' · '))}</div>
      <div class="small muted zip-dates">${[P_STATUS[p.status] || '작성 중', ...dates].map(v => `<span>${esc(v)}</span>`).join('')}</div></div>`;
  }

  function question(q) {
    if (!q) return '<div class="muted">이 문항이 없어요.</div>';
    return `<div><div class="zip-prompt">${esc([q.title, q.prompt].filter(Boolean).join('\n'))}</div>
      <div class="zip-answer">${esc(q.content) || '<span class="muted">작성한 답변이 없어요.</span>'}</div></div>`;
  }

  function previewHtml(backup, current, row) {
    const previous = new Map(backup.questions.map(q => [q.id, q]));
    const live = new Map(current?.questions.map(q => [q.id, q]));
    const ids = new Set([...previous.keys(), ...live.keys()]);
    const pair = (left, right) => `<div class="zip-pair"><section><h4>백업</h4>${left}</section>${current ? `<section><h4>현재</h4>${right}</section>` : ''}</div>`;
    return `<div class="modal-head"><h3>지원서 미리보기</h3>${reviewClose}</div>
      <div class="zip-reading">
        ${backup.currentWarning ? `<p class="small">${esc(backup.currentWarning)}</p>` : ''}
        ${pair(projectInfo(backup), current && projectInfo(current))}
        ${[...ids].map((id, index) => {
          const a = previous.get(id), b = live.get(id);
          const changed = current && (!a || !b || ['title', 'prompt', 'content'].some(k => (a[k] || '') !== (b[k] || '')));
          return `<details ${index ? '' : 'open'}><summary>${index + 1}번 문항${changed ? ' · 내용 다름' : ''}</summary>
            ${pair(question(a), question(b))}</details>`;
        }).join('')}
        <p class="small">원본을 유지하고 수정 기록${row.fileCount ? `과 첨부파일 ${fmt(row.fileCount)}개를` : '을'} 함께 복구합니다.
          현재 자료와 일치하는 소재만 연결합니다.</p>
      </div>
      <div class="modal-foot"><button class="btn" data-act="modal-close">닫기</button>
        <span class="grow"></span><button class="btn primary" id="zip-restore">사본으로 복구</button></div>`;
  }

  return function renderBackup() {
    const main = $('#main');
    if ($('.backup-view', main)) return;
    main.innerHTML = `<div class="page backup-view">
      <header class="page-head">
        <h1>백업 검사·복구</h1>
        <button class="link-btn" data-act="export-all">백업 만들기</button>
      </header>
      <input type="file" accept=".zip,application/zip" id="zip-input" hidden>
      <div class="zip-drop">
        ${archiveIcon}
        <div class="zip-info">
          <span id="zip-name">전체 백업 ZIP을 여기에 놓으세요</span>
          <div id="zip-meta" class="small muted" role="status">이 컴퓨터에서만 검사합니다.</div>
          <div id="zip-actions" hidden>
            <a href="#/backup" id="zip-extract" aria-haspopup="dialog">전체 백업을 별도 폴더에서 열기<svg width="14" height="14" viewBox="0 0 16 16"
              fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12 12 4M5 4h7v7"/></svg></a>
            <button class="link-btn" id="zip-recheck">다시 검사</button>
          </div>
        </div>
        <button class="btn primary" id="zip-pick">ZIP 선택</button>
      </div>
      <div class="zip-status" role="status"></div>
      <div class="zip-result" role="status"></div>
      <div class="zip-comparison"></div>
    </div>`;
    const root = $('.backup-view', main);
    const input = $('#zip-input', root), pick = $('#zip-pick', root), zone = $('.zip-drop', root);
    const status = $('.zip-status', root), result = $('.zip-result', root), comparison = $('.zip-comparison', root);
    const actions = $('#zip-actions', root);
    let file, report, busy = false, kind = 'projects', filter = 'all', query = '', limit = 50;

    const active = () => root.isConnected && S.route.view === 'backup';
    function upload(action, id) {
      const params = new URLSearchParams();
      if (action !== 'inspect') params.set('digest', report.digest);
      if (id) params.set('projectId', id);
      return api('POST', '/backup/' + action + (params.size ? '?' + params : ''), file.slice(0, file.size, 'application/zip'));
    }

    async function run(message, work) {
      if (busy || !active()) return;
      busy = pick.disabled = comparison.inert = actions.inert = true;
      status.textContent = message;
      status.classList.remove('warning');
      try {
        await work();
        status.textContent = '';
      } catch (e) {
        status.classList.add('warning');
        status.textContent = e.message;
        if (active()) status.scrollIntoView({ block: 'nearest' });
        else toast(e.message, 'error');
      } finally {
        busy = pick.disabled = comparison.inert = actions.inert = false;
      }
    }

    function inspect(chosen) {
      if (!chosen) return;
      return run('파일 구성과 손상 여부를 검사하고 있어요…', async () => {
        report = null;
        file = chosen;
        actions.hidden = true;
        comparison.replaceChildren();
        result.replaceChildren();
        $('#zip-name', root).textContent = chosen.name;
        $('#zip-meta', root).textContent = '검사 중';
        pick.textContent = '다른 ZIP 선택';
        pick.className = 'link-btn';
        zone.classList.add('compact');
        try {
          if (!/\.zip$/i.test(chosen.name)) throw new Error('자소서랍에서 만든 전체 백업 ZIP을 선택해 주세요.');
          report = await upload('inspect');
        } catch (e) {
          $('#zip-meta', root).textContent = e.status === 422 ? '손상되었거나 지원하지 않는 백업' : '검사하지 못했어요';
          throw e;
        }
        if (!active()) return;
        $('#zip-meta', root).textContent = date(report.createdAt) + ' 생성 · ✓ 검사 통과';
        actions.hidden = false;
        kind = 'projects';
        showComparison();
      });
    }

    function showComparison() {
      filter = 'all';
      query = '';
      limit = 50;
      comparison.innerHTML = `${report.warnings.map(x => `<p class="warning">${esc(x)}</p>`).join('')}
        <div class="zip-kinds" role="group" aria-label="백업 자료 종류">${Object.entries(types).map(([key, name]) =>
          `<button data-zip-kind="${key}" aria-pressed="${kind === key}" title="백업에 담긴 ${name} ${fmt(report.counts[key])}개">${kindArt[key]}${name}</button>`).join('')}</div>
        <div class="zip-toolbar">
          <div class="zip-filters" role="group" aria-label="현재 자료와 비교">${ranks.map(key =>
            `<button data-zip-filter="${key}" aria-pressed="${key === filter}">${filters[key]}</button>`).join('')}</div>
          <input type="search" id="zip-search" placeholder="이름 검색" aria-label="이름 검색"></div>
        <div class="zip-list"></div>`;
      $('#zip-search', root).oninput = e => {
        query = e.target.value.trim().toLocaleLowerCase();
        limit = 50;
        drawRows();
      };
      drawRows();
    }

    function drawRows() {
      const all = report.changes[kind];
      const rows = [];
      for (const item of all) {
        if (filter !== 'all' && item.state !== filter) continue;
        if (query && ![item.name, item.currentName, item.ownerName].some(s => s?.toLocaleLowerCase().includes(query))) continue;
        rows.push(item);
      }
      const list = $('.zip-list', root);
      rows.sort((a, b) => ranks.indexOf(a.state) - ranks.indexOf(b.state));
      list.innerHTML = rows.slice(0, limit).map((row, i) => {
        const project = kind === 'projects';
        const detail = project ? [row.questionCount && `문항 ${fmt(row.questionCount)}개`,
          row.fileCount && `첨부 ${fmt(row.fileCount)}개`].filter(Boolean).join(' · ') : row.ownerName;
        const open = project && row.state !== 'currentOnly';
        return `<div class="zip-row">
          <span class="zip-state ${row.state}">${filters[row.state]}</span>
          <div><div>${esc(row.name)}</div>${row.currentName ? `<div class="small muted">현재 이름 · ${esc(row.currentName)}</div>` : ''}
            ${detail ? `<div class="small muted">${esc(detail)}</div>` : ''}</div>
          ${open ? `<button class="link-btn" data-zip-preview="${i}" aria-haspopup="dialog">미리보기</button>` : ''}
        </div>`;
      }).join('') || '<p class="small muted">해당하는 자료가 없어요.</p>';
      if (rows.length > limit) list.insertAdjacentHTML('beforeend', `<button class="link-btn" id="zip-more">${fmt(rows.length - limit)}개 남음 · 더 보기</button>`);
      list.onclick = e => {
        const button = e.target.closest('button');
        if (!button) return;
        if (button.id === 'zip-more') { limit += 50; drawRows(); }
        else preview(rows[button.dataset.zipPreview]);
      };
    }

    function preview(row) {
      run('백업에서 문항을 읽고 있어요…', async () => {
        const p = await upload('preview', row.id);
        if (!active() || $('#app').inert) return;
        openModal(previewHtml(p, p.current, row), { wide: true });
        $('#zip-restore').onclick = () => {
          closeModal();
          run('지원서 사본을 만들고 있어요…', async () => {
            await requireSaved();
            if (!active()) return;
            const data = await upload('restore', row.id);
            const restored = WorkspaceState.addProject(data.project);
            renderNav();
            setSaveState(S.saveState);
            Calendar.check();
            if (!active()) return toast('백업에서 지원서 사본을 복구했습니다.');
            result.innerHTML = `<div>‘${esc(restored.name)}’ 사본을 만들었어요.${data.fileCount ? ` 첨부파일 ${fmt(data.fileCount)}개를 복구했어요.` : ''}
              ${data.unlinked ? `일치하지 않는 소재 연결 ${fmt(data.unlinked)}개는 제외했어요.` : ''}
              ${data.urlRemoved ? '유효하지 않은 지원 페이지 링크는 제외했어요.' : ''}</div>
              <a class="btn small" href="#/p/${encodeURIComponent(restored.id)}">사본 열기</a>`;
            result.scrollIntoView({ block: 'nearest' });
            // 사본만 추가했으므로 대용량 ZIP 전체를 다시 보내지 않는다.
            const { projects, files } = report.changes;
            projects.push({ id: restored.id, name: restored.name, state: 'currentOnly',
              questionCount: restored.questions.length, fileCount: data.fileCount });
            const attachments = files.filter(f => f.state !== 'currentOnly' && f.id.startsWith(row.id + '/'));
            for (const f of attachments) {
              files.push({ ...f, state: 'currentOnly', id: restored.id + '/' + f.name, ownerName: restored.name });
            }
            drawRows();
          });
        };
      });
    }

    function askExtract() {
      openModal(`<div class="modal-head"><h3>전체 백업을 별도 폴더에 풀까요?</h3>${reviewClose}</div>
        <p>이 컴퓨터의 data-backups 아래 새 폴더를 만들어요. 현재 자료와 연결 폴더는 그대로 유지됩니다.</p>
        <p class="f-hint">증빙서류, 휴지통, 수정 기록까지 암호화되지 않은 상태로 저장됩니다.</p>
        <div class="modal-foot"><span class="grow"></span><button class="btn" data-act="modal-close">취소</button>
          <button class="btn primary" id="zip-confirm">별도 폴더에 풀기</button></div>`);
      $('#zip-confirm').onclick = () => {
        closeModal();
        run('새 폴더에 파일을 풀고 있어요…', async () => {
          const data = await upload('extract');
          if (!active()) return toast('전체 백업을 data-backups 아래 새 폴더에 풀었습니다.');
          result.innerHTML = `<div>전체 백업을 별도 폴더에 풀었어요.<div class="small">${esc(data.path)}</div></div>
            <button class="btn small" id="zip-open">폴더 열기</button>`;
          $('#zip-open', root).onclick = () => run('폴더를 여는 중…', () => api('POST', '/backup/open?token=' + encodeURIComponent(data.token)));
          result.scrollIntoView({ block: 'nearest' });
        });
      };
    }

    comparison.addEventListener('click', e => {
      const { zipKind, zipFilter } = e.target.closest('button')?.dataset || {};
      if (zipKind && kind !== zipKind) {
        kind = zipKind;
        showComparison();
        $(`[data-zip-kind="${kind}"]`, root).focus({ preventScroll: true });
      }
      if (zipFilter) {
        filter = zipFilter;
        for (const option of $$('[data-zip-filter]', root)) option.setAttribute('aria-pressed', option.dataset.zipFilter === filter);
        limit = 50;
        drawRows();
      }
    });
    $('#zip-extract', root).onclick = e => { e.preventDefault(); askExtract(); };
    $('#zip-recheck', root).onclick = () => inspect(file);
    pick.onclick = () => input.click();
    input.onchange = () => { inspect(input.files[0]); input.value = ''; };
    root.ondragover = e => { e.preventDefault(); if (!busy) zone.classList.add('dragging'); };
    root.ondragleave = e => { if (!root.contains(e.relatedTarget)) zone.classList.remove('dragging'); };
    root.ondrop = e => {
      e.preventDefault();
      zone.classList.remove('dragging');
      inspect(e.dataTransfer.files[0]);
    };
  };
})();
