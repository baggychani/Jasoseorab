'use strict';

// items는 열린 순서, pair는 함께 보던 두 문항이다. 다른 탭으로 이동해도 쌍은 유지한다.
const WorkspaceTabs = (() => {
  const same = (a, b) => a.pid === b.pid && a.qid === b.qid;
  const split = state => !!state?.pair?.includes(state.active);
  const visible = state => split(state) ? state.pair : [state.active];
  const question = t => findProject(t.pid)?.questions.find(q => q.id === t.qid);
  const openable = t => question(t) && !S.recoveryDrafts.has(t.pid);
  // parked는 다른 화면에 있는 동안 기다리는 탭이다. 하나뿐이어도 쓰던 글로 돌아갈 수 있게 남긴다.
  let observer, parked, reopening;

  function resume() {
    const state = WorkspaceSession.load();
    if (!state) return;
    parked = state;
    const { pid, qid } = state.active;
    const address = `#/p/${encodeURIComponent(pid)}/${encodeURIComponent(qid)}`;
    // 새 창은 홈에 탭만 남긴다. 편집 화면을 새로고침한 경우에는 그 자리까지 복원한다.
    if (location.hash === address) reopening = state.active;
  }

  function currentLayout() {
    if (S.tabs) return S.tabs;
    const ed = $('#ed');
    if (!ed || !S.current?.qid || S.recoveryDrafts.has(S.current.pid)) return;
    const active = { ...S.current, ed, root: ed.closest('.proj') };
    return { active, items: [active], pair: [], share: 50 };
  }

  function persist() {
    if (S.route.view !== 'project') return;
    const state = currentLayout();
    if (!state) return;
    remember(state);
    WorkspaceSession.save(state);
  }

  // 다른 화면에서 탭을 누르면 떠날 때의 분할과 커서, 스크롤로 돌아간다.
  function go(tab) {
    reopening = tab;
    location.hash = `#/p/${encodeURIComponent(tab.pid)}/${encodeURIComponent(tab.qid)}`;
  }

  function ready() {
    const tab = reopening;
    reopening = null;
    if (tab && same(tab, S.current)) {
      if (!S.tabs) {
        tab.ed = $('#ed');
        tab.root = tab.ed.closest('.proj');
      }
      restore(tab, true);
      // 라우터가 새 화면을 맨 위로 옮긴 다음 좁은 창의 스크롤도 되돌린다.
      const main = $('#main'), top = tab.pos?.main;
      if (top && !split(S.tabs)) requestAnimationFrame(() => {
        if (tab.ed === $('#ed')) main.scrollTop = top;
      });
    }
    persist();
  }

  // 종료 알림을 받지 못하는 경우를 위해 배치는 즉시, 본문 위치는 입력이 잠잠해지면 저장한다.
  const savePosition = debounce(persist, 350);
  document.addEventListener('selectionchange', () => {
    if (document.activeElement?.id === 'ed') savePosition();
  });
  document.addEventListener('scroll', e => {
    if (e.target.matches?.('.answer-wrap textarea, .proj, .qlist, #main')) savePosition();
  }, true);
  document.addEventListener('visibilitychange', () => { if (document.hidden) persist(); });
  window.addEventListener('pagehide', persist);

  // keep이면 옆에 열어도 쓰던 문항을 계속 선택해 둔다.
  function place(state, target, mode, keep = false) {
    const { items, active, pair } = state;
    const existing = items.find(t => same(t, target));
    const tab = existing || target;
    if (mode === 0 || mode === 1) {
      if (split(state)) {
        if (pair[1 - mode] === tab) pair.reverse();
        else pair[mode] = tab;
      } else if (tab !== active) {
        state.pair = mode === 0 ? [tab, active] : [active, tab];
      }
    } else if (mode === 'here' && !existing) {
      items[items.indexOf(active)] = tab;
      if (split(state)) pair[pair.indexOf(active)] = tab;
    }
    if (!existing && mode !== 'here') items.push(tab);
    if (mode !== 'background' && !keep) state.active = tab;
  }

  function prune(state) {
    state.items = state.items.filter(openable);
    if (state.pair?.some(t => !state.items.includes(t))) state.pair = [];
    if (!state.items.includes(state.active)) state.active = state.items[0];
  }

  function remove(state, tab) {
    const { items, pair } = state;
    const index = items.indexOf(tab);
    if (index < 0) return;
    items.splice(index, 1);
    if (state.active === tab) {
      state.active = (pair.includes(tab) && pair.find(t => t !== tab)) || items[Math.min(index, items.length - 1)];
    }
    if (pair.includes(tab)) state.pair = [];
  }

  function pick(p, current, index, opened) {
    const available = q => !opened.some(t => t.pid === p.id && t.qid === q.id);
    if (p.id !== current.pid && p.questions[index]) return p.questions[index];
    return p.questions.find(available) || p.questions.find(q => q.id !== current.qid) || p.questions[0];
  }

  // 단일 화면의 도구 설정과 두 칸에서의 접힘 상태를 따로 기억한다.
  function layout() {
    const state = S.tabs;
    if (split(state) && !state.before) {
      state.before = { sideHidden: S.prefs.sideHidden };
      S.prefs.sideHidden = state.collapsed ?? true;
    } else if (!split(state) && state.before) {
      state.collapsed = S.prefs.sideHidden;
      Object.assign(S.prefs, state.before);
      state.before = null;
    }
    applyLayout();
  }

  function leave() {
    observer?.disconnect();
    Object.assign(S.prefs, S.tabs.before);
    S.tabs.before = null;
    WorkspaceState.setTabs(null);
    drawBar();
  }

  function pause() {
    const state = currentLayout();
    if (!state) return;
    remember(state);
    parked = state;
    if (split(parked)) parked.collapsed = S.prefs.sideHidden;
    WorkspaceSession.save(parked, false);
    if (!S.tabs) return;
    leave();
    detach(parked.items);
  }

  // 복구 대기 중이거나 삭제된 문항만 제외한다. 다른 창에서 바뀐 본문은 새 데이터로 그린다.
  function reconcile(p) {
    if (!p?.questions.some(q => q.id === S.route.qid) || S.recoveryDrafts.has(p.id)) {
      if (S.tabs) pause();
      return;
    }
    // 탭이 하나였다면 새로 연 문항이 그 자리를 잇는다.
    if (parked?.items.length > 1) WorkspaceState.setTabs(parked);
    parked = null;
    const state = S.tabs;
    if (!state) return;
    remember();
    prune(state);
    const active = state.items.find(t => same(t, S.route));
    if (active) state.active = active;
    else if (state.items.length) place(state, { pid: p.id, qid: S.route.qid }, 'new');
    if (state.items.length < 2) leave();
    if (S.tabs) layout();
    else applyLayout();
  }

  // 옆에 열 때 쓰던 문항. 다른 화면에 있을 때만 있다.
  const writing = () => parked && openable(parked.active) ? parked.active : null;

  // 편집 화면이 아닌 곳에서는 쓰던 탭을 그대로 두고 더한다. background는 지금 화면에 머문다.
  function openElsewhere({ pid, qid }, mode) {
    const p = findProject(pid);
    if (!p) return;
    if (S.recoveryDrafts.has(pid)) return toast('먼저 이 지원서의 임시본을 확인해 주세요.');
    const q = p.questions.find(item => item.id === (qid || S.prefs.lastQ[pid])) || p.questions[0];
    if (!q) return toast('열 수 있는 문항이 없습니다.');
    const target = { pid, qid: q.id };
    if (parked) prune(parked);
    if (!parked?.items.length) parked = { active: target, items: [], pair: [], share: 50 };
    if (mode === 'beside') place(parked, target, beside(parked), true);
    else place(parked, target, mode);
    if (mode !== 'background') return go(parked.active);
    WorkspaceSession.save(parked, false);
    drawBar();
  }

  function open({ pid, qid }, mode = 'here', keep = false) {
    const p = findProject(pid), current = S.current;
    if (!p || !curQuestion() || S.recoveryDrafts.has(current.pid)) return;
    if (S.recoveryDrafts.has(pid)) return toast('먼저 이 지원서의 임시본을 확인해 주세요.');
    const opened = S.tabs?.items || [current];
    const q = qid ? p.questions.find(item => item.id === qid)
      : pick(p, current, curProject().questions.indexOf(curQuestion()), opened);
    if (!q) return toast('열 수 있는 문항이 없습니다.');
    const target = { pid, qid: q.id };
    if (!S.tabs) {
      if (same(current, target)) {
        if (mode !== 'background') $('#ed').focus();
        return;
      }
      const active = { ...current, root: $('.proj'), ed: $('#ed') };
      tabEditors.add(active.ed);
      WorkspaceState.setTabs({ active, items: [active], pair: [], share: 50 });
    }
    change(state => place(state, target, mode, keep), mode !== 'background');
  }

  function close(tab) {
    if (S.tabs?.items.includes(tab)) change(state => remove(state, tab), tab === S.tabs.active);
    else if (!S.tabs && parked) {
      remove(parked, tab);
      WorkspaceSession.save(parked, false);
      drawBar();
    }
  }

  function change(edit, focus = true) {
    const state = S.tabs, previous = visible(state).slice(), old = state.active;
    remember();
    edit(state);
    const next = visible(state);
    const redraw = next.length !== previous.length || next.some((t, i) => t !== previous[i]);
    if (state.items.length === 1) {
      const last = state.active;
      changeCurrent(last);
      leave();
      applyLayout();
      if (!redraw) {
        watchHeadH();
        persist();
        return;
      }
      renderProject();
      attach(last, $('.proj'));
      restore(last, focus);
      scheduleMarks();
    } else if (redraw) {
      changeCurrent(state.active);
      renderProject();
      if (focus) restore(state.active, true);
    } else {
      // 백그라운드 열기, 닫기, 두 칸 사이 포커스 이동은 편집기와 도구를 그대로 둔다.
      select(state.active, old, focus);
      drawBar();
    }
    for (const link of $$('.navproj')) link.classList.toggle('active', link.dataset.pid === S.current.pid);
    persist();
  }

  function changeCurrent(tab) {
    if (same(tab, S.current)) return;
    EditorSave.leaveCurrent();
    const { pid, qid } = tab;
    if (pid !== S.current.pid) {
      $('#side').replaceChildren();
      S.fileView = null;
      applyLayout();
    }
    WorkspaceState.selectQuestion(pid, qid);
    WorkspaceState.navigate({ view: 'project', pid, qid });
    history.replaceState(null, '', `#/p/${pid}/${qid}`);
    S.prefs.lastQ[pid] = qid;
    savePrefs();
    ProjectFiles.enter(curProject());
  }

  function remember(state = S.tabs) {
    for (const tab of visible(state)) {
      const ed = tab.ed;
      if (!ed?.isConnected) continue;
      tab.model ??= question(tab);
      tab.pos = {
        start: ed.selectionStart, end: ed.selectionEnd, direction: ed.selectionDirection,
        scroll: ed.scrollTop, page: tab.root.scrollTop, list: $('.qlist', tab.root)?.scrollTop || 0,
        main: $('#main').scrollTop,
      };
      tab.hint = $('.paste-compare', tab.root);
    }
  }

  // 보이지 않는 탭은 입력칸과 붙여넣기 기록만 보관한다.
  function detach(items) {
    for (const t of items) {
      t.pane = t.root = null;
      t.ed?.parentElement.remove();
      t.hint?.remove();
    }
  }

  function attach(tab, root) {
    const q = question(tab);
    if (tab.model === q && tab.ed?.value === q.content) {
      $('.answer-wrap', root).replaceWith(tab.ed.parentElement);
      $('.paste-compare', root).replaceWith(tab.hint);
      updateCounter(q, root);
    } else {
      initEditor(root, q);
      tab.ed = $('.answer-wrap textarea', root);
      if (tab.model) tab.pos = null;
      tab.model = q;
    }
    tab.root = root;
    tabEditors.add(tab.ed);
    tab.ed.setAttribute('aria-label', describe(tab));
    const active = !S.tabs || tab === S.tabs.active;
    setActiveEditor(root, active);
    if (!active) $('.answer-marks', root).replaceChildren();
  }

  function restore(tab, focus) {
    if (focus) tab.ed.focus({ preventScroll: true });
    const pos = tab.pos;
    if (!pos) return;
    tab.ed.setSelectionRange(pos.start, pos.end, pos.direction);
    tab.ed.scrollTop = pos.scroll;
    tab.root.scrollTop = pos.page;
    if (!split(S.tabs)) $('#main').scrollTop = pos.main;
    const list = $('.qlist', tab.root);
    if (list) list.scrollTop = pos.list;
  }

  function select(tab, old, focus) {
    if (old !== tab) {
      changeCurrent(tab);
      S.tabs.active = tab;
      setActiveEditor(old.root, false);
      $('.answer-marks', old.root).replaceChildren();
      setActiveEditor(tab.root, true);
      for (const link of $$('.navproj')) link.classList.toggle('active', link.dataset.pid === tab.pid);
      renderSide();
      setSaveState(S.saveState);
    }
    for (const t of visible(S.tabs)) t.pane?.classList.toggle('current', t === tab);
    if (focus) tab.ed.focus({ preventScroll: true });
    scheduleMarks();
  }

  // 한 화면에서는 원래 문항 목록과 패널을 쓴다. 분할할 때만 번호를 위로 옮긴다.
  function mount() {
    const { active, items, share } = S.tabs;
    const root = $('.proj');
    observer?.disconnect();
    detach(items);
    attach(active, root);
    if (split(S.tabs)) {
      const workspace = document.createElement('div');
      workspace.className = 'tabbed';
      workspace.innerHTML = '<div class="tab-desk"><div class="tab-seam"><div class="tab-divider" role="separator" aria-label="왼쪽 편집기 너비" aria-orientation="vertical" aria-valuemin="30" aria-valuemax="70" tabindex="0" title="끌어서 너비 조절 · 두 번 클릭하면 반반"></div>' +
        '<button class="tab-swap" title="좌우 자리 바꾸기 · 끌면 너비 조절" aria-label="좌우 자리 바꾸기">' + swapIcon + '</button></div></div>';
      workspace.append($('.rz[data-rz="side"]'), $('#side'));
      $('#main').replaceChildren(workspace);
      const desk = $('.tab-desk');
      bindDivider($('.tab-seam'));
      for (const [i, t] of S.tabs.pair.entries()) {
        if (t !== active) {
          const template = document.createElement('template');
          template.innerHTML = projectHtml(findProject(t.pid), question(t), false);
          attach(t, template.content.firstElementChild);
        }
        buildPane(t);
        if (i) desk.append(t.pane);
        else desk.prepend(t.pane);
      }
      setShare(share);
    }
    drawBar();
    for (const t of visible(S.tabs)) restore(t, false);
    scheduleMarks();
  }

  // 두 칸에서는 이름, 문항 번호, 남은 날짜를 한 줄에 두고 나머지는 메뉴에 넣어 본문 자리를 넓힌다.
  function buildPane(tab) {
    const p = findProject(tab.pid);
    const pane = tab.pane = document.createElement('section');
    pane.className = 'tab-pane' + (tab === S.tabs.active ? ' current' : '');
    pane.setAttribute('aria-label', describe(tab));
    const list = $('.qlist', tab.root);
    $('.rz[data-rz="ql"]', tab.root).remove();
    for (const [i, link] of $$('.qitem', list).entries()) {
      $('.qbody', link).remove();
      const label = (i + 1) + '번 ' + (p.questions[i].title || '제목 없음');
      link.title = label + ' · Ctrl+클릭으로 새 탭 · Shift+클릭으로 분할';
      link.setAttribute('aria-label', label);
      if (link.classList.contains('active')) link.setAttribute('aria-current', 'true');
    }
    const add = $('.add-q', list);
    if (add) add.textContent = '+';
    horizontalWheel(list);
    const strip = document.createElement('div');
    strip.className = 'tab-strip';
    strip.append(list);
    const head = $('.proj-head', tab.root), more = document.createElement('details');
    more.className = 'tool-more pane-more';
    more.innerHTML = '<summary class="icon-btn" aria-label="지원서 메뉴" title="지원서 메뉴">' + toolIcon('more') + '</summary>';
    more.append($('.ph-actions', head));
    $('.ph-actions', more).prepend($('.chip-select', head));
    $('.ph-title', head).after(strip);
    more.onclick = e => { if (e.target.closest('.btn')) more.open = false; };
    head.append(more);
    bindPrompt($('.q-prompt', tab.root));
    const notice = document.createElement('div');
    notice.className = 'toast';
    notice.setAttribute('role', 'status');
    pane.append(tab.root, notice);
  }

  // 긴 질문은 두 줄만 보이고 누르면 펼친다. 글을 선택하려고 끈 때는 그대로 둔다.
  function bindPrompt(prompt) {
    if (!prompt) return;
    prompt.onpointerenter = () => {
      const long = prompt.classList.contains('open') || prompt.scrollHeight > prompt.clientHeight + 1;
      prompt.classList.toggle('long', long);
      prompt.title = long ? '누르면 질문을 펼치거나 접어요' : '';
    };
    prompt.onclick = () => {
      if (prompt.classList.contains('long') && getSelection().isCollapsed) prompt.classList.toggle('open');
    };
  }

  function horizontalWheel(list) {
    list.addEventListener('wheel', e => {
      if (e.ctrlKey || e.deltaX || list.scrollWidth <= list.clientWidth) return;
      e.preventDefault();
      list.scrollLeft += e.deltaY;
    }, { passive: false });
  }

  function reveal(list) {
    if (list.classList.contains('doc-list')) {
      $('.doc-more').hidden = list.scrollWidth <= list.clientWidth;
    }
    if (!list.clientWidth || list.scrollWidth <= list.clientWidth) return;
    const link = $('.active', list);
    if (link && (link.offsetLeft < list.scrollLeft || link.offsetLeft + link.offsetWidth > list.scrollLeft + list.clientWidth)) {
      list.scrollLeft = link.offsetLeft - (list.clientWidth - link.offsetWidth) / 2;
    }
  }

  function describe(t, detail = '') {
    const p = findProject(t.pid), q = question(t);
    return [p.name, detail, p.questions.indexOf(q) + 1 + '번', q.title].filter(Boolean).join(' ');
  }

  // 같은 이름의 지원서만 연도 또는 순번으로 구별한다. 문항 번호는 폭이 좁아져도 남긴다.
  function suffix(p, projects) {
    const group = projects.filter(other => other.name === p.name);
    if (group.length < 2) return '';
    const y = year(p);
    if (/^\d{4}$/.test(y) && group.filter(item => year(item) === y).length === 1) return '’' + y.slice(-2);
    group.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    return '(' + (group.indexOf(p) + 1) + ')';
  }

  const halves = '<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="2" y="3" width="16" height="14" rx="2"/><path d="M10 3v14"/></svg>';
  const merge = '<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="2" y="3" width="16" height="14" rx="2"/><path d="M4 10h4l-2-2m0 4 2-2m8 0h-4l2 2m0-4-2 2"/></svg>';
  const swapIcon = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5.5h10l-2.5-2.5M13 10.5H3l2.5 2.5"/></svg>';
  // 편집 화면에서는 탭이 둘 이상일 때, 다른 화면에서는 쓰던 문항이 있을 때 보인다.
  function drawBar() {
    const editing = !!S.tabs, state = S.tabs || (S.route.view !== 'project' && parked);
    const items = state ? state.items.filter(openable) : [];
    let bar = $('.doc-bar');
    if (!items.length) {
      bar?.remove();
      return;
    }
    const { active, pair } = state;
    if (!bar) {
      bar = document.createElement('nav');
      bar.className = 'doc-bar';
      bar.setAttribute('aria-label', '문항 탭');
      bar.innerHTML = '<div class="doc-list"></div><button class="doc-more" title="열린 탭 목록" aria-label="열린 탭 목록" hidden>⌄</button><button class="doc-add" title="새 탭으로 열기" aria-label="새 탭으로 열기">+</button>';
      $('#main').before(bar);
      horizontalWheel($('.doc-list', bar));
      $('.doc-more', bar).onclick = () => picker(true);
      $('.doc-add', bar).onclick = () => picker(false);
    }
    const list = $('.doc-list', bar);
    const projects = [...new Set(items.map(t => findProject(t.pid)))];
    const buttons = items.map(t => {
      const p = findProject(t.pid), detail = suffix(p, projects), title = describe(t, detail);
      const current = editing && t === active, paired = editing && pair.includes(t);
      const group = document.createElement('div');
      group.className = 'doc-tab' + (current ? ' active' : '') + (paired ? ' paired' : '');
      const name = document.createElement('button');
      name.className = 'doc-name';
      name.draggable = editing;
      name.dataset.pid = t.pid;
      name.dataset.qid = t.qid;
      name.setAttribute('aria-pressed', String(current));
      name.setAttribute('aria-label', title);
      name.title = title;
      name.innerHTML = '<span>' + esc(p.name) + '</span><b>' + detail + ' ' + (p.questions.indexOf(question(t)) + 1) + '번</b>';
      name.onclick = e => editing ? open(t, e.shiftKey && !current ? beside() : 'new') : go(t);
      name.onauxclick = e => { if (e.button === 1) close(t); };
      group.append(name);
      function action(cls, icon, label, run) {
        const btn = document.createElement('button');
        btn.className = cls;
        btn.innerHTML = icon;
        btn.title = label;
        btn.setAttribute('aria-label', title + ' ' + label);
        btn.onclick = run;
        group.append(btn);
      }
      if (paired) action('doc-split', merge, '분할 해제', () => change(state => {
        if (split(state)) state.active = t;
        state.pair = [];
      }));
      else if (editing && !current) action('doc-split', halves, '옆에 열기', () => open(t, beside()));
      action('doc-close', '×', current ? '탭 닫기 (Ctrl+W)' : '탭 닫기', () => close(t));
      return group;
    });
    list.replaceChildren(...buttons);
    observer ??= new ResizeObserver(entries => {
      for (const entry of entries) if (entry.target.isConnected) reveal(entry.target);
    });
    observer.observe(list);
    reveal(list);
    for (const numbers of $$('.tab-strip .qlist')) observer.observe(numbers);
    if (editing && !split(state)) watchHeadH();
  }

  function year(p) {
    return p.deadline?.slice(0, 4) || (p.createdAt && String(new Date(p.createdAt).getFullYear()));
  }

  function matchesQuestion(words, text, num) {
    return words.every(w => /^\d+번$/.test(w) ? w === num + '번' : text.includes(w));
  }

  function picker(onlyOpen) {
    const editing = !!curQuestion();
    const opened = S.tabs?.items || (editing ? [S.current] : parked.items.filter(openable));
    const projects = [...new Set([curProject(), ...S.projects])].filter(p => p?.questions.length);
    const details = new Map(projects.map(p => [p, suffix(p, projects)]));
    const name = p => [p.name, details.get(p)].filter(Boolean).join(' ');
    openModal(`<div class="modal-head doc-picker-head">
      <button type="button" class="icon-btn doc-back" aria-label="지원서 목록으로 돌아가기" title="지원서 목록으로 돌아가기 (Esc)" hidden>${toolIcon('prev')}</button>
      <h3></h3><button type="button" class="icon-btn" data-act="modal-close" aria-label="닫기">×</button>
    </div><input class="doc-filter" type="search"><div class="doc-choices"></div>`);
    const dialog = $('#modal-root .modal'), back = $('.doc-back', dialog);
    const filter = $('.doc-filter', dialog), list = $('.doc-choices', dialog);
    let projectQuery = '', projectScroll = 0;

    function projectRow(p) {
      const state = p === curProject() ? '현재' : p.archivedAt ? '보관 중' : '';
      // 목록에 ’26으로 표시한 연도는 2026으로도 찾는다. 작성 연도만 같은 지원서는 섞지 않는다.
      const text = details.get(p).startsWith('’') ? name(p) + ' ' + year(p) : name(p);
      const html = `<button type="button" class="doc-project"><span>${esc(name(p))}</span>
        ${state ? `<small>${state}</small>` : ''}<span class="doc-count">${p.questions.length}문항</span>${toolIcon('next')}</button>`;
      return { project: p, text: text.toLowerCase(), html };
    }

    function questionRow(t) {
      const p = findProject(t.pid), q = question(t), num = p.questions.indexOf(q) + 1;
      const title = q.title || '제목 없음';
      const mark = editing && same(t, S.current) ? '현재' : opened.some(x => same(t, x)) ? '열림' : '＋';
      const label = onlyOpen ? `<span class="doc-parent">${esc(name(p))}</span>` : '';
      const text = onlyOpen ? [name(p), num + '번', title, year(p)].join(' ') : num + '번 ' + title;
      const html = `<button type="button" class="doc-question">${label}
        <span class="doc-number">${num}번</span><span>${esc(title)}</span><small>${mark}</small></button>`;
      return { t, num, text: text.toLowerCase(), html };
    }

    function choose(row, e) {
      if (row.project) {
        projectQuery = filter.value;
        projectScroll = list.scrollTop;
        return show(row.project);
      }
      closeModal();
      if (editing) open(row.t, e.shiftKey ? beside() : 'new');
      else openElsewhere(row.t, e.shiftKey ? 'beside' : 'new');
    }

    // 새 탭은 지원서부터 고른다. 이미 열린 탭은 바로 전환할 수 있게 한 목록에 둔다.
    function show(project) {
      const heading = $('h3', dialog);
      let rows, matches;
      if (onlyOpen) {
        heading.textContent = '열린 탭';
        filter.placeholder = '지원서 또는 문항 찾기';
        rows = opened.map(questionRow);
      } else if (project) {
        heading.textContent = name(project);
        filter.placeholder = '문항 번호 또는 제목 찾기';
        rows = project.questions.map(q => questionRow({ pid: project.id, qid: q.id }));
      } else {
        heading.textContent = '새 탭으로 열기';
        filter.placeholder = '지원서 이름 찾기';
        rows = projects.map(projectRow);
      }
      back.hidden = !project;
      heading.title = project ? heading.textContent : '';
      filter.setAttribute('aria-label', filter.placeholder);
      filter.value = project ? '' : projectQuery;
      function fill() {
        const words = filter.value.toLowerCase().trim().split(/\s+/);
        matches = rows.filter(row => row.project ? words.every(w => row.text.includes(w))
          : matchesQuestion(words, row.text, row.num));
        list.innerHTML = matches.map(row => row.html).join('') ||
          `<p class="muted">일치하는 ${project || onlyOpen ? '문항이' : '지원서가'} 없습니다.</p>`;
        list.scrollTop = 0;
        for (const [i, btn] of $$('button', list).entries()) btn.onclick = e => choose(matches[i], e);
      }
      filter.oninput = fill;
      filter.onkeydown = e => {
        if (e.isComposing || e.key !== 'Enter') return;
        e.preventDefault();
        if (!e.repeat && matches.length) choose(matches[0], e);
      };
      fill();
      if (!project) list.scrollTop = projectScroll;
      filter.focus();
    }
    back.onclick = () => show();
    dialog.onkeydown = e => {
      if (e.isComposing || e.key !== 'Escape' || back.hidden) return;
      e.preventDefault();
      if (!e.repeat) show();
    };
    show();
  }

  function setShare(value) {
    const share = S.tabs.share = Math.max(30, Math.min(70, Math.round(value)));
    $('.tab-desk').style.setProperty('--left-share', share + '%');
    $('.tab-divider').setAttribute('aria-valuenow', share);
    savePosition();
    scheduleMarks();
  }

  // 두 칸은 저마다 쓰던 너비를 그대로 가지고 자리만 바꾼다. 입력칸을 새로 만들지 않아 되돌리기 기록도 남는다.
  function swap() {
    const { pair, active, share } = S.tabs;
    const focused = document.activeElement === active.ed;
    const before = pair.map(t => t.pane.getBoundingClientRect().left);
    remember();
    $('.tab-desk').prepend(pair[1].pane);
    $('.tab-desk').append(pair[0].pane);
    pair.reverse();
    setShare(100 - share);
    for (const t of pair) restore(t, focused && t === active);
    persist();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (const [i, t] of [...pair].reverse().entries()) {
      const moved = before[i] - t.pane.getBoundingClientRect().left;
      t.pane.animate({ transform: [`translateX(${moved}px)`, 'none'] }, { duration: 240, easing: 'cubic-bezier(.25,.8,.3,1)' });
    }
  }

  // 갤럭시 분할 화면처럼 가운데 손잡이 하나로 끌면 너비를 조절하고 누르면 자리를 바꾼다.
  function bindDivider(seam) {
    const bar = $('.tab-divider', seam), button = $('.tab-swap', seam);
    let from = {};
    seam.onpointerdown = e => {
      if (e.button !== 0) return;
      e.preventDefault();
      seam.setPointerCapture(e.pointerId);
      from = { x: e.clientX, button: button.contains(e.target), dragged: false };
    };
    seam.onpointermove = e => {
      if (!seam.hasPointerCapture(e.pointerId)) return;
      if (!from.dragged && Math.abs(e.clientX - from.x) < 4) return;
      from.dragged = true;
      bar.classList.add('active');
      const rect = $('.tab-desk').getBoundingClientRect();
      setShare(100 * (e.clientX - rect.left) / rect.width);
    };
    seam.onpointerup = () => {
      if (from.button && !from.dragged) swap();
    };
    seam.onlostpointercapture = () => {
      bar.classList.remove('active');
      persist();
    };
    // 마우스는 위에서 끌기와 구분해 처리한다. 키보드로 누른 때만 여기서 바꾼다.
    button.onclick = e => { if (!e.detail) swap(); };
    seam.ondblclick = () => {
      if (from.button) return;
      setShare(50);
      persist();
    };
    bar.onkeydown = e => {
      if (!['ArrowLeft', 'ArrowRight', 'Home'].includes(e.key)) return;
      e.preventDefault();
      const step = (e.shiftKey ? 5 : 1) * (e.key === 'ArrowLeft' ? -1 : 1);
      setShare(e.key === 'Home' ? 50 : S.tabs.share + step);
      persist();
    };
  }

  function followEditor(e) {
    if (!split(S.tabs) || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const pane = e.target.closest?.('.tab-pane');
    if (!pane || pane === S.tabs.active.pane) return;
    const tab = S.tabs.pair.find(t => t.pane === pane);
    if (tab) {
      select(tab, S.tabs.active, false);
      drawBar();
      persist();
    }
  }
  // 포커스를 받지 않는 버튼도 원래 속한 문항에 작용해야 한다.
  for (const type of ['focusin', 'click', 'beforeinput', 'input', 'change']) {
    document.addEventListener(type, followEditor, true);
  }

  const source = '.navproj, .qitem, .sim-foot a[data-qid], .doc-name';
  let drag = null;
  function clearDrop() {
    $('[data-drop]')?.removeAttribute('data-drop');
  }
  function endDrag() {
    drag = null;
    clearDrop();
  }
  document.addEventListener('dragstart', e => {
    const el = e.target.closest?.(source);
    if (!el || !curQuestion()) return;
    drag = { pid: el.dataset.pid, qid: el.dataset.qid };
    e.dataTransfer.clearData();
    e.dataTransfer.setData('application/x-jasoseorab-question', JSON.stringify(drag));
    e.dataTransfer.effectAllowed = 'move';
  });
  function dropSide(e) {
    if (!e.target.closest('.proj, .tab-desk')) return null;
    const panes = $$('.tab-pane');
    if (panes.length === 2) return panes[1].contains(e.target) ? 1 :
      panes[0].contains(e.target) ? 0 : Number(e.clientX >= panes[1].getBoundingClientRect().left);
    const rect = $('.tab-desk, .editor').getBoundingClientRect();
    if (window.innerWidth <= 620) return Number(e.clientY >= rect.top + rect.height / 2);
    return Number(e.clientX >= rect.left + rect.width / 2);
  }
  document.addEventListener('dragover', e => {
    if (!drag) return;
    e.preventDefault();
    const side = dropSide(e);
    e.dataTransfer.dropEffect = side == null ? 'none' : 'move';
    if (side == null) return clearDrop();
    $('.tab-desk, .editor').dataset.drop = side;
  });
  document.addEventListener('drop', e => {
    if (!drag) return;
    e.preventDefault();
    const side = dropSide(e), target = drag;
    endDrag();
    if (side != null) open(target, side);
  });
  document.addEventListener('dragleave', e => { if (drag && !e.relatedTarget) clearDrop(); });
  document.addEventListener('dragend', endDrag);
  function beside(state = S.tabs) {
    return split(state) && state.pair[1] === state.active ? 0 : 1;
  }

  function openProject(pid, mode) {
    if (!curQuestion()) return openElsewhere({ pid }, mode);
    open({ pid }, mode === 'beside' ? beside() : mode);
  }

  // 앱 창에서는 Ctrl+W도 여기로 먼저 온다. 탭을 닫는 키를 계속 누르고 있어도 창까지 닫히지 않게 한다.
  let closing = false;
  document.addEventListener('keydown', e => {
    if (e.code !== 'KeyW' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    if (!e.repeat) closing = !!S.tabs;
    if (!closing) return;
    e.preventDefault();
    if (!e.repeat && !$('#modal-root').children.length) close(S.tabs.active);
  }, true);

  document.addEventListener('mousedown', e => {
    if (!e.target.closest(curQuestion() ? source : elsewhere)) return;
    if (e.button === 1 || e.ctrlKey || e.metaKey || e.shiftKey) e.preventDefault();
  }, true);

  // 홈, 답변 검색, 소재의 ‘사용한 곳’처럼 편집 화면 밖에서 문항으로 가는 링크
  const elsewhere = 'a[href^="#/p/"], .doc-name';

  function followLink(e) {
    const editing = !!curQuestion(), el = e.target.closest(editing ? source : elsewhere);
    if (!el || el.matches('.doc-name') || e.altKey) return;
    if (e.type === 'auxclick' && e.button !== 1) return;
    const newTab = e.ctrlKey || e.metaKey || e.button === 1;
    if (!editing) {
      if (!(newTab || e.shiftKey) || e.target.closest('button')) return;
      e.preventDefault();
      const [pid, qid] = el.hash.split('/').slice(2).map(decodeURIComponent);
      openElsewhere({ pid, qid }, e.shiftKey ? 'beside' : 'background');
      return;
    }
    const { pid, qid } = el.dataset;
    // ‘참고’에서 찾은 답변은 쓰던 글 옆에 두고, 쓰던 글을 계속 고른 채로 둔다.
    const found = el.matches('.sim-foot a');
    if (newTab || e.shiftKey || found) {
      e.preventDefault();
      if (newTab) open(el.dataset, 'background');
      else open(el.dataset, beside(), found);
    } else if (S.tabs && !S.recoveryDrafts.has(pid) && findProject(pid)?.questions.length) {
      e.preventDefault();
      const selected = S.tabs.active.pid === pid ? S.tabs.active : S.tabs.items.find(t => t.pid === pid);
      open(qid || !selected ? el.dataset : selected, 'here');
    }
  }
  document.addEventListener('click', followLink, true);
  document.addEventListener('auxclick', followLink, true);
  document.addEventListener('click', e => {
    if (e.target.closest('.first-doc-add')) picker(false);
  });
  ACTIONS['open-beside'] = el => openElsewhere(el.dataset, 'beside');
  return { resume, ready, mount, pause, reconcile, drawBar, writing, open, openProject, close, pick, place, remove, visible, split, matchesQuestion };
})();
