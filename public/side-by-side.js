'use strict';

// 참고 문항은 원본을 가리키는 ID만 갖는다. S.current, 라우팅, 저장과 편집기의 DOM은 건드리지 않는다.
const SideBySide = (() => {
  const DEFAULT_SHARE = 55;
  const questionName = (p, q) => `${p.questions.indexOf(q) + 1}번  ${q.title || '제목 없음'}`;
  const projectDetail = p => [P_STATUS[p.status], p.deadline && String(p.deadline).slice(0, 10) + ' 마감', p.role].filter(Boolean).join(' · ');
  const initialQuestion = (p, index) => p.questions[index] || p.questions.find(q => q.content.trim()) || p.questions[0];
  const source = () => findProject(S.reading.pid);
  const question = p => p?.questions.find(q => q.id === S.reading.qid);
  const scrollKey = () => JSON.stringify([S.reading.pid, S.reading.qid]);

  function leave() {
    Object.assign(S.prefs, S.reading.before);
    S.reading = null;
  }

  // 편집 문항 이동과 서버 새로 고침 때도 같은 참고 문항을 유지한다.
  function reconcile(owner) {
    if (owner?.id === S.reading.owner && owner.questions.length && !S.recoveryDrafts.has(owner.id) && question(source())) return;
    if (owner?.id === S.reading.owner && !question(source())) toast('참고하던 문항이 없어 나란히 보기를 닫았습니다.');
    leave();
    applyLayout();
  }

  function rememberScroll() {
    const text = $('.read-text');
    if (S.reading && text?.clientHeight) S.reading.scroll.set(scrollKey(), text.scrollTop);
  }

  function open(p, q) {
    const owner = curProject();
    if (!owner || !curQuestion() || owner === p || !q || S.recoveryDrafts.has(owner.id)) return;
    if (!S.reading) {
      const { tab, sideHidden, navHidden, layout } = S.prefs;
      S.reading = { owner: owner.id, before: { tab, sideHidden, navHidden, layout },
        scroll: new Map(), share: DEFAULT_SHARE };
      S.prefs.layout = { ...layout };
      if (!navHidden && window.innerWidth < 1000) {
        S.prefs.navHidden = true;
        renderNav();
        setSaveState(S.saveState);
      }
    } else rememberScroll();
    S.reading.pid = p.id;
    S.reading.qid = q.id;
    S.prefs.sideHidden = true;
    applyLayout();
    mount();
    renderSide();
    $('#ed').focus({ preventScroll: true });
  }

  function close() {
    if (!S.reading) return;
    const navChanged = S.prefs.navHidden !== S.reading.before.navHidden;
    leave();
    $('.proj').classList.remove('reading');
    $('.read-pane').remove();
    $('.read-divider').remove();
    markSource();
    applyLayout();
    if (navChanged) { renderNav(); setSaveState(S.saveState); }
    renderSide();
    $('#ed').focus({ preventScroll: true });
  }

  function markSource() {
    for (const button of $$('.read-next')) {
      button.setAttribute('aria-pressed', String(button.dataset.pid === S.reading?.pid));
    }
  }

  // 제목을 아는 경우 지원서별로, 본문 일부만 기억하면 그 문항을 바로 찾는다.
  function choices(projects, index, query) {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = text => {
      const lower = text.toLowerCase();
      return words.every(word => lower.includes(word));
    };
    const results = [];
    for (const p of projects) {
      const name = `${p.name} ${p.role}`;
      if (!p.questions.length) continue;
      if (matches(name)) results.push({ p, q: initialQuestion(p, index) });
      else p.questions.forEach((q, i) => {
        if (matches(`${name} ${i + 1}번 ${q.title} ${q.prompt} ${q.content}`)) results.push({ p, q });
      });
    }
    return results;
  }

  function picker() {
    const owner = curProject(), index = owner.questions.indexOf(curQuestion());
    const others = sortProjects(S.projects.filter(p => p !== owner && p.questions.length));
    openModal(`<div class="modal-head"><h3>옆에 열 지원서</h3>
      <button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
      ${others.length ? `<input id="read-search" type="search" aria-label="지원서, 문항, 답변 검색" placeholder="지원서 이름, 문항, 답변으로 검색">
        <div class="read-results"></div>` : '<p class="muted">문항이 있는 다른 지원서가 생기면 여기에 표시됩니다.</p>'}`);
    if (!others.length) return;
    const input = $('#read-search'), list = $('.read-results');
    function filter() {
      list.innerHTML = choices(others, index, input.value).map(({ p, q }) => {
        return `<button data-act="read-next" data-pid="${esc(p.id)}" data-qid="${esc(q.id)}">
          <span>${esc(p.name)}</span><small>${esc(projectDetail(p))}</small>
          <span class="read-choice">${esc(questionName(p, q))}</span></button>`;
      }).join('') || '<p class="muted">일치하는 문항이 없습니다.</p>';
      list.scrollTop = 0;
    }
    input.oninput = filter;
    input.onkeydown = e => {
      if (!e.isComposing && e.key === 'Enter') { e.preventDefault(); $('button', list)?.click(); }
    };
    filter();
  }

  function returnButton() {
    const p = source(), q = question(p);
    if (!q) return '';
    return `<button class="read-back" data-act="toggle-side">${toolIcon('prev')}
      <span>참고 글 ${p.questions.indexOf(q) + 1}번으로 돌아가기</span></button>`;
  }

  function showQuestion() {
    const p = source(), q = question(p);
    const prompt = $('.read-pane .read-prompt');
    prompt.hidden = !q.prompt;
    prompt.open = false;
    $('p', prompt).textContent = q.prompt;
    const text = $('.read-text');
    text.textContent = q.content.trim() ? q.content : NO_SAVED_ANSWER;
    text.classList.toggle('muted', !q.content.trim());
    text.setAttribute('aria-label', `${p.name} ${questionName(p, q)} 참고 답변`);
    text.scrollTop = S.reading.scroll.get(scrollKey()) || 0;
  }

  function mount() {
    const p = source(), q = question(p);
    const proj = $('.proj');
    proj.classList.add('reading');
    if (!$('.read-pane')) {
      $('.editor').insertAdjacentHTML('afterend', `
        <div class="read-divider" role="separator" aria-label="작성 칸 너비 조절" aria-orientation="vertical"
          aria-valuemin="35" aria-valuemax="65" tabindex="0" title="끌어서 너비 조절 · 두 번 클릭하면 기본 비율"></div>
        <section class="read-pane" aria-label="참고 글"></section>`);
      bindDivider($('.read-divider'));
    }
    const pane = $('.read-pane');
    pane.innerHTML = `
      <div class="read-header">
        <div class="read-actions"><span>${toolIcon('lock')}참고 · 읽기 전용</span>
          <button class="link-btn" data-act="read-picker" aria-haspopup="dialog">다른 지원서</button>
          <button class="icon-btn" data-act="read-close" aria-label="나란히 보기 닫기" title="나란히 보기 닫기">✕</button>
        </div>
        <h2>${esc(p.name)}</h2>
        <div class="read-detail">${esc(projectDetail(p))}</div>
        <select class="read-question" aria-label="참고할 문항">
          ${p.questions.map(item => opt(item.id, questionName(p, item), q.id)).join('')}
        </select>
        <details class="read-prompt"><summary>질문 원문</summary><p></p></details>
      </div>
      <article class="read-text" tabindex="0"></article>`;
    $('.read-question').onchange = e => {
      rememberScroll();
      S.reading.qid = e.target.value;
      showQuestion();
    };
    $('.read-text').onscroll = e => { if (e.target.isConnected) rememberScroll(); };
    markSource();
    setShare(S.reading.share);
    showQuestion();
  }

  function setShare(value) {
    const share = Math.max(35, Math.min(65, Math.round(value)));
    S.reading.share = share;
    const body = $('.proj-body');
    body.style.setProperty('--write-share', share + 'fr');
    body.style.setProperty('--read-share', (100 - share) + 'fr');
    $('.read-divider').setAttribute('aria-valuenow', share);
    scheduleMarks();
  }

  function bindDivider(bar) {
    bar.onpointerdown = e => {
      if (e.button !== 0) return;
      e.preventDefault();
      bar.setPointerCapture(e.pointerId);
      bar.classList.add('active');
    };
    bar.onpointermove = e => {
      if (!bar.hasPointerCapture(e.pointerId)) return;
      const left = $('.editor').getBoundingClientRect().left;
      const other = $('.read-pane').offsetWidth ? $('.read-pane') : $('#side');
      setShare(100 * (e.clientX - left) / (other.getBoundingClientRect().right - left));
    };
    bar.onlostpointercapture = () => bar.classList.remove('active');
    bar.ondblclick = () => setShare(DEFAULT_SHARE);
    bar.onkeydown = e => {
      if (!['ArrowLeft', 'ArrowRight', 'Home'].includes(e.key)) return;
      e.preventDefault();
      const step = (e.shiftKey ? 5 : 1) * (e.key === 'ArrowLeft' ? -1 : 1);
      setShare(e.key === 'Home' ? DEFAULT_SHARE : S.reading.share + step);
    };
  }

  Object.assign(ACTIONS, {
    'read-picker': picker,
    'read-next': el => {
      const p = findProject(el.dataset.pid), owner = curProject();
      if (!owner || !p) return;
      const q = el.dataset.qid ? p.questions.find(item => item.id === el.dataset.qid)
        : S.reading?.pid === p.id ? question(p) : initialQuestion(p, owner.questions.indexOf(curQuestion()));
      if (el.closest('.read-results')) closeModal();
      open(p, q);
    },
    'read-close': close,
  });
  return { mount, leave, reconcile, returnButton, choices };
})();
