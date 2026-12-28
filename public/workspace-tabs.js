'use strict';

// 한 문항에는 하나의 편집기만 둔다. 각 칸은 선택된 탭과 나머지 탭을 함께 보관한다.
const WorkspaceTabs = (() => {
  const same = (a, b) => a.pid === b.pid && a.qid === b.qid;
  const group = tab => ({ items: [tab], selected: tab });
  const all = groups => groups.flatMap(g => g.items);
  const owner = (groups, tab) => groups.find(g => g.items.includes(tab));

  function detach(g, tab) {
    const at = g.items.indexOf(tab);
    g.items.splice(at, 1);
    if (g.selected === tab) g.selected = g.items[at] || g.items[at - 1];
  }

  // 칸을 지정하지 않은 클릭은 이미 열려 있는 탭을 그 자리에서 선택한다.
  function place(groups, active, target, side) {
    const existing = all(groups).find(t => same(t, target));
    const tab = existing || target;
    const from = owner(groups, tab);
    if (side == null) {
      const to = from || owner(groups, active);
      if (!from) to.items.push(tab);
      to.selected = tab;
    } else if (groups.length === 1 && (!from || from.items.length > 1)) {
      if (from) detach(from, tab);
      groups.splice(side, 0, group(tab));
    } else {
      const to = groups[side] || groups[0];
      if (from && from !== to && from.items.length === 1) {
        groups.reverse();
      } else {
        if (from && from !== to) detach(from, tab);
        if (from !== to) to.items.push(tab);
        to.selected = tab;
      }
    }
    return tab;
  }

  function pick(p, current, index, opened) {
    const available = q => !opened.some(t => t.pid === p.id && t.qid === q.id);
    if (p.id !== current.pid && p.questions[index]) return p.questions[index];
    return p.questions.find(available) || p.questions.find(q => q.id !== current.qid) || p.questions[0];
  }

  const question = t => findProject(t.pid)?.questions.find(q => q.id === t.qid);
  function leave() {
    Object.assign(S.prefs, S.tabs.before);
    S.tabs = null;
  }

  // 다른 창에서 삭제·복구되거나 주소로 다른 문항에 들어간 경우 이전 DOM으로 쓰지 않는다.
  function reconcile(p) {
    const { groups, active } = S.tabs;
    if (!p || !same(active, S.route) || !question(active) || S.recoveryDrafts.has(p.id)) {
      leave();
    } else {
      for (const g of groups) {
        for (const t of [...g.items]) {
          if (!question(t) || S.recoveryDrafts.has(t.pid)) detach(g, t);
        }
      }
      S.tabs.groups = groups.filter(g => g.items.length);
      if (all(groups).length < 2) leave();
    }
    applyLayout();
  }

  function open({ pid, qid }, side) {
    const p = findProject(pid), current = S.current;
    if (!p || !curQuestion() || S.recoveryDrafts.has(current.pid)) return;
    if (S.recoveryDrafts.has(pid)) return toast('먼저 이 지원서의 임시본을 확인해 주세요.');
    const opened = S.tabs ? all(S.tabs.groups) : [current];
    const q = qid ? p.questions.find(item => item.id === qid)
      : pick(p, current, curProject().questions.indexOf(curQuestion()), opened);
    if (!q) return toast('열 수 있는 문항이 없습니다.');
    const target = { pid, qid: q.id };
    if (!S.tabs) {
      if (same(current, target)) return $('#ed').focus();
      const active = { ...current };
      S.tabs = { active, groups: [group(active)], share: 50, before: { sideHidden: S.prefs.sideHidden } };
      S.prefs.sideHidden = true;
      applyLayout();
      mount();
    }
    const { groups, active } = S.tabs;
    const tab = place(groups, active, target, side);
    draw();
    select(tab);
  }

  function close(tab) {
    const { groups, active } = S.tabs;
    const g = owner(groups, tab);
    detach(g, tab);
    if (!g.items.length) groups.splice(groups.indexOf(g), 1);
    const next = active === tab ? g.selected || groups[0].selected : active;
    if (all(groups).length === 1) {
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
      return;
    }
    tab.root.remove();
    draw();
    select(next);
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
    const { groups, active } = S.tabs;
    const g = owner(groups, tab);
    if (g.selected !== tab) {
      g.selected = tab;
      draw();
    }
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
    for (const pane of $$('.tab-pane')) pane.classList.toggle('current', pane === g.pane);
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
    for (const g of S.tabs.groups) {
      g.pane = null;
      for (const t of g.items) if (t !== active) t.root = null;
    }
    draw();
    select(active, false);
  }

  function editor(tab, p, q) {
    if (tab.root) return;
    const template = document.createElement('template');
    template.innerHTML = projectHtml(p, q, false);
    tab.root = template.content.firstElementChild;
    initEditor(tab.root, q);
    tab.ed = $('.answer-wrap textarea', tab.root);
  }

  function draw() {
    const desk = $('.tab-desk'), divider = $('.tab-divider');
    const { groups, share } = S.tabs;
    divider.hidden = groups.length === 1;
    for (const pane of $$('.tab-pane')) if (!groups.some(g => g.pane === pane)) pane.remove();
    groups.forEach((g, i) => {
      if (!g.pane) {
        g.pane = document.createElement('section');
        g.pane.className = 'tab-pane';
        g.pane.innerHTML = '<div class="tab-strip"></div>';
        const row = $('.tab-strip', g.pane);
        row.addEventListener('wheel', e => {
          if (e.ctrlKey || e.deltaX || row.scrollWidth <= row.clientWidth) return;
          e.preventDefault();
          row.scrollLeft += e.deltaY;
        }, { passive: false });
      }
      if (!i && desk.firstElementChild !== g.pane) desk.prepend(g.pane);
      if (i && desk.lastElementChild !== g.pane) desk.append(g.pane);
      const strip = $('.tab-strip', g.pane);
      strip.replaceChildren();
      for (const t of g.items) {
        const p = findProject(t.pid), q = question(t);
        editor(t, p, q);
        const selected = t === g.selected;
        const number = p.questions.indexOf(q) + 1;
        const title = `${p.name} · ${number}번 ${q.title || ''}`;
        t.ed.setAttribute('aria-label', title);
        if (t.root.parentElement !== g.pane) g.pane.append(t.root);
        t.root.hidden = !selected;
        const item = document.createElement('div');
        item.className = 'doc-tab' + (selected ? ' selected' : '');
        item.innerHTML = `<button class="doc-name" draggable="true" data-pid="${esc(p.id)}" data-qid="${esc(q.id)}"
          aria-pressed="${selected}"><span>${esc(p.name)}</span><span>${number}번</span><span>${esc(q.title)}</span></button>
          <button class="doc-close" title="탭 닫기" aria-label="${esc(title)} 닫기">×</button>`;
        const name = $('.doc-name', item);
        name.title = [title, q.prompt].filter(Boolean).join('\n');
        name.onclick = () => select(t);
        $('.doc-close', item).onclick = () => close(t);
        strip.append(item);
      }
      const chosen = $('.selected', strip);
      if (chosen.offsetLeft < strip.scrollLeft) strip.scrollLeft = chosen.offsetLeft;
      else if (chosen.offsetLeft + chosen.offsetWidth > strip.clientWidth + strip.scrollLeft)
        strip.scrollLeft = chosen.offsetLeft + chosen.offsetWidth - strip.clientWidth;
    });
    setShare(share);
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
    const root = e.target.closest?.('.proj');
    if (!root || root === S.tabs.active.root) return;
    const tab = S.tabs.groups.find(g => g.selected.root === root)?.selected;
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
      const rightActive = S.tabs && S.tabs.groups[1]?.selected === S.tabs.active;
      open(el.dataset, rightActive ? 0 : 1);
    } else if (S.tabs && !S.recoveryDrafts.has(el.dataset.pid) && findProject(el.dataset.pid)?.questions.length) {
      e.preventDefault();
      const selected = S.tabs.groups.find(g => g.selected.pid === el.dataset.pid)?.selected;
      open(el.dataset.qid || !selected ? el.dataset : selected);
    }
  }, true);
  return { mount, leave, reconcile, open, close, pick, place };
})();
