'use strict';

// 화면에 보이는 두 문항만 보관한다. 한 문항만 남으면 일반 편집기로 돌아간다.
const WorkspaceTabs = (() => {
  const same = (a, b) => a.pid === b.pid && a.qid === b.qid;

  function place(items, active, target, side) {
    const existing = items.find(t => same(t, target));
    if (existing) {
      // 클릭은 이미 열린 문항으로 이동하고, 반대쪽으로 끌면 두 칸을 맞바꾼다.
      if (side != null && items[side] !== existing) items.reverse();
      return existing;
    }
    if (items.length === 1) items.splice(side ?? 1, 0, target);
    else items[side ?? items.indexOf(active)] = target;
    return target;
  }

  function pick(p, current, index, opened) {
    const available = q => !opened.some(t => t.pid === p.id && t.qid === q.id);
    if (p.id !== current.pid && p.questions[index]) return p.questions[index];
    return p.questions.find(available) || p.questions.find(q => q.id !== current.qid) || p.questions[0];
  }

  const question = t => findProject(t.pid)?.questions.find(q => q.id === t.qid);
  let numberObserver;
  function leave() {
    numberObserver?.disconnect();
    Object.assign(S.prefs, S.tabs.before);
    S.tabs = null;
  }

  // 다른 창에서 삭제·복구되거나 주소로 다른 문항에 들어간 경우 이전 DOM으로 쓰지 않는다.
  function reconcile(p) {
    const { items, active } = S.tabs;
    if (!p || !same(active, S.route) || items.some(t => !question(t) || S.recoveryDrafts.has(t.pid))) {
      leave();
      applyLayout();
    }
  }

  function open({ pid, qid }, side) {
    const p = findProject(pid), current = S.current;
    if (!p || !curQuestion() || S.recoveryDrafts.has(current.pid)) return;
    if (S.recoveryDrafts.has(pid)) return toast('먼저 이 지원서의 임시본을 확인해 주세요.');
    const opened = S.tabs?.items || [current];
    const q = qid ? p.questions.find(item => item.id === qid)
      : pick(p, current, curProject().questions.indexOf(curQuestion()), opened);
    if (!q) return toast('열 수 있는 문항이 없습니다.');
    const target = { pid, qid: q.id };
    if (!S.tabs) {
      if (same(current, target)) return $('#ed').focus();
      const active = { ...current };
      const items = [active];
      place(items, active, target, side);
      S.tabs = { active, items, share: 50, before: { sideHidden: S.prefs.sideHidden } };
      S.prefs.sideHidden = true;
      applyLayout();
      mount();
      select(target);
      return;
    }
    const { items, active } = S.tabs;
    const tab = place(items, active, target, side);
    draw();
    select(tab);
  }

  function close(tab) {
    const next = S.tabs.items.find(t => t !== tab);
    changeCurrent(next);
    const scroll = next.ed.scrollTop;
    leave();
    render();
    // 원래 textarea를 되돌려 닫은 직후에도 입력 취소와 커서 위치를 유지한다.
    $('.answer-wrap').replaceWith(next.ed.parentElement);
    $('.paste-compare').replaceWith($('.paste-compare', next.root));
    setActiveEditor($('.proj'), true);
    next.ed.focus({ preventScroll: true });
    next.ed.scrollTop = scroll;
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
    S.current = { pid, qid };
    S.route = { view: 'project', pid, qid };
    history.replaceState(null, '', `#/p/${pid}/${qid}`);
    S.prefs.lastQ[pid] = qid;
    savePrefs();
    ProjectFiles.enter(curProject());
  }

  // 공용 도구가 참조하는 입력칸과 강조 레이어만 바꾼다. 포커스 이동으로 본문을 다시 그리지 않는다.
  function select(tab, focus = true) {
    const { active } = S.tabs;
    if (tab !== active) {
      changeCurrent(tab);
      S.tabs.active = tab;
      setActiveEditor(active.root, false);
      $('.answer-marks', active.root).replaceChildren();
      setActiveEditor(tab.root, true);
      for (const link of $$('.navproj')) link.classList.toggle('active', link.dataset.pid === tab.pid);
      renderSide();
      setSaveState(S.saveState);
    }
    for (const t of S.tabs.items) {
      t.pane.classList.toggle('current', t === tab);
      $('.doc-name', t.pane).setAttribute('aria-pressed', String(t === tab));
    }
    if (focus) tab.ed.focus({ preventScroll: true });
    scheduleMarks();
  }

  function mount() {
    const { active } = S.tabs;
    active.root = $('.proj');
    active.ed = $('#ed');
    const bar = $('.rz[data-rz="side"]'), side = $('#side');
    const workspace = document.createElement('div');
    workspace.className = 'tabbed';
    workspace.innerHTML = '<div class="tab-desk"><div class="tab-divider" role="separator" aria-label="왼쪽 편집기 너비" aria-orientation="vertical" aria-valuemin="30" aria-valuemax="70" tabindex="0" title="끌어서 너비 조절 · 두 번 클릭하면 반반"></div></div>';
    workspace.append(bar, side);
    $('#main').replaceChildren(workspace);
    bindDivider($('.tab-divider'));
    for (const t of S.tabs.items) {
      t.pane = null;
      if (t !== active) t.root = null;
    }
    draw();
    select(active, false);
  }

  function buildPane(tab) {
    const p = findProject(tab.pid), q = question(tab);
    if (!tab.root) {
      const template = document.createElement('template');
      template.innerHTML = projectHtml(p, q, false);
      tab.root = template.content.firstElementChild;
      initEditor(tab.root, q);
      tab.ed = $('.answer-wrap textarea', tab.root);
    }

    const title = [p.name, p.questions.indexOf(q) + 1 + '번', q.title].join(' ');
    tab.ed.setAttribute('aria-label', title);
    const pane = tab.pane = document.createElement('section');
    pane.className = 'tab-pane';
    pane.innerHTML = '<div class="tab-strip"><button class="doc-name" draggable="true"></button>' +
      '<button class="doc-close" title="탭 닫기">×</button></div>';
    const name = $('.doc-name', pane);
    name.textContent = p.name;
    name.title = title;
    name.dataset.pid = p.id;
    name.dataset.qid = q.id;
    name.onclick = () => select(tab);
    const closeButton = $('.doc-close', pane);
    closeButton.setAttribute('aria-label', title + ' 닫기');
    closeButton.onclick = () => close(tab);

    // 기존 문항 링크를 탭 제목 옆으로 옮겨 드래그와 키보드 조작을 그대로 쓴다.
    const list = $('.qlist', tab.root);
    $('.rz[data-rz="ql"]', tab.root).remove();
    for (const [i, link] of $$('.qitem', list).entries()) {
      $('.qbody', link).remove();
      link.title = (i + 1) + '번 ' + (p.questions[i].title || '제목 없음');
      link.setAttribute('aria-label', link.title);
      if (link.classList.contains('active')) link.setAttribute('aria-current', 'true');
    }
    const add = $('.add-q', list);
    if (add) add.textContent = '+';
    list.addEventListener('wheel', e => {
      if (e.ctrlKey || e.deltaX || list.scrollWidth <= list.clientWidth) return;
      e.preventDefault();
      list.scrollLeft += e.deltaY;
    }, { passive: false });
    name.after(list);
    pane.append(tab.root);
  }

  function revealNumber(list) {
    if (!list.clientWidth || list.scrollWidth <= list.clientWidth) return;
    const link = $('.qitem.active', list);
    if (link.offsetLeft < list.scrollLeft || link.offsetLeft + link.offsetWidth > list.scrollLeft + list.clientWidth) {
      list.scrollLeft = link.offsetLeft - (list.clientWidth - link.offsetWidth) / 2;
    }
  }

  function draw() {
    const desk = $('.tab-desk');
    const { items, share } = S.tabs;
    numberObserver?.disconnect();
    for (const pane of $$('.tab-pane')) if (!items.some(t => t.pane === pane)) pane.remove();
    for (const t of items) if (!t.pane) buildPane(t);
    if (desk.firstElementChild !== items[0].pane) desk.prepend(items[0].pane);
    if (desk.lastElementChild !== items[1].pane) desk.append(items[1].pane);
    setShare(share);
    // 창 크기뿐 아니라 경계선이나 도구 패널을 움직일 때도 선택 번호를 보이게 한다.
    numberObserver ??= new ResizeObserver(entries => entries.forEach(e => revealNumber(e.target)));
    for (const t of items) numberObserver.observe($('.qlist', t.pane));
  }

  function setShare(value) {
    const share = S.tabs.share = Math.max(30, Math.min(70, Math.round(value)));
    $('.tab-desk').style.setProperty('--left-share', share + '%');
    $('.tab-divider').setAttribute('aria-valuenow', share);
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
      const rect = bar.parentElement.getBoundingClientRect();
      setShare(100 * (e.clientX - rect.left) / rect.width);
    };
    bar.onlostpointercapture = () => bar.classList.remove('active');
    bar.ondblclick = () => setShare(50);
    bar.onkeydown = e => {
      if (!['ArrowLeft', 'ArrowRight', 'Home'].includes(e.key)) return;
      e.preventDefault();
      const step = (e.shiftKey ? 5 : 1) * (e.key === 'ArrowLeft' ? -1 : 1);
      setShare(e.key === 'Home' ? 50 : S.tabs.share + step);
    };
  }

  function followEditor(e) {
    if (!S.tabs) return;
    const pane = e.target.closest?.('.tab-pane');
    if (!pane || pane === S.tabs.active.pane || e.target.closest('.doc-close')) return;
    const tab = S.tabs.items.find(t => t.pane === pane);
    if (tab) select(tab, false);
  }
  // 포커스를 받지 않는 링크와 버튼도 원래 속한 문항에 작용해야 한다.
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
  document.addEventListener('click', e => {
    const el = e.target.closest(source);
    if (!el || el.matches('.doc-name') || !curQuestion() || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.shiftKey) {
      e.preventDefault();
      const rightActive = S.tabs && S.tabs.items[1] === S.tabs.active;
      open(el.dataset, rightActive ? 0 : 1);
    } else if (S.tabs && !S.recoveryDrafts.has(el.dataset.pid) && findProject(el.dataset.pid)?.questions.length) {
      e.preventDefault();
      const selected = S.tabs.active.pid === el.dataset.pid
        ? S.tabs.active : S.tabs.items.find(t => t.pid === el.dataset.pid);
      open(el.dataset.qid || !selected ? el.dataset : selected);
    }
  }, true);
  return { mount, leave, reconcile, open, close, pick, place };
})();
