'use strict';

// 저장·복구·화면 전환이 같은 자료를 바꿀 때 지켜야 할 규칙을 한곳에 둔다.
// S의 기존 참조는 유지한다. 이 모듈은 저장 요청이나 화면 갱신을 하지 않는다.
const JasoWorkspaceState = (() => {
  const lists = {
    materials: { url: '/materials', items: 'materials', ver: 'matVersion', dirty: 'matDirty', label: '소재 창고' },
    specs: { url: '/specs', items: 'specs', ver: 'specVersion', dirty: 'specDirty', label: '자격·스펙' },
  };

  function create(state, normalizeProject) {
    const findProject = id => state.projects.find(p => p.id === id);

    function addProject(project) {
      const existing = findProject(project.id);
      if (existing) return existing;
      const added = normalizeProject(project);
      state.projects.push(added);
      return added;
    }

    // 서버에서 받은 한 건을 기존 탭과 함께 갱신한다. 없는 일정이나 보관 위치가 이전 화면에서 남지 않게 한다.
    function applyProject(target, project) {
      if (target.id !== project.id) throw new Error('다른 지원서에 반영할 수 없습니다.');
      return Object.assign(target, normalizeProject({ archivedAt: null, resultDate: '', interviewDate: '', ...project }));
    }

    function removeProject(id) {
      state.projects = state.projects.filter(p => p.id !== id);
    }

    function selectQuestion(pid, qid = null) {
      state.current = pid ? { pid, qid } : null;
    }

    function markEdited(pid, qid, edited = true) {
      const key = pid + '/' + qid;
      if (edited) state.edited.add(key);
      else state.edited.delete(key);
    }

    function setListVersion(kind, version) {
      state[lists[kind].ver] = version;
    }

    function setList(kind, items, version) {
      state[lists[kind].items] = items;
      if (version !== undefined) setListVersion(kind, version);
    }

    function initialize({ projects, info, mats, specs }) {
      state.projects = projects.map(normalizeProject);
      state.broken = info.broken || [];
      setList('materials', mats.list, mats.version);
      setList('specs', specs.list, specs.version);
    }

    // 휴지통 요청 중 다시 편집했거나 다른 창에서 목록이 바뀌면 새 버전을 섞지 않는다.
    function restoreItem(kind, item, { previousVersion, version }, replace = false) {
      const { dirty, ver } = lists[kind];
      if (state[dirty] || state[ver] !== previousVersion) return false;
      const items = state[kind], index = items.findIndex(x => x.id === item.id);
      if (replace && index < 0) return false;
      if (replace) items[index] = item;
      else if (index < 0) items.unshift(item);
      setListVersion(kind, version);
      return true;
    }

    function replaceItem(kind, index, item) {
      if (state[kind][index]?.id !== item.id) return false;
      state[kind][index] = item;
      return true;
    }

    // 저장 실패 시 원래 자리로 되돌린다. 그 사이 다른 경로에서 되살린 항목은 중복하지 않는다.
    function removeItem(kind, index) {
      if (index < 0 || index >= state[kind].length) throw new Error('삭제할 항목이 없습니다.');
      const [item] = state[kind].splice(index, 1);
      return () => {
        if (!item || state[kind].some(x => x.id === item.id)) return false;
        state[kind].splice(index, 0, item);
        return true;
      };
    }

    function refresh({ projects, info, mats, specs }) {
      const broken = info.broken || [];
      let changed = broken.length !== state.broken.length || broken.some((file, i) => file !== state.broken[i]);
      state.broken = broken;
      // 열린 탭의 참조와 기존 순서는 유지하고 새로 생긴 지원서만 뒤에 붙인다.
      const incoming = new Map(projects.map(p => [p.id, p]));
      state.projects = state.projects.filter(p => {
        const next = incoming.get(p.id);
        if (!next) { changed = true; return false; }
        incoming.delete(p.id);
        if (p.updatedAt !== next.updatedAt) {
          applyProject(p, next);
          changed = true;
        }
        return true;
      });
      for (const p of incoming.values()) {
        state.projects.push(normalizeProject(p));
        changed = true;
      }
      for (const [kind, data] of [['materials', mats], ['specs', specs]]) {
        if (data.version === state[lists[kind].ver]) continue;
        setList(kind, data.list, data.version);
        changed = true;
      }
      return changed;
    }

    return {
      lists, initialize, refresh, findProject, addProject, applyProject, removeProject, selectQuestion, markEdited,
      setTabs(tabs) { state.tabs = tabs; },
      navigate(route) { state.route = route; },
      setList, setListVersion, restoreItem, replaceItem, removeItem,
    };
  }

  return { create };
})();

if (typeof module !== 'undefined') module.exports = JasoWorkspaceState;
