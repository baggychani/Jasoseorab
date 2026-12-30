'use strict';
// 브라우저가 창 수명 동안만 유지하는 잠금으로 종료 신호 누락을 보완한다.
// 같은 저장소에 잠금을 얻은 기록이 있는 창만 확인한다. 다른 브라우저나
// 구버전 창은 잠금 목록에 없어도 서버의 저장 확인을 그대로 거친다.
const UpdateWindows = (() => {
  const prefix = 'js-update-window:';
  const url = id => '/api/update/window?id=' + id;
  const end = id => url(id) + '&closed&final';

  async function reconcile(id) {
    try {
      if (!navigator.locks?.query) return;
      // 잠금 조회 중 새로 열린 창이 후보에 들어가지 않도록 기록부터 읽는다.
      const others = Object.keys(localStorage).filter(key => key.startsWith(prefix) && key !== prefix + id);
      if (!others.length) return;
      const { held } = await navigator.locks.query();
      const alive = new Set(held.map(lock => lock.name));
      if (!alive.has(prefix + id)) return;
      await Promise.all(others.map(async key => {
        const other = key.slice(prefix.length);
        if (alive.has(key) || !/^[a-z0-9]{1,48}$/.test(other)) return;
        const res = await fetch(end(other), { method: 'POST', signal: AbortSignal.timeout(2000) });
        if (res.ok) localStorage.removeItem(key);
      }));
    } catch { /* 저장소·잠금·통신을 확인할 수 없으면 창을 임의로 제외하지 않는다. */ }
  }

  function open(id) {
    let closed = false, release;
    const untilClosed = new Promise(resolve => { release = resolve; });
    try {
      if (navigator.locks?.query) navigator.locks.request(prefix + id, () => {
        if (closed) return;
        localStorage.setItem(prefix + id, '1');
        reconcile(id);
        return untilClosed;
      }).catch(() => {});
    } catch { /* Web Locks를 지원하지 않아도 기존 종료 통지는 보낸다. */ }
    return () => {
      closed = true;
      release();
      navigator.sendBeacon(end(id));
    };
  }
  return { open, reconcile, url };
})();

// ---------- 업데이트 창 ----------
// 창을 열면 서버가 새 버전을 확인하고 설치 파일까지 받아 둔다. 준비되면 여기서 묻고, 누르면 저장한 뒤 설치한다.
// 기기 연동 가림막에 멈춘 창에서도 업데이트할 수 있게 그 위에 띄운다.
function watchUpdates() {
  const opened = Date.now();
  let id, url, closeWindow;
  const LATER = 'js-update-later', channel = new BroadcastChannel('jasoseorab-install');
  let interacted = false, prompted = false, failure = '', summary = '', ticket = '', refused = '';
  const markWork = e => { if (e.isTrusted) interacted = true; };
  for (const type of ['pointerdown', 'keydown', 'input']) {
    window.addEventListener(type, markWork, { capture: true, once: true });
  }
  let timer, enabled = true, tag = null, box = null, installing = false;

  async function report(retry = false) {
    if (!closeWindow) return;
    const reporting = id;
    clearTimeout(timer);
    let wait = 30000;
    try {
      const res = await fetch(url + (retry === true ? '&retry' : ''), { method: 'POST' });
      if (res.ok) {
        const state = await res.json();
        if (!closeWindow || reporting !== id || installing) return;
        enabled = state.enabled;
        if (state.checking) wait = 1500;
        tag = state.pending;
        failure = state.failed || '';
        summary = state.summary || '';
        notice(failure);
        const startup = !prompted && !interacted && Date.now() - opened < 12000;
        if ((tag || failure) && startup && !box && !working() &&
            (failure || store.get(LATER, null) !== tag) && claimPrompt()) {
          prompted = true;
          if (failure) showFailure();
          else ask();
        }
      }
    } catch { /* 일시적인 연결 실패는 다음 확인 때 재시도 */ }
    if (enabled && !installing && closeWindow && reporting === id) timer = setTimeout(report, wait);
  }

  function claimPrompt() {
    const last = store.get('updatePrompt', {});
    const key = tag || failure;
    if (last.key === key && Date.now() - last.time < 15000) return false;
    store.set('updatePrompt', { key, time: Date.now() });
    return true;
  }

  const working = () => $('#modal-root').children.length > 0 || hasPendingWrites();
  const version = () => esc(tag.replace(/^v/, ''));

  function notice(failed) {
    S.updateNotice = failed ? '업데이트 확인 필요' : tag ? tag.replace(/^v/, '') + ' 업데이트' : '';
    const button = $('#update-notice');
    if (button) {
      if (!button.classList.contains('compact')) button.textContent = S.updateNotice;
      button.title = S.updateNotice;
      button.hidden = !S.updateNotice;
    }
  }

  function show(body, acts = '') {
    if (!box) {
      box = document.createElement('div');
      box.className = 'sywall upd-wall';
      box.addEventListener('click', e => {
        const act = e.target.closest('button')?.dataset.upd;
        if (act === 'now') install();
        else if (act === 'later') { if (tag && !failure) store.set(LATER, tag); hide(); }
        else if (act === 'check') { hide(); report(true); }
        else if (act === 'reload') location.reload();
      });
      box.addEventListener('keydown', e => {
        e.stopPropagation(); // 뒤에 있는 화면의 단축키가 눌리지 않게
        if (e.key === 'Escape') $('[data-upd="later"]', box)?.click();
      });
      document.body.appendChild(box);
      $('#app').inert = true;
    }
    box.innerHTML = `<div class="sywall-card" role="dialog" aria-modal="true" aria-labelledby="upd-title" tabindex="-1">
      <span class="upd-icon" aria-hidden="true"><i></i><i></i><i></i></span>${body}${acts ? `<div class="sy-acts">${acts}</div>` : ''}</div>`;
    ($('.btn.primary', box) || $('.sywall-card', box)).focus({ preventScroll: true });
  }
  function hide() {
    box?.remove();
    box = null;
    $('#app').inert = $('#modal-root').children.length > 0;
  }

  function ask() {
    show(`<h2 id="upd-title">새 버전이 나왔어요</h2><p>${esc(APP_VERSION)} → ${version()}</p>
      ${summary ? '<p style="white-space:pre-line;text-align:left">' + esc(summary) + '</p>' : ''}
      <p>나중에를 선택하면 자소서랍 창을 모두 닫을 때 설치해요.</p>`,
      '<button class="btn ghost" data-upd="later">나중에</button><button class="btn primary" data-upd="now">지금 업데이트</button>');
  }
  function progress(text) {
    // 저장에서 설치로 넘어갈 때 로고의 움직임과 대화상자 포커스를 유지한다.
    const status = box && $('.sy-live span', box);
    if (status) status.textContent = text;
    else show(`<h2 id="upd-title">업데이트하고 있어요</h2><div class="sy-live" role="status"><i></i><span>${esc(text)}</span></div>`);
  }
  function showFailure() {
    show('<h2 id="upd-title">업데이트를 마치지 못했어요</h2><p>' + esc(failure) + '</p>',
      '<button class="btn ghost" data-upd="later">닫기</button>' +
      (tag ? '<button class="btn primary" data-upd="now">다시 설치</button>' : '<button class="btn primary" data-upd="check">다시 확인</button>'));
  }

  function fail(message) {
    installing = false;
    show(`<h2 id="upd-title">업데이트하지 못했어요</h2><p>${esc(message)}</p>`,
      '<button class="btn ghost" data-upd="later">지금 버전으로 계속 쓰기</button><button class="btn primary" data-upd="now">다시 시도</button>');
    report();
  }

  const ping = async () => {
    try { return await (await fetch('/api/ping', { signal: AbortSignal.timeout(3000) })).json(); } catch { return null; }
  };

  // 창마다 편집을 잠그고 마지막 저장을 마친 뒤 동일한 설치 요청에 응답한다.
  async function flush() {
    if ([...aiSessions.values()].some(s => s.busy)) throw new Error('ChatGPT 답변을 받은 뒤 다시 시도해 주세요.');
    if ($('#modal-root').children.length) throw new Error('열린 편집 창을 저장하거나 닫아 주세요.');
    if (hasPendingWrites()) await saveAll();
    if (S.conflict || hasPendingWrites()) throw new Error('저장하지 못한 글이 있어요. 저장 후 다시 시도해 주세요.');
    const form = $('#main[data-view=new] form.np, .xfer-rail:has([name="name"])');
    if (form) {
      const values = [...form.elements].filter(el => el.name).map(el => [el.name, el.value, el.checked]);
      sessionStorage.setItem('update-form', JSON.stringify({ path: location.hash, values, step: $('[aria-current=step]', form)?.dataset.step }));
    }
  }

  channel.onmessage = async ({ data }) => {
    if (!closeWindow || data.id === id) return;
    if (data.kind === 'prepare' && !installing) {
      installing = true;
      ticket = data.ticket;
      clearTimeout(timer);
      progress('다른 창과 함께 저장하는 중');
      try {
        await flush();
        if (!closeWindow || ticket !== data.ticket) return;
        const res = await fetch(url + '&ready=' + ticket, { method: 'POST' });
        if (!res.ok) throw new Error('다른 창의 저장을 확인하지 못했어요.');
      } catch (e) {
        if (!closeWindow || ticket !== data.ticket) return;
        channel.postMessage({ kind: 'refused', ticket, id, error: e.message });
        installing = false;
        hide();
        report();
      }
      return;
    }
    if (!ticket || ticket !== data.ticket) return;
    if (data.kind === 'refused') refused = data.error;
    if (data.kind === 'resume') { ticket = ''; installing = false; hide(); report(); }
    if (data.kind === 'install') {
      progress('설치하는 중 · 끝나면 자동으로 다시 열려요');
      finish(data.boot).catch(e => fail(e.message));
    }
  };

  async function install() {
    if (installing || !tag) return;
    installing = true;
    ticket = uid();
    refused = '';
    clearTimeout(timer);
    progress('쓰던 글을 저장하는 중');
    try {
      await flush();
      const before = await ping();
      if (!before) throw new Error('서버를 확인할 수 없어요.');
      await UpdateWindows.reconcile(id);
      channel.postMessage({ kind: 'prepare', id, ticket });
      const end = Date.now() + 10000;
      while (true) {
        if (refused) throw new Error(refused);
        const res = await fetch('/api/update/apply?' + new URLSearchParams({ id, ticket, tag }), { method: 'POST' });
        if (res.ok) break;
        const data = await res.json();
        if (!data.error?.startsWith('다른 자소서랍 창')) throw new Error(data.error);
        if (Date.now() >= end) throw new Error('다른 창이 열려 있다면 저장하고 닫아 주세요. 이미 닫았다면 잠시 후 다시 시도해 주세요.');
        await new Promise(resolve => setTimeout(resolve, 350));
        await UpdateWindows.reconcile(id);
      }
      channel.postMessage({ kind: 'install', id, ticket, boot: before.boot });
      progress('설치하는 중 · 끝나면 자동으로 다시 열려요');
      await finish(before.boot);
    } catch (e) {
      channel.postMessage({ kind: 'resume', id, ticket });
      fail(e instanceof TypeError ? '자소서랍 서버에 연결하지 못했어요.' : e.message);
    }
  }

  // 서버가 꺼졌다가 다른 서버로 다시 켜질 때까지 기다린다.
  async function finish(boot) {
    const end = Date.now() + 4 * 60 * 1000;
    while (Date.now() < end) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      const now = await ping();
      if (!now || now.boot === boot) continue;
      if (now.version !== APP_VERSION) { location.reload(); return; }
      const res = await (await fetch(url, { method: 'POST' })).json();
      throw new Error('설치가 끝나지 않아 쓰던 버전으로 다시 켰어요.' + (res.failed ? ` (${res.failed})` : ''));
    }
    show('<h2 id="upd-title">업데이트가 오래 걸리고 있어요</h2><p>자소서랍을 껐다 켠 뒤 확인해 주세요.</p>',
      '<button class="btn primary" data-upd="reload">새로고침</button>');
  }

  ACTIONS['update-open'] = () => { if (!box) { if (failure) showFailure(); else if (tag) ask(); } };
  function connect() {
    id = uid();
    url = UpdateWindows.url(id);
    closeWindow = UpdateWindows.open(id);
    report();
  }
  window.addEventListener('pagehide', () => {
    clearTimeout(timer);
    closeWindow?.();
    closeWindow = null;
  });
  window.addEventListener('pageshow', e => { if (e.persisted && !closeWindow) connect(); });
  connect();
}

function restoreUpdateForm() {
  try {
    const saved = JSON.parse(sessionStorage.getItem('update-form') || 'null');
    sessionStorage.removeItem('update-form');
    if (!saved || saved.path !== location.hash) return;
    const form = $('#main[data-view=new] form.np, .xfer-rail:has([name="name"])');
    if (!form) return;
    for (const [name, value, checked] of saved.values) {
      const el = [...form.elements].find(x => x.name === name && (x.type !== 'radio' || x.value === value));
      if (!el) continue;
      if (['checkbox', 'radio'].includes(el.type)) el.checked = checked;
      else el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    for (let i = 1; i <= Math.min(2, Number(saved.step)); i++) {
      $('[data-step="' + i + '"]', form)?.click();
    }
  } catch { /* 저장 공간을 차단한 브라우저에서는 복원할 폼이 없다. */ }
}
