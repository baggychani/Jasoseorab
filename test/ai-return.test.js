'use strict';

// 로그인 창을 열거나 서버를 띄우지 않고 같은 창으로 다녀오는 두 화면을 연결한다.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ai = fs.readFileSync(require.resolve('../public/ai.js'), 'utf8');
const server = fs.readFileSync(require.resolve('../server.js'), 'utf8');
const callbackPage = vm.runInNewContext(server.slice(server.indexOf('const callbackPage ='), server.indexOf('const FREE_API =')) + '\ncallbackPage');
const hash = '#/p/pc-1/q_2';

async function login(route = hash, mode = 'same') {
  const saved = new Map(), assigned = [];
  const sessionStorage = {
    getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, String(v)), removeItem: k => saved.delete(k),
  };
  const page = vm.createContext({
    sessionStorage, ACTIONS: {}, S: { prefs: {}, current: { pid: 'pc-1', qid: 'q_2' } },
    location: { hash: route, assign: url => assigned.push(url) },
    window: { open: () => mode === 'popup' ? {} : null, addEventListener() {}, dispatchEvent() {} },
    document: { addEventListener() {} }, Event, toast() {}, setInterval() {}, clearInterval() {},
    fetch: async () => ({ ok: false }), api: async () => ({ url: 'mock', opened: mode === 'external' }),
  });
  vm.runInContext(ai, page);
  await page.aiLogin();
  assert.deepEqual(assigned, mode === 'same' ? ['mock'] : []);
  function back(ok) {
    const nodes = { back: { href: '/', hidden: true }, p: {} }, navigated = [];
    const html = callbackPage({ ok, message: '가상 로그인' });
    vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
      sessionStorage, document: { getElementById: id => nodes[id] }, window: { close() {} },
      setTimeout: fn => fn(), location: { replace: url => navigated.push(url) },
    });
    return { ...nodes.back, navigated };
  }
  return { saved, back };
}

test('같은 창에서 로그인하면 편집 중인 문항으로 한 번만 돌아간다', async () => {
  const { saved, back } = await login();
  assert.deepEqual(back(true), { href: '/' + hash, hidden: false, navigated: ['/' + hash] });
  assert.equal(saved.size, 0);
  assert.deepEqual(back(true), { href: '/', hidden: true, navigated: [] });
});

test('로그인 실패 시 자동 이동 없이 돌아가기 링크만 같은 문항을 가리킨다', async () => {
  const { saved, back } = await login();
  assert.deepEqual(back(false), { href: '/' + hash, hidden: false, navigated: [] });
  assert.equal(saved.size, 0);
});

test('빈 주소, 다른 문항, 다른 화면, 예전 로그인은 홈으로 돌아간다', async () => {
  for (const route of ['', '#/', '#/p/pc-1/q_3', '#/archive', 'https://example.invalid']) {
    const { saved, back } = await login(route);
    assert.deepEqual([...saved], [['js-ai-inplace', '1']]);
    assert.deepEqual(back(true).navigated, ['/']);
  }
});

test('돌아올 주소가 바뀌었어도 외부 주소나 잘못된 문항으로 이동하지 않는다', async () => {
  for (const bad of ['//example.invalid', 'https://example.invalid', '#/p/A/..', '#/p/A/%2F', hash + '?a', hash + '/extra', '#/p/A/' + 'x'.repeat(65)]) {
    const { saved, back } = await login();
    saved.set('js-ai-return-hash', bad);
    assert.deepEqual(back(true), { href: '/', hidden: false, navigated: ['/'] });
    assert.equal(saved.size, 0);
  }
});

test('새 로그인 창에서는 편집 주소를 저장하거나 사용하지 않는다', async () => {
  for (const mode of ['external', 'popup']) {
    const { saved, back } = await login(hash, mode);
    assert.equal(saved.size, 0);
    saved.set('js-ai-return-hash', hash);
    assert.deepEqual(back(true), { href: '/', hidden: true, navigated: [] });
  }
});
