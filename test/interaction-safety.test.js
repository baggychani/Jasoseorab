'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const noop = () => {};
const script = name => fs.readFileSync(require.resolve('../public/' + name + '.js'), 'utf8');

function page(writing = {}, localStorage) {
  const nodes = {}, events = {};
  const root = nodes['#modal-root'] = { children: [] };
  const document = {
    addEventListener: (name, fn) => { (events[name] ||= []).push(fn); },
    querySelector: key => nodes[key], querySelectorAll: () => [],
    documentElement: { style: { setProperty: noop }, dataset: {} },
    body: { classList: { toggle: noop, add: noop }, appendChild: noop },
    createElement: () => ({ addEventListener: noop, select: noop, remove: noop }),
    execCommand: () => false,
  };
  nodes['#app'] = {};
  nodes['#toast'] = {};
  const ctx = vm.createContext({
    document, window: { addEventListener: document.addEventListener, innerWidth: 1200 }, navigator: {}, localStorage,
    JasoWriting: writing, NAV_I: {}, requestAnimationFrame: noop, setTimeout: noop, clearTimeout: noop,
    structuredClone, deleteButton: () => '', markDirty: noop, saveNow: noop, location: { hash: '#/p/A/q' },
    FormData: class { get() { return null; } },
  });
  const run = code => vm.runInContext(code, ctx);
  run(script('deadline'));
  run(script('project-schema'));
  run(script('workspace-state'));
  run(script('app'));
  run(script('editor-history'));
  run(script('editor-recovery'));
  const S = run('S'), actions = run('ACTIONS');
  const emit = (k, e) => events[k].forEach(fn => fn(e));
  return { ctx, run, nodes, root, S, actions, emit };
}

test('새 창은 이전 접힘 설정과 무관하게 왼쪽 메뉴만 펼치고 너비와 도구 선택은 복원한다', () => {
  let prefs = { navHidden: true, sideHidden: false, layout: { nav: 252, side: 415 }, tab: 'hist', size: 20 };
  const storage = {
    getItem: key => key === 'prefs' ? JSON.stringify(prefs) : null,
    setItem: (key, value) => { if (key === 'prefs') prefs = JSON.parse(value); },
  };
  for (const store of [undefined, storage]) {
    const { S } = page({}, store);
    assert.equal(S.prefs.navHidden, false);
    assert.equal(S.prefs.sideHidden, true);
  }
  const { S, ctx } = page({}, storage);
  assert.equal(S.prefs.tab, 'hist');
  assert.equal(S.prefs.size, 20);
  Object.assign(S.prefs, { navHidden: true, sideHidden: false });
  ctx.savePrefs();
  assert.equal(S.prefs.navHidden, true);
  assert.equal(S.prefs.sideHidden, false);
  assert.ok(!('navHidden' in prefs) && !('sideHidden' in prefs));
  const next = page({}, storage).S.prefs;
  assert.equal(next.navHidden, false);
  assert.equal(next.sideHidden, true);
  assert.deepEqual({ ...next.layout }, { nav: 252, side: 415 });
  assert.equal(next.tab, 'hist');
});

test('쓰던 두 문항이 있어도 새 창은 홈에서 열고 탭을 누를 때까지 편집을 기다린다', () => {
  for (const hash of ['', '#/', '#/p/A/q', '#/p/B/r', '#/archive']) {
    const { S, run, ctx } = page();
    S.projects = [{ id: 'A', questions: [{ id: 'q' }] }, { id: 'B', questions: [{ id: 'r' }] }];
    const active = { pid: 'A', qid: 'q', pos: { start: 3, end: 5 } };
    const other = { pid: 'B', qid: 'r' };
    const layout = { active, items: [active, other], pair: [other, active], share: 60, inEditor: true };
    ctx.location.hash = hash;
    ctx.history = { replaceState: (_, __, address) => { ctx.location.hash = address; } };
    ctx.WorkspaceSession = { load: () => layout };
    const tabs = run(script('workspace-tabs') + '\nWorkspaceTabs');
    tabs.resume();
    assert.equal(ctx.location.hash, hash);
    assert.equal(tabs.writing(), active);
    assert.ok(!S.tabs);
    S.route = { view: 'project', pid: 'A', qid: 'q' };
    tabs.reconcile(S.projects[0]);
    assert.equal(S.tabs.active, active);
    assert.deepEqual(S.tabs.pair, [other, active]);
    assert.equal(S.tabs.share, 60);
    assert.equal(S.tabs.active.pos.start, 3);
  }
});

test('시작 중 자료 폴더가 바뀌면 복구를 멈추고 같은 폴더에서만 임시본을 읽는다', async () => {
  const { ctx, nodes, S } = page();
  ctx.watchUpdates = ctx.applyEditorPrefs = noop;
  nodes['#main'] = {};
  let folderId = 'other';
  ctx.api = async (_, url) => {
    if (url === '/info') return { revision: 9, dataDir: 'folder', sync: { folderId: 'right' } };
    if (url === '/projects?state=1') return []; // 이전 서버의 응답
    return { list: [], version: '', dataDir: 'folder', folderId };
  };
  const called = [];
  ctx.SpecFiles = { setCounts: noop };
  ctx.EditorSave = {
    loadRecoveryDrafts: noop,
    recoverListDrafts() { called.push([S.dataDir, S.listFolderId]); },
  };
  ctx.LibraryDrafts = { adoptOldFolder: noop, load: noop, resume: async () => {} };
  ctx.aiPurgeChats = ctx.route = ctx.restoreUpdateForm = noop;
  ctx.MaterialFiles = { tidy: noop };
  ctx.WhatsNew = { showAfterUpdate: noop };
  ctx.PhoneNotes = { start: noop };
  await ctx.init();
  assert.match(nodes['#main'].innerHTML, /자료 폴더가 바뀌었습니다/);
  assert.deepEqual(called, []);
  folderId = 'right';
  await ctx.init();
  assert.deepEqual(called, [['folder', 'right']]);
});

test('핸드폰의 보관 변경과 지난 글 표시가 열린 화면에 한 번씩 반영된다', async () => {
  const { ctx, S, run, emit } = page();
  const state = { projectAt: 1, historyAt: 0, recent: [], asks: [] };
  const project = { id: 'A', updatedAt: 1, archivedAt: 1, pinned: true, questions: [] };
  let projects = 0, history = 0, renders = 0;
  ctx.MAT_FIELDS = [];
  ctx.syWall = false;
  ctx.crypto = {};
  ctx.JasoDrafts = require('../public/draft-store');
  ctx.SpecFiles = { setCounts: () => false };
  ctx.render = () => { renders++; };
  ctx.renderTabBody = () => { history++; };
  S.sync = { on: true };
  S.serverRevision = 1;
  S.prefs.tab = 'hist';
  S.projects = [{ id: 'A', updatedAt: 0 }];
  S.history = { list: { isConnected: true } };
  ctx.document.hasFocus = () => true;
  ctx.document.visibilityState = 'visible';
  ctx.api = async (_, route) => {
    if (route === '/phone') return state;
    if (route === '/projects?state=1') { projects++; return { projects: [structuredClone(project)], info: { broken: [] } }; }
    return { list: [], version: '' };
  };
  run(script('editor-save'));
  run(script('phone'));
  const check = run('PhoneNotes.start');
  emit('compositionstart');
  await check();
  assert.deepEqual([projects, history], [0, 0]);
  emit('compositionend');
  await check();
  await check();
  assert.deepEqual([projects, history, renders, S.projects[0].archivedAt, S.projects[0].pinned], [1, 0, 1, 1, true]);
  Object.assign(project, { updatedAt: 2, archivedAt: null, pinned: false });
  state.projectAt = 2;
  await check();
  assert.deepEqual([projects, history, renders, S.projects[0].archivedAt, S.projects[0].pinned], [2, 0, 2, null, false]);
  state.historyAt = 3;
  await check();
  await check();
  assert.deepEqual([projects, history, renders], [3, 1, 2]);
});

test('소재 저장 뒤 파일이 복구되지 않았으면 휴지통 확인을 안내한다', async () => {
  const { ctx, nodes } = page();
  ctx.Blob = Blob;
  ctx.fetch = async () => ({
    ok: true, headers: { get: noop }, json: async () => ({ materialRecoveryPending: true }),
  });
  await ctx.api('PUT', '/materials');
  assert.match(nodes['#toast'].textContent, /휴지통/);
});

function settingsPage() {
  const app = page();
  const { ctx, run, nodes, root, S, emit } = app;
  run(script('project-forms'));
  ctx.renderProject = noop;
  ctx.refreshProjectViews = noop;
  const p = { id: 'A', name: 'A', defaultLimit: {}, questions: [{ id: 'q', title: 'old', limit: {} }, { id: 'r' }] };
  const b = { id: 'B', name: 'B', defaultLimit: {}, questions: [{ id: 'b' }] };
  S.projects = [p, b];
  S.current = { pid: 'A', qid: 'q' };
  S.route = { view: 'project', pid: 'A', qid: 'q' };
  let submit;
  const button = { addEventListener: noop, style: { setProperty: noop } };
  const form = {
    dataset: { form: 'question', qid: 'q' }, isConnected: true,
    addEventListener(k, fn) { if (k === 'submit') submit = fn; },
    closest: key => key === '.modal-back' ? button : null, querySelector: () => button, querySelectorAll: () => [],
    elements: { namedItem: () => ({ value: 'edited', checked: false, setCustomValidity: noop }) },
    requestSubmit: () => submit({ preventDefault: noop }),
  };
  nodes['#modal-root form[data-form]'] = form;
  root.children = [form];
  const save = () => emit('keydown', { ctrlKey: true, code: 'KeyS', key: 's', preventDefault: noop, target: form });
  return { ...app, p, b, form, save };
}

test('설정은 원래 지원서에만 저장한다. 순서 이동은 양식과 함께 저장한다', () => {
  const { ctx, S, actions, p, b, form, save } = settingsPage();
  const move = { dataset: { d: '1' }, closest: () => form };
  actions['question-settings']();
  actions['q-move'](move);
  assert.equal(p.questions[0].id, 'q');
  assert.match(ctx.modalDiscardMessage(), /저장하지 않고/);
  actions['q-move']({ ...move, dataset: { d: '-1' } });
  assert.equal(ctx.modalDiscardMessage(), '');
  actions['q-move'](move);
  S.current = { pid: 'B', qid: 'b' };
  actions['q-move'](move);
  actions['q-delete'](move);
  save();
  assert.equal(b.questions[0].id, 'b');
  assert.equal(p.questions[0].title, 'old');
  S.current = { pid: 'A', qid: 'q' };
  save();
  assert.equal(p.questions[1].title, 'edited');
  assert.equal(p.questions[1].prompt, 'edited');
  form.dataset = { form: 'project' };
  actions['project-settings']();
  S.current.pid = 'B';
  save();
  assert.equal(b.name, 'B');
  S.current.pid = 'A';
  save();
  assert.equal(p.name, 'edited');
});

test('빈 보관함에는 검색창과 홈 이동 버튼 없이 안내만 남긴다', () => {
  const { run, nodes, S } = page();
  run(script('home'));
  nodes['#main'] = {};
  S.archiveQuery = '이전 검색어';
  run('renderArchive()');
  assert.match(nodes['#main'].innerHTML, /보관한 지원서가 없어요/);
  assert.doesNotMatch(nodes['#main'].innerHTML, /홈으로|archive-search|href="#\/"/);
  assert.equal(S.archiveQuery, '');
});

test('왼쪽 메뉴는 접거나 모든 지원서를 보관해도 보관함과 답변 검색을 따로 넣지 않는다', () => {
  const { ctx, run, nodes, S } = page();
  Object.assign(ctx, {
    LOGO: '', PhoneNotes: { button: noop }, syncCardHTML: noop, toolIcon: noop, liveItems: () => [],
  });
  nodes['#nav'] = {};
  S.projects = [{ id: 'p', archivedAt: 1 }];
  run(script('home'));
  for (const compact of [false, true]) {
    S.prefs.navHidden = compact;
    run('renderNav()');
    const nav = nodes['#nav'].innerHTML;
    assert.doesNotMatch(nav, /href="#\/(archive|search)"/);
    for (const view of ['', 'calendar', 'specs', 'materials', 'trash']) {
      assert.ok(nav.includes(`href="#/${view}"`));
    }
  }
});

test('목록에서 보관과 해제는 선택한 지원서에만 적용하고 편집기와 고정을 유지한다', async () => {
  const { ctx, run, nodes, S, actions, p, b } = settingsPage();
  const current = S.current, saved = [];
  Object.assign(ctx, {
    LOGO: '', PhoneNotes: { button: noop }, syncCardHTML: noop, toolIcon: noop,
    liveItems: () => [], markDirty: project => saved.push(project),
  });
  nodes['#nav'] = {};
  S.prefs.navHidden = false;
  b.pinned = true;
  b.status = 'submitted';
  const target = { dataset: { pid: b.id } };
  run(script('home'));
  S.recoveryDrafts.set(b.id, []);
  await actions['archive-project'](target);
  assert.equal(b.archivedAt, undefined);
  S.recoveryDrafts.delete(b.id);
  await actions['archive-project'](target);
  await actions['archive-project'](target);
  assert.deepEqual(saved, [b]);
  assert.ok(b.archivedAt > 0);
  assert.doesNotMatch(nodes['#nav'].innerHTML, /href="#\/(archive|search)"/);
  assert.match(nodes['#nav'].innerHTML, /href="#\/p\/A"/);
  assert.doesNotMatch(nodes['#nav'].innerHTML, /href="#\/p\/B"/);
  await actions['unarchive-project'](target);
  assert.match(nodes['#nav'].innerHTML, /href="#\/p\/B"/);
  assert.deepEqual(saved, [b, b]);
  assert.equal(b.archivedAt, null);
  assert.equal(b.pinned, true);
  assert.equal(b.status, 'submitted');
  assert.equal(p.archivedAt, undefined);
  assert.equal(S.current, current);
});

test('목록에서 연 설정은 현재 화면을 바꾸지 않고 지정한 지원서에만 저장한다', () => {
  for (const view of ['project', 'home', 'archive', 'search']) {
    const { ctx, S, actions, p, b, form, save } = settingsPage();
    if (view !== 'project') {
      S.route = { view };
      S.current = null;
      ctx.location.hash = '#/' + view;
    }
    const current = S.current, hash = ctx.location.hash;
    form.dataset = { form: 'project' };
    const saved = [], refreshed = [];
    ctx.markDirty = project => saved.push(project);
    ctx.refreshProjectViews = project => refreshed.push(project);
    actions['project-settings']({ dataset: { pid: b.id } });
    save();
    assert.deepEqual(saved, [b]);
    assert.deepEqual(refreshed, [b]);
    assert.equal(p.name, 'A');
    assert.equal(b.name, 'edited');
    assert.equal(S.current, current);
    assert.equal(ctx.location.hash, hash);
  }
});

test('목록 설정은 없어진 지원서나 임시본을 덮어쓰지 않는다', () => {
  const { ctx, S, actions, p, b, form, save } = settingsPage();
  form.dataset = { form: 'project' };
  let opened = 0;
  ctx.openModal = () => { opened++; };
  const open = pid => actions['project-settings']({ dataset: { pid } });
  open('missing');
  S.recoveryDrafts.set(b.id, []);
  open(b.id);
  assert.equal(opened, 0);
  S.recoveryDrafts.clear();
  open(b.id);
  assert.equal(opened, 1);
  S.projects = [p, { ...b }];
  save();
  assert.equal(b.name, 'B');
  assert.equal(S.projects[1].name, 'B');
  assert.equal(p.name, 'A');
});

test('두 칸에서 저장과 복사를 연달아 해도 각각 시작한 문항에 알림이 남는다', async () => {
  const { ctx, run, nodes, S, actions } = page();
  const timers = new Set();
  ctx.setTimeout = fn => { timers.add(fn); return fn; };
  ctx.clearTimeout = fn => timers.delete(fn);
  ctx.crypto = {};
  ctx.JasoDrafts = require('../public/draft-store');
  ctx.api = async () => ({ duplicate: true, entry: { name: '초안' } });
  ctx.navigator.clipboard = { writeText: async text => assert.equal(text, '둘째 답변') };
  const save = run(script('editor-save') + '\nEditorSave');
  const left = {}, right = {};
  const tab = (qid, notice) => ({
    pid: 'A', qid, pane: { isConnected: true, querySelector: key => key === '.toast' && notice },
  });
  const a = tab('q', left), b = tab('r', right);
  S.projects = [{ id: 'A', questions: [{ id: 'q', content: '첫 답변' }, { id: 'r', content: '둘째 답변' }] }];
  S.tabs = { active: a, pair: [a, b] };
  S.current = { pid: 'A', qid: 'q' };
  const pending = save.checkpoint();
  S.tabs.active = b;
  S.current = { pid: 'A', qid: 'r' };
  const copying = actions['copy-answer']();
  S.tabs.pair.reverse();
  await Promise.all([pending, copying]);
  assert.equal(left.textContent, '이미 저장된 버전입니다 · 초안');
  assert.equal(right.textContent, '복사했습니다');
  assert.equal(nodes['#toast'].textContent, undefined);
  assert.equal(timers.size, 2);
  for (const hide of timers) hide();
  assert.doesNotMatch(left.className + right.className, /show/);
});

test('같은 문항 ID도 지원서별로 구분하고, 공통 안내와 대화상자 오류는 창에 표시한다', async () => {
  const { ctx, nodes, S } = page();
  const first = {}, second = {};
  const tab = (pid, notice) => ({ pid, qid: 'q', pane: { isConnected: true, querySelector: () => notice } });
  const a = tab('A', first), b = tab('B', second);
  S.tabs = { active: a, pair: [a, b] };
  const source = { pid: 'B', qid: 'q' };
  await ctx.copyText('둘째 지원서', source);
  assert.match(second.textContent, /복사하지 못했습니다/);
  assert.match(second.className, /error/);
  assert.equal(first.textContent, undefined);
  ctx.toast('백업 중');
  assert.equal(nodes['#toast'].textContent, '백업 중');
  nodes['#app'].inert = true;
  ctx.toast('버전 저장 실패', 'error', source);
  assert.equal(nodes['#toast'].textContent, '버전 저장 실패');
  nodes['#app'].inert = false;
  b.pane.isConnected = false;
  ctx.toast('닫은 문항의 저장 결과', '', source);
  assert.equal(nodes['#toast'].textContent, '닫은 문항의 저장 결과');
  assert.match(second.textContent, /복사하지 못했습니다/);
});

test('복사 실패와 첨삭 취소를 알리고, 내보내기는 저장 충돌 중에도 먼저 미리보기를 연다', async () => {
  const { ctx, run, nodes, root, S, actions } = page();
  await ctx.copyText('text');
  assert.match(nodes['#toast'].textContent, /복사하지 못했습니다/);
  nodes['#note-dialog'] = { dataset: { changed: 'true' } };
  root.innerHTML = 'keep';
  ctx.confirm = () => false;
  actions['modal-close']();
  assert.equal(root.innerHTML, 'keep');
  S.current = { pid: 'A' };
  S.projects = [{ id: 'A', name: 'first', questions: [] }];
  let exports = 0, file;
  ctx.api = () => { exports++; };
  ctx.requireSaved = async () => { throw new Error('충돌'); };
  ctx.download = name => { file = name; };
  await run("ACTIONS['export-project']()");
  assert.equal(exports, 0);
  assert.equal(file, undefined);
  assert.equal(ctx.location.hash, '#/export/A');
});

test('PDF 인쇄는 저장과 독립적이고 원본이나 선택이 바뀌면 중단한다. 저장은 알림 없이 한 번만 한다', async () => {
  const { ctx, run, nodes, S } = page();
  const format = { value: 'jasoseo' }, buttons = {};
  let ready, change, prints = 0, downloads = 0, saves = 0;
  const form = {
    isConnected: true, elements: { namedItem: name => name === 'format' ? format : null },
    querySelector: key => buttons[key] ||= {},
    addEventListener: (_, handler) => { change = () => handler({ target: { name: 'format' } }); },
  };
  const sheet = { querySelector: () => null, replaceChildren: noop };
  const scroller = { getBoundingClientRect: () => ({ top: 0 }), scrollTo: noop };
  const stage = { dataset: {}, querySelector: key => ({
    '.xfer-rail': form, '.xfer-sheet': sheet, '.xfer-scroller': scroller,
  })[key] || {} };
  const root = { isConnected: true, dataset: {}, querySelector: () => stage };
  nodes['#main'] = { querySelector: () => root };
  ctx.MutationObserver = class { observe() {} };
  ctx.navSvg = () => '';
  ctx.LOGO = '';
  ctx.JasoseoFile = require('../public/jasoseo-file');
  ctx.TransferDocument = require('../public/transfer-document');
  ctx.createTransferPages = () => ({ reset: noop, load: (_, options, done) => { ready = done; } });
  const source = { id: 'A', updatedAt: 1, name: '기관', questions: [{ title: '동기' }] };
  S.projects = [source];
  S.route = { mode: 'export', pid: 'A' };
  ctx.api = async method => {
    if (method === 'GET') return source;
    saves++;
    return { exportedAt: Date.now(), version: 1 };
  };
  ctx.window.print = () => prints++;
  ctx.requireSaved = noop;
  ctx.download = () => downloads++;
  run(script('transfer'));
  run('renderTransfer()');
  const print = buttons['.xfer-print'];
  assert.equal(print.hidden, true);
  format.value = 'pdf';
  change();
  assert.equal(print.hidden, false);
  assert.match(stage.innerHTML, /type="submit"[^>]*>[^<]*<\/button>\s*<button type="button" class="btn xfer-print"[^>]*>인쇄/);
  await Promise.all([print.onclick(), print.onclick()]);
  assert.deepEqual([prints, downloads, saves], [1, 0, 0]);
  ready('pdf');
  await print.onclick();
  assert.deepEqual([prints, downloads, saves], [2, 0, 0]);
  form.onsubmit({ preventDefault: noop });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([prints, downloads, saves], [2, 1, 1]);
  assert.equal(nodes['#toast'].textContent, undefined);
  const pending = print.onclick();
  change();
  await pending;
  assert.equal(prints, 2);
  source.updatedAt++;
  await print.onclick();
  assert.equal(prints, 2);
  assert.equal(print.hidden, true);
  assert.equal(buttons['.xfer-reload'].hidden, false);
});

test('스펙 입력의 Tab 순서와 자동 만료일 갱신, 직접 입력한 만료일 보존', () => {
  const { run } = page();
  run(script('specs'));
  const field = run("specFieldHtml({ grade: '3급' }, SPEC_KINDS.cert.fields[1])");
  assert.match(field, /sf-copy" tabindex="-1"/);
  const update = run('updateLanguageExpiry');
  const x = { kind: 'lang', name: 'TEPS', date: '2024-02-10' };
  update(x, ['date']);
  assert.equal(x.expires, '2026-02-09');
  x.date = '2025-04-11';
  update(x, ['date']);
  assert.equal(x.expires, '2027-04-10');
  x.expires = '2028-01-02';
  update(x, ['expires'], true);
  x.date = '2026-03-11';
  update(x, ['date']);
  assert.equal(x.expires, '2028-01-02');
  const manual = { ...x, expires: '2030-01-01' };
  update(manual, ['date']);
  assert.equal(manual.expires, '2030-01-01');
});

test('스펙 파일을 읽는 동안 개수와 추가 버튼을 먼저 표시하고 빈 카드만 교체한다', async () => {
  const { run, ctx, nodes, S } = page();
  run(script('specs'));
  run(script('project-files'));
  run(script('spec-files'));
  S.route = { view: 'specs', sid: 'x' };
  S.specs = [{ id: 'x' }];
  ctx.UPLOAD_I = '';
  ctx.AttachmentControls = { remove: () => '' };
  const count = nodes['#spec-fcount'] = {};
  let cards, renders = 0;
  const files = nodes['#spec-files'] = {
    dataset: {}, querySelectorAll: () => [],
    querySelector: selector => selector === '.fc-items' ? cards : null,
    set innerHTML(html) {
      renders++;
      this.html = html;
      cards = html.includes('class="fc-items"') ? {} : null;
    },
  };
  const specFiles = run('SpecFiles');
  specFiles.setCounts({ x: 4 });
  ctx.api = async () => Array.from({ length: 4 }, (_, i) => ({ name: i + '.txt', size: 12 }));
  const loading = specFiles.load('x');
  assert.equal(count.textContent, 4);
  assert.match(files.html, /파일 추가/);
  assert.equal(cards.innerHTML.match(/fc-skel/g).length, 4);
  await loading;
  assert.equal(renders, 1);
  assert.equal(cards.innerHTML.match(/spec-file-view/g).length, 4);
  assert.doesNotMatch(cards.innerHTML, /fc-skel/);
  ctx.api = async () => [];
  await specFiles.load('x', true);
  assert.equal(count.textContent, '');
  assert.match(files.html, /원본 파일 올리기/);
});

test('파일 개수가 같아도 버전이 바뀌면 목록 캐시를 비운다', async () => {
  const { run, ctx } = page();
  run(script('spec-files'));
  const files = run('SpecFiles');
  files.setCounts({ x: 1 }, { x: 'a' });
  ctx.api = async () => [{ name: 'old.pdf' }];
  await files.readList('x');
  assert.equal(files.cached('x')[0].name, 'old.pdf');
  assert.equal(files.setCounts({ x: 1 }, { x: 'b' }), true);
  assert.equal(files.cached('x'), undefined);
  assert.equal(files.missing()[0], 'x');
});

test('증빙을 한 폴더에 저장할 때 이름과 크기가 같아도 모두 보존한다', async () => {
  const { ctx, run, nodes, actions } = page();
  const saved = new Map();
  ctx.liveItems = () => [{ id: 'AAA', kind: 'cert' }, { id: 'BBB', kind: 'cert' }];
  ctx.SpecFiles = {
    specFileUrl: id => id,
    cached: () => [{ name: '증빙.txt', size: 3 }],
    missing: () => [],
  };
  ctx.window.showDirectoryPicker = async () => ({
    name: 'folder',
    getFileHandle: async (name, options) => {
      if (!options && !saved.has(name)) throw Object.assign(new Error(), { name: 'NotFoundError' });
      return { createWritable: async () => name };
    },
  });
  ctx.fetch = async id => ({ ok: true, body: { pipeTo: async name => saved.set(name, id) } });
  let select;
  nodes['#fb-query'] = { addEventListener: noop };
  nodes['.fb'] = { addEventListener: (event, fn) => { select = fn; } };
  run(script('specs'));
  run(script('spec-file-browser'));
  await run('renderSpecFilesView(document)');
  select({ target: { id: 'fb-all', checked: true } });
  await actions['fb-save']();
  assert.deepEqual([...saved], [['증빙.txt', 'AAA'], ['증빙 (2).txt', 'BBB']]);
});

test('소재를 삭제하는 동안 문항 연결을 숨기고 같은 ID를 되살리면 연결이 나타난다', async () => {
  const { ctx, run, actions, S } = page();
  ctx.navSvg = () => '';
  ctx.saveList = async () => {};
  ctx.markMatDirty = noop;
  run(script('materials'));
  const m = { id: 'm' };
  S.projects = [{ id: 'p', questions: [{ id: 'q', materialIds: ['m'] }] }];
  S.current = { pid: 'p', qid: 'q' };
  S.materials = [m];
  assert.equal(run('materialCount()'), 1);
  await actions['delete-material']({ dataset: { mid: 'm' }, isConnected: true });
  assert.equal(run('materialCount()'), 0);
  S.materials.push(m);
  assert.equal(run('materialCount()'), 1);
});

test('답변 검색은 쉼표와 공백을 섞어도 모든 검색어를 포함한 문항만 강조한다', () => {
  const { ctx, nodes, run, S } = page();
  run(script('search'));
  let input, writing = null;
  ctx.WorkspaceTabs = { writing: () => writing };
  nodes['#main'] = {};
  nodes['#search-input'] = { addEventListener: (_, fn) => { input = fn; } };
  const results = nodes['#search-results'] = { replaceChildren() { this.innerHTML = ''; } };
  S.projects = [{ id: 'p', name: '예시', questions: [
    { id: 'q1', title: '경험', content: '리더십 및 봉사 활동' },
    { id: 'q2', title: '성격', content: '봉사' },
  ] }];
  S.searchQuery = '';
  run('renderSearch()');
  function search(value) { input({ target: { value } }); return results.innerHTML; }
  const result = search('리더십 봉사');
  assert.match(result, /1개 문항/);
  assert.match(result, /<mark>리더십<\/mark> 및 <mark>봉사<\/mark>/);
  assert.equal(search('리더십, 봉사'), result);
  assert.equal(search(', 리더십，、 봉사,, 봉사 '), result);
  assert.match(search('리더십, 봉사, 갈등'), /결과가 없습니다/);
  assert.equal(search(' ,，、 '), '');
  // 쓰던 글이 있을 때만, 그 글을 뺀 결과에 옆에 여는 버튼을 둔다.
  assert.doesNotMatch(search('봉사'), /open-beside/);
  writing = { pid: 'p', qid: 'q1' };
  assert.deepEqual(search('봉사').match(/data-act="open-beside" data-pid="p" data-qid="q\d"/g), ['data-act="open-beside" data-pid="p" data-qid="q2"']);
});

test('모달은 첫 입력에 포커스를 주고 변경된 값만 닫기 전에 확인한 뒤 실행 버튼으로 돌아간다', async () => {
  const { ctx, root, nodes, emit } = page();
  ctx.queueMicrotask = queueMicrotask;
  ctx.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init.detail; } };
  const doc = ctx.document, title = {};
  function focus() { doc.activeElement = this; }
  const opener = { isConnected: true, focus };
  const input = { value: '원래', defaultValue: '원래', focus, closest: () => null, getClientRects: () => [1] };
  let closed;
  const dialog = nodes['#modal-root .modal'] = {
    isConnected: true, contains: () => false, hasAttribute: () => false, setAttribute: noop,
    querySelector: () => title, querySelectorAll: () => [{ disabled: true }, input],
    dispatchEvent: event => { closed = event; },
  };
  nodes['#modal-root form[data-form]'] = { dataset: {}, querySelectorAll: () => [input] };
  nodes['#app'].contains = el => el === opener;
  opener.focus();
  ctx.openModal('입력창');
  root.children = [dialog];
  await Promise.resolve();
  assert.equal(doc.activeElement, input);
  input.value = '변경';
  let prompts = 0;
  ctx.confirm = () => { prompts++; return false; };
  const esc = () => emit('keydown', { key: 'Escape', preventDefault: noop, target: input });
  esc();
  assert.equal(prompts, 1);
  assert.equal(nodes['#app'].inert, true);
  input.value = input.defaultValue;
  esc();
  assert.equal(prompts, 1);
  assert.equal(nodes['#app'].inert, false);
  root.children = [];
  doc.activeElement = doc.body;
  await Promise.resolve();
  assert.equal(doc.activeElement, opener);
  assert.equal(closed.type, 'modal-closed');
  assert.equal(closed.detail.saved, false);
});

test('모달 단축키는 한글 입력 중 Esc를 무시하고 증빙 전송이나 배경 저장을 실행하지 않는다', () => {
  const { ctx, nodes, root, emit, S } = page();
  S.route = { view: 'project' };
  nodes['#app'].inert = true;
  const panel = nodes['spec-extract'] = {};
  root.children = [panel];
  let prevented = 0;
  const key = { target: panel, preventDefault: () => prevented++ };
  emit('keydown', { ...key, key: 'Escape', isComposing: true });
  assert.equal(nodes['#app'].inert, true);
  emit('keydown', { ...key, key: 'ㄴ', code: 'KeyS', ctrlKey: true });
  assert.equal(prevented, 1);
  assert.match(nodes['#toast'].textContent, /원본을 확인/);
  const value = { value: '수정', defaultValue: '인식' };
  ctx.document.querySelectorAll = selector => selector.includes('extract-row') ? [value] : [];
  assert.match(ctx.modalDiscardMessage(), /판독 결과/);
  value.value = '인식';
  assert.equal(ctx.modalDiscardMessage(), '');
});

test('저장하지 않은 설정을 유지하면 뒤로 가기와 새로고침도 편집 상태를 보호한다', () => {
  const { ctx, root, nodes, emit } = page();
  const checkbox = { type: 'checkbox', checked: true, defaultChecked: false };
  const select = { tagName: 'SELECT', selectedIndex: 1, options: [{}, { defaultSelected: true }] };
  const form = nodes['#modal-root form[data-form]'] = { dataset: {}, querySelectorAll: () => [checkbox, select] };
  const dialog = nodes['#modal-root .modal'] = { isConnected: true, querySelector: () => form };
  root.children = [dialog];
  ctx.confirm = () => false;
  let restored;
  ctx.history = { replaceState: (state, title, url) => { restored = url; } };
  emit('hashchange', { oldURL: '#/p/A/q' });
  assert.equal(restored, '#/p/A/q');
  const event = { preventDefault() { this.prevented = true; } };
  emit('beforeunload', event);
  assert.equal(event.prevented, true);
  checkbox.checked = false;
  assert.equal(ctx.modalDiscardMessage(), '');
  select.selectedIndex = 0;
  assert.match(ctx.modalDiscardMessage(), /저장하지 않고/);
});

test('지원서 제목 위 직종은 빈칸에 안내 문구를 넣지 않고 실제 값만 툴팁까지 표시한다', () => {
  const { ctx } = page(require('../public/writing'));
  const p = { id: 'A', name: '지원서', status: 'writing', questions: [] };
  for (const role of [undefined, '', '  ']) {
    assert.match(ctx.projectHtml({ ...p, role }), /class="eyebrow" title=""><\/div>/);
  }
  const role = '  교원 "한국어" & <교육>  ';
  const text = '교원 &quot;한국어&quot; &amp; &lt;교육&gt;';
  assert.ok(ctx.projectHtml({ ...p, role }).includes(`class="eyebrow" title="${text}">${text}</div>`));
});

test('각 문항 탭은 일반 편집 화면을 유지하고 오른쪽 도구만 별도로 공유한다', () => {
  const { ctx } = page(require('../public/writing'));
  const p = { id: 'A', name: '지원서', status: 'submitted', questions: ['1', '2'].map(id => ({
    id, title: id + '번 제목', prompt: id + '번 질문', limit: { unit: 'chars', max: 800 }, content: '',
  })) };
  for (const q of p.questions) {
    const full = ctx.projectHtml(p, q);
    const tab = ctx.projectHtml(p, q, false);
    assert.equal(tab.trim(), full.replace(/<div class="rz" data-rz="side"[\s\S]*?<\/aside>/, '').trim());
    for (const part of ['proj-head', 'ph-actions', 'qlist', 'q-head', 'q-prompt', 'meter', 'ed-foot']) {
      assert.ok(tab.includes(`class="${part}"`), part);
    }
    assert.ok(tab.includes(q.prompt));
    assert.ok(tab.includes(`class="qitem active" href="#/p/A/${q.id}"`));
    assert.doesNotMatch(tab, /readonly|읽기 전용|id="side"|q-badge|q-top|q-limit/);
    const writing = ctx.projectHtml({ ...p, status: 'writing' }, q);
    assert.match(writing, /class="meter-actions">\s*<span class="m-state"><\/span>\s*<button [^>]*data-act="question-settings"/);
  }
});

test('지원서 끌기는 다른 지원서의 같은 번호, 같은 지원서의 안 열린 문항을 고른다', () => {
  const { run } = page();
  const { pick } = run(script('workspace-tabs') + '\nWorkspaceTabs');
  const current = { pid: 'A', qid: 'q2' };
  const p = { id: 'A', questions: [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }] };
  const other = { ...p, id: 'B' };
  assert.equal(pick(other, current, 1, [current]), p.questions[1]);
  assert.equal(pick(p, current, 1, [current]), p.questions[0]);
  assert.equal(pick(p, current, 1, [current, { pid: 'A', qid: 'q1' }]), p.questions[2]);
  assert.equal(pick({ id: 'B', questions: [] }, current, 1, [current]), undefined);
});

test('백그라운드 탭은 선택을 유지하고 같은 문항은 중복 없이 열린 탭으로 이동한다', () => {
  const { run } = page();
  const { place, visible } = run(script('workspace-tabs') + '\nWorkspaceTabs');
  const a = { pid: 'A', qid: 'q1' }, b = { pid: 'A', qid: 'q2' }, c = { pid: 'B', qid: 'q1' };
  const state = { items: [a], active: a, pair: [] };
  for (const t of [b, c, { ...a }, { ...b }]) place(state, t, 'background');
  assert.deepEqual(state.items, [a, b, c]);
  assert.deepEqual([...visible(state)], [a]);
  place(state, { ...b }, 'here');
  assert.equal(state.active, b);
  assert.deepEqual([...visible(state)], [b]);
  const d = { pid: 'A', qid: 'q3' };
  place(state, d, 'here');
  assert.deepEqual(state.items, [a, d, c]);
  assert.equal(state.active, d);
});

test('분할은 최대 두 문항이며 다른 탭을 거쳐도 좌우 순서와 나머지 탭을 유지한다', () => {
  const { run } = page();
  const { place, visible, remove } = run(script('workspace-tabs') + '\nWorkspaceTabs');
  const [a, b, c, d] = ['1', '2', '3', '4'].map(qid => ({ pid: 'A', qid }));
  const state = { items: [a], active: a, pair: [] };
  const panes = (...tabs) => assert.deepEqual([...visible(state)], tabs);
  place(state, b, 0);
  panes(b, a);
  place(state, c, 'new');
  panes(c);
  place(state, { ...a }, 'new');
  panes(b, a);
  place(state, b, 1);
  panes(a, b);
  place(state, d, 1);
  panes(a, d);
  assert.deepEqual(state.items, [a, b, c, d]);
  place(state, c, 'new');
  remove(state, b);
  panes(c);
  place(state, d, 'new');
  panes(a, d);
  remove(state, d);
  panes(a);
  assert.deepEqual(state.items, [a, c]);
});

test('찾은 답변을 옆에 열어도 쓰던 문항을 계속 고르고 있던 탭은 지우지 않는다', () => {
  const { run } = page();
  const { place, visible } = run(script('workspace-tabs') + '\nWorkspaceTabs');
  const [a, b, c] = ['1', '2', '3'].map(qid => ({ pid: 'A', qid }));
  const state = { items: [a], active: a, pair: [] };
  place(state, b, 1, true);
  assert.equal(state.active, a);
  assert.deepEqual([...visible(state)], [a, b]);
  place(state, c, 1, true);
  assert.equal(state.active, a);
  assert.deepEqual([...visible(state)], [a, c]);
  assert.deepEqual(state.items, [a, b, c]);
});

test('여러 문항의 실행 취소와 다시 실행은 입력칸별로 동작하고 선택한 구간을 복원한다', () => {
  const { ctx, run } = page();
  ctx.InputEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init); } };
  const editors = run(script('answer-history') + '\ntabEditors');
  function field() {
    const handlers = {};
    const ed = {
      value: '처음', selectionStart: 0, selectionEnd: 2, selectionDirection: 'backward', scrollTop: 27,
      addEventListener(type, fn) { handlers[type] = fn; },
      dispatchEvent(e) { handlers[e.type](e); },
      setSelectionRange(a, b, dir) { this.selectionStart = a; this.selectionEnd = b; this.selectionDirection = dir; },
      write(text, inputType = 'insertText') {
        handlers.beforeinput({ inputType });
        this.value = text;
        this.setSelectionRange(text.length, text.length, 'none');
        handlers.input({ inputType });
      },
      key(key) { handlers.keydown({ key, ctrlKey: true, preventDefault: noop }); },
    };
    ctx.bindAnswerHistory(ed);
    editors.add(ed);
    return ed;
  }
  const a = field(), b = field();
  a.write('하'); a.write('하나'); b.write('둘');
  a.key('z');
  assert.equal(a.value, '처음');
  assert.deepEqual([a.selectionStart, a.selectionEnd, a.selectionDirection], [0, 2, 'backward']);
  assert.equal(b.value, '둘');
  a.key('y');
  assert.equal(a.value, '하나');
  b.key('z');
  b.write('새 답변');
  b.key('y');
  assert.equal(b.value, '새 답변');
  // 끌어 옮긴 글은 한 번에 제자리로 돌아온다.
  b.write('새', 'deleteByDrag');
  b.write('답변 새', 'insertFromDrop');
  b.key('z');
  assert.equal(b.value, '새 답변');
});

test('답변에서 선택한 글을 다른 칸으로 끌면 원래 답변에 남기고 같은 답변 안에서는 옮긴다', () => {
  const { run, emit } = page();
  run(script('answer-history'));
  const field = answer => ({ matches: () => answer });
  const from = field(true), other = field(true), memo = field(false);
  function removes(source, target) {
    let kept = false;
    emit('dragover', { target, preventDefault: noop });
    emit('beforeinput', { inputType: 'deleteByDrag', target: source,
      preventDefault() { kept = true; }, stopImmediatePropagation: noop });
    return !kept;
  }
  assert.equal(removes(from, other), false);
  assert.equal(removes(from, memo), false);
  assert.equal(removes(from, from), true);
  assert.equal(removes(memo, from), true);
});

test('탭 검색에서 2번은 12번과 구분하고 지원서명과 연도는 함께 찾는다', () => {
  const { run } = page();
  const { matchesQuestion } = run(script('workspace-tabs') + '\nWorkspaceTabs');
  const words = ['세종학당', '2025', '2번'];
  assert.equal(matchesQuestion(words, '세종학당재단 2번 지원 동기 2025', 2), true);
  assert.equal(matchesQuestion(words, '세종학당재단 12번 지원 동기 2025', 12), false);
  assert.equal(matchesQuestion(words, '세종학당재단 2번 지원 동기 2026', 2), false);
});

test('새 탭은 지원서를 고른 뒤에만 문항을 보여 주고 돌아가면 검색어와 목록 위치를 복원한다', () => {
  const { ctx, S, run, emit, nodes } = page();
  const heading = {}, back = {}, filter = { focus: noop, setAttribute: noop };
  const list = { querySelectorAll: () => [] };
  const controls = { h3: heading, '.doc-back': back, '.doc-filter': filter, '.doc-choices': list };
  const dialog = nodes['#modal-root .modal'] = { querySelector: key => controls[key] };
  ctx.toolIcon = () => '';
  ctx.openModal = noop;
  const questions = [{ id: 'q', title: '지원 동기' }, { id: 'r', title: '활동 계획' }];
  S.projects = [
    { id: 'B', name: '교원 선발', deadline: '2026-12-01', questions: [{ id: 's', title: '교육 경험' }] },
    { id: 'C', name: '교원 선발', deadline: '2025-12-01', archivedAt: 1, questions },
    { id: 'D', name: '빈 지원서', questions: [] },
    { id: 'A', name: '2027 인턴', createdAt: Date.UTC(2026, 11), questions },
  ];
  S.current = { pid: 'A', qid: 'q' };
  run(script('workspace-tabs'));
  emit('click', { target: { closest: key => key === '.first-doc-add' } });
  assert.equal(heading.textContent, '새 탭으로 열기');
  assert.equal(list.innerHTML.match(/doc-project/g).length, 3);
  assert.match(list.innerHTML, /2027 인턴.*현재.*2문항.*교원 선발 ’26.*교원 선발 ’25.*보관 중/s);
  assert.doesNotMatch(list.innerHTML, /지원 동기|교육 경험|빈 지원서/);
  filter.value = '2026';
  filter.oninput();
  assert.doesNotMatch(list.innerHTML, /인턴|’25/);
  list.scrollTop = 80;
  const enter = { key: 'Enter', preventDefault: noop };
  filter.onkeydown({ ...enter, isComposing: true });
  assert.equal(heading.textContent, '새 탭으로 열기');
  filter.onkeydown(enter);
  filter.onkeydown({ ...enter, repeat: true });
  assert.equal(heading.textContent, '교원 선발 ’26');
  assert.equal(filter.value, '');
  assert.match(list.innerHTML, /1번.*교육 경험/);
  assert.doesNotMatch(list.innerHTML, /지원 동기|교원 선발/);
  assert.deepEqual(S.current, { pid: 'A', qid: 'q' });
  assert.equal(S.tabs, null);
  dialog.onkeydown({ key: 'Escape', preventDefault: noop });
  assert.equal(heading.textContent, '새 탭으로 열기');
  assert.equal(filter.value, '2026');
  assert.equal(list.scrollTop, 80);
  assert.match(list.innerHTML, /교원 선발 ’26/);
});

test('Ctrl+W는 탭이 있을 때만 앱이 받고 길게 눌러도 창을 닫지 않는다', () => {
  const { S, run, emit } = page();
  run(script('workspace-tabs'));
  function taken(repeat, more) {
    let stopped = false;
    const e = { code: 'KeyW', key: 'ㅈ', ctrlKey: true, repeat, target: {}, preventDefault() { stopped = true; }, ...more };
    emit('keydown', e);
    return stopped;
  }
  S.route = { view: 'project' };
  assert.equal(taken(false), false);
  S.tabs = { active: {}, items: [] };
  assert.equal(taken(false, { shiftKey: true }), false);
  assert.equal(taken(false), true);
  S.tabs = null;
  assert.equal(taken(true), true);
  assert.equal(taken(false), false);
  assert.equal(taken(true), false);
});

test('삭제된 문항 탭을 정리하고 한 문항이 남으면 기존 패널을 복구한다', () => {
  const { S, run } = page();
  const { reconcile } = run(script('workspace-tabs') + '\nWorkspaceTabs');
  const p = { id: 'A', questions: [{ id: '1' }, { id: '2' }] };
  S.projects = [p];
  const active = { pid: 'A', qid: '1' }, other = { pid: 'A', qid: '2' };
  S.route = { view: 'project', ...active };
  S.tabs = { active, items: [active, other], before: { sideHidden: false } };
  S.prefs.sideHidden = true;
  reconcile(p);
  assert.equal(S.tabs.items.length, 2);
  p.questions.pop();
  reconcile(p);
  assert.equal(S.tabs, null);
  assert.equal(S.prefs.sideHidden, false);
});

test('문항 목록의 최소 미달과 최대 초과는 색을 보지 않아도 읽을 수 있다', () => {
  const { ctx } = page(require('../public/writing'));
  const q = { id: 'q', title: '지원 동기', limit: { unit: 'chars', min: 2, max: 3 } };
  const html = content => ctx.qItemHtml({ id: 'p' }, { ...q, content }, 0);
  assert.match(html('가'), /aria-label="1번 지원 동기 · 미달 1\/3자"/);
  assert.match(html('가나다라'), /class="qcount st-over">초과 4\/3</);
  assert.doesNotMatch(html('가나다'), /초과|미달/);
});

test('외부 변경을 읽으면 기존 탭의 참조와 순서를 유지하고 누락 경고도 갱신한다', async () => {
  const { ctx, S, run } = page();
  ctx.crypto = {};
  ctx.document.visibilityState = 'visible';
  ctx.JasoDrafts = require('../public/draft-store');
  ctx.SpecFiles = { setCounts: () => false };
  let renders = 0;
  ctx.render = () => { renders++; };
  const a = { id: 'a', updatedAt: 1 }, b = { id: 'b', updatedAt: 1 };
  S.projects = [a, { id: 'removed' }, b];
  const info = { dataDir: '원래 폴더', sync: { folderId: 'a' }, broken: ['projects/invalid.json'] };
  S.dataDir = info.dataDir;
  S.listFolderId = 'a';
  ctx.api = async (_, route) => route === '/projects?state=1'
    ? { projects: [{ id: 'c', updatedAt: 4 }, { id: 'b', updatedAt: 3 }, { id: 'a', updatedAt: 1 }], info }
    : { list: [], version: '', dataDir: S.dataDir, folderId: S.listFolderId };
  run(script('editor-save'));
  const refresh = run('EditorSave.refreshFromServer');
  await refresh(true);
  assert.deepEqual(Array.from(S.projects, p => p.id), ['a', 'b', 'c']);
  assert.equal(S.projects[0], a);
  assert.equal(S.projects[1], b);
  assert.equal(b.updatedAt, 3);
  assert.equal(S.broken.length, 1);
  await refresh(true);
  assert.equal(renders, 1);
  info.broken = [];
  info.sync.folderId = 'b';
  await refresh(true);
  assert.equal(S.broken.length, 1);
  info.sync.folderId = 'a';
  await refresh(true);
  assert.equal(S.broken.length, 0);
  assert.equal(renders, 2);
});
