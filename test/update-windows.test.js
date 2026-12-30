'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createUpdater } = require('../auto-update');

const source = fs.readFileSync(path.join(__dirname, '../public/update.js'), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));

async function browser() {
  const restarts = [], closed = [], held = new Set();
  const server = createUpdater({
    log() {}, latest: async () => 'v2', store: { prepare: async tag => ({ tag }) },
    restart: job => restarts.push(job.tag),
  });
  await server.check();
  const locks = {
    async request(name, run) {
      held.add(name);
      try { await run(); } finally { held.delete(name); }
    },
    async query() { return { held: [...held].map(name => ({ name })) }; },
  };
  const localStorage = {
    setItem(key, value) { this[key] = value; },
    removeItem(key) { delete this[key]; },
  };
  const client = vm.runInNewContext(source + '\nUpdateWindows', {
    localStorage, AbortSignal,
    navigator: { locks, sendBeacon: () => false }, // 종료 요청이 전송되지 않은 상황
    fetch: async url => {
      const params = new URL(url, 'http://localhost').searchParams;
      const id = params.get('id');
      closed.push(id);
      server.presence(id, params.has('closed'), '', params.has('final'));
      return { ok: true };
    },
  });
  function open(id) {
    const close = client.open(id);
    server.presence(id);
    return close;
  }
  return { server, client, open, closed, restarts, locks };
}

test('닫기 신호가 유실된 뒤 곧바로 다시 열어도 이전 창만 정리한다', async () => {
  const { server, open, closed, restarts } = await browser();
  const close = open('old');
  close();
  await settle();
  open('new');
  await settle();
  assert.deepEqual(closed, ['old']);
  server.presence('old'); // 종료보다 늦게 들어온 마지막 상태 보고
  assert.equal(server.apply('new', 'ticket', 'v2'), null);
  assert.deepEqual(restarts, ['v2']);
});

test('같은 브라우저의 다른 창과 잠금 기록이 없는 별도 창은 저장 확인을 생략하지 않는다', async () => {
  const { client, server, open, closed } = await browser();
  const close = open('peer');
  server.presence('otherbrowser');
  open('main');
  await settle();
  assert.deepEqual(closed, []);
  server.presence('otherbrowser', false, 'ticket');
  assert.ok(server.apply('main', 'ticket'));
  close();
  await settle();
  await client.reconcile('main');
  assert.deepEqual(closed, ['peer']);
  assert.ok(server.apply('main', 'another'));
  assert.equal(server.apply('main', 'ticket'), null);
});

test('조회 오류나 자기 잠금이 빠진 결과를 다른 창의 종료로 판단하지 않는다', async () => {
  const { client, server, open, closed, locks } = await browser();
  open('peer');
  locks.query = async () => { throw new Error('blocked'); };
  open('main');
  await settle();
  locks.query = async () => ({ held: [] });
  await client.reconcile('main');
  assert.deepEqual(closed, []);
  assert.ok(server.apply('main', 'ticket'));
});
