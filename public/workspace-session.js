'use strict';

// 이 기기의 자료 폴더별로 창 배치만 저장한다. 원문과 임시본은 기존 저장 경로에서 읽는다.
const WorkspaceSession = (() => {
  const key = () => 'jasoseorab:workspace:' + JSON.stringify([S.listFolderId, S.dataDir]);
  const ratio = n => Number.isFinite(n) ? Math.max(30, Math.min(70, Math.round(n))) : 50;
  const offset = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
  function position(pos) {
    if (!pos) return;
    return {
      start: offset(pos.start), end: offset(pos.end),
      direction: ['forward', 'backward'].includes(pos.direction) ? pos.direction : 'none',
      scroll: offset(Math.round(pos.scroll)), page: offset(Math.round(pos.page)),
      list: offset(Math.round(pos.list)), main: offset(Math.round(pos.main)),
    };
  }

  function save({ items, active, pair, share, collapsed }, inEditor = true) {
    if (!S.dataDir) return;
    const index = tab => items.indexOf(tab);
    store.set(key(), {
      version: 1, inEditor, active: index(active), pair: pair.map(index), share: ratio(share),
      collapsed: inEditor && pair.includes(active) ? S.prefs.sideHidden : collapsed,
      items: items.map(({ pid, qid, pos }) => ({ pid, qid, pos: position(pos) })),
    });
  }

  function load() {
    if (!S.dataDir) return;
    const saved = store.get(key());
    if (saved?.version !== 1 || !Array.isArray(saved.items)) return;
    // 원래 인덱스로 연결한 후 유효한 탭만 남겨야 중간에 문항이 사라져도 좌우가 바뀌지 않는다.
    const slots = new Map(), seen = new Set();
    for (const [i, item] of saved.items.entries()) {
      if (typeof item?.pid !== 'string' || typeof item.qid !== 'string') continue;
      const { pid, qid } = item;
      const q = findProject(pid)?.questions.find(x => x.id === qid);
      if (!q || seen.has(q) || S.recoveryDrafts.has(pid)) continue;
      seen.add(q);
      slots.set(i, { pid, qid, pos: position(item.pos) });
    }
    if (!slots.size) {
      store.del(key());
      return;
    }
    const items = [...slots.values()];
    const sides = Array.isArray(saved.pair) && saved.pair.length === 2 ? saved.pair : [];
    const [left, right] = sides.map(i => slots.get(i));
    const pair = left && right && left !== right ? [left, right] : [];
    const active = slots.get(saved.active) || (sides.includes(saved.active) && (left || right)) || items[0];
    const collapsed = typeof saved.collapsed === 'boolean' ? saved.collapsed : true;
    return { items, active, pair, collapsed, share: ratio(saved.share), inEditor: saved.inEditor === true };
  }

  return { save, load };
})();
