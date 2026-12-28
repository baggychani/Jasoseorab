'use strict';

// 브라우저가 여러 textarea에 걸쳐 실행 취소를 적용할 수 있어 문항마다 기록을 둔다.
// 탭을 열기 전에 쓴 부분도 탭에서 되돌릴 수 있게 첫 입력부터 기록한다.
const tabEditors = new WeakSet();

// 선택한 글을 다른 칸으로 끌면 브라우저가 원래 답변에서 지운다. 같은 답변 안에서 옮길 때만 지우게 한다.
let draggedOver;
window.addEventListener('dragover', e => { draggedOver = e.target; }, true);
window.addEventListener('beforeinput', e => {
  if (e.inputType !== 'deleteByDrag' || e.target === draggedOver || !e.target.matches('.answer-wrap textarea')) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);

function bindAnswerHistory(ed) {
  const undo = [], redo = [];
  const snapshot = () => ({
    text: ed.value, start: ed.selectionStart, end: ed.selectionEnd,
    direction: ed.selectionDirection, scroll: ed.scrollTop,
  });
  let last = snapshot(), before, group, time, replay = false;
  function step(back) {
    const from = back ? undo : redo, to = back ? redo : undo;
    if (!from.length || ed.value !== last.text) return;
    const target = from.pop();
    to.push(snapshot());
    const inputType = back ? 'historyUndo' : 'historyRedo';
    replay = true;
    try {
      // 첨삭 범위, 글자 수, 자동 저장은 평소의 편집 경로를 그대로 사용한다.
      ed.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, inputType }));
      ed.value = target.text;
      ed.setSelectionRange(target.start, target.end, target.direction);
      ed.scrollTop = target.scroll;
      ed.dispatchEvent(new InputEvent('input', { bubbles: true, inputType }));
      last = target;
      before = group = null;
    } finally { replay = false; }
  }

  ed.addEventListener('keydown', e => {
    if (!tabEditors.has(ed) || e.isComposing || e.altKey || !(e.ctrlKey || e.metaKey)) return;
    const key = e.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    e.preventDefault();
    step(key === 'z' && !e.shiftKey);
  });
  ed.addEventListener('blur', () => { group = null; });
  ed.addEventListener('beforeinput', e => {
    if (replay) return;
    if (tabEditors.has(ed) && (e.inputType === 'historyUndo' || e.inputType === 'historyRedo')) {
      e.preventDefault();
      e.stopPropagation();
      step(e.inputType === 'historyUndo');
      return;
    }
    before = snapshot();
  });
  ed.addEventListener('input', e => {
    if (replay) return;
    const prev = before || last, now = Date.now();
    before = null;
    if (prev.text !== last.text) { undo.length = 0; group = null; }
    const type = e.inputType;
    const typing = ['insertText', 'insertCompositionText', 'deleteContentBackward', 'deleteContentForward'].includes(type);
    const continued = typing && group === type && now - time < 1200 &&
      (e.isComposing || (prev.start === prev.end && prev.start === last.end));
    // 같은 답변 안에서 끌어 옮기면 지우기와 넣기가 따로 온다. 한 번에 되돌려야 글이 빠진 채 남지 않는다.
    const moved = type === 'insertFromDrop' && group === 'deleteByDrag';
    if (ed.value !== prev.text) {
      if (!continued && !moved) undo.push(prev);
      if (undo.length > 100) undo.shift();
      redo.length = 0;
    }
    last = snapshot();
    group = typing || type === 'deleteByDrag' ? type : null;
    time = now;
  });
}
