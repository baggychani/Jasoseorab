'use strict';

const Calendar = (() => {
  const { today, weekday, labels, active, valid, at, period, move, progress } = JasoSchedule;
  const days = ['월', '화', '수', '목', '금', '토', '일'];
  const md = day => `${+day.slice(5, 7)}월 ${+day.slice(8)}일`;
  const fullDate = day => `${md(day)} (${days[weekday(day)]})`;
  const projectLink = (id, qid) => `#/p/${encodeURIComponent(id)}${qid ? '/' + encodeURIComponent(qid) : ''}`;
  const folder = () => JasoDrafts.folderKey(S.dataDir, S.listFolderId);
  let anchor, selected, mode = 'month', shownToday;

  function heading(range) {
    const start = range[0], end = range.at(-1);
    const year = start.slice(0, 4);
    if (mode === 'month') return `${year}년 ${+start.slice(5, 7)}월`;
    return `${year}년 ${md(start)} – ${end.startsWith(year) ? '' : end.slice(0, 4) + '년 '}${md(end)}`;
  }

  function dayCell(day, entries) {
    const label = fullDate(day) + ` 일정 ${entries.length}건`;
    const shown = mode === 'month' ? 2 : 4;
    const titles = entries.map(item => `${item.time} ${labels[item.type]} · ${item.name}`.trim());
    return `<button class="cal-day" data-cal="${day}" aria-label="${label}" title="${esc(titles.join('\n') || label)}"
      aria-pressed="${selected === day}" ${day === shownToday ? 'aria-current="date"' : ''}>
      <span class="cal-number">${+day.slice(8)}</span>
      ${entries.slice(0, shown).map(item => `<span class="cal-tag" data-kind="${item.type}">${labels[item.type]}<span> · ${esc(item.name)}</span></span>`).join('')}
      ${entries.length > shown ? `<span class="cal-more">+${entries.length - shown}건</span>` : ''}
    </button>`;
  }

  function editButton(item) {
    return `<button class="btn small" data-act="project-settings" data-pid="${esc(item.id)}" aria-label="${esc(item.name)} 일정 설정">일정 설정</button>`;
  }

  function eventRow(item) {
    const spec = item.type === 'expires';
    const url = spec ? '#/specs/' + encodeURIComponent(item.id) : projectLink(item.id);
    const name = [item.name, item.role].filter(Boolean).join(' · ');
    const status = Object.hasOwn(P_STATUS, item.status) ? ' · ' + P_STATUS[item.status] : '';
    return `<li>
      <div class="cal-when"><span class="cal-tag" data-kind="${item.type}">${labels[item.type]}</span>
        <time datetime="${item.value}">${fullDate(item.day)} ${item.time}</time></div>
      <div class="cal-record"><a href="${url}">${esc(name)}<span class="muted small">${status}</span></a>
        ${spec ? '' : editButton(item)}</div>
    </li>`;
  }

  function workRow(p) {
    const { unfinished, first, empty, amounts } = progress(p);
    const amountText = amounts.map(({ unit, suffix, short, over, room }) => {
      const text = [short && `최소까지 ${fmt(short)}${suffix} 부족`, over && `${fmt(over)}${suffix} 초과`,
        room && `${fmt(room)}${suffix} 여유`].filter(Boolean);
      return `<div>${unit} · ${text.join(' / ') || '분량 충족'}</div>`;
    }).join('');
    const due = valid(p.deadline) ? p.deadline.replace('T', ' ') + ' 마감' : '마감 미정';
    return `<li>
      <a href="${projectLink(p.id, first)}">
        <span>${esc(p.name)}${p.role ? ' · ' + esc(p.role) : ''}</span>
        <span class="small muted">${due}${p.status === 'hold' ? ' · 보류' : ''}</span>
      </a>
      <div class="cal-left">
        ${p.questions.length ? `${p.questions.length}문항 중 ${unfinished}문항 남음${empty ? ` · 빈 답변 ${empty}개` : ''}` : '문항 없음'}
        <div class="small">${amountText || (p.questions.length ? '분량 제한 없음' : '')}</div>
      </div>
      ${editButton(p)}
    </li>`;
  }

  function exportDialog(all, visible) {
    openModal(`<div class="modal-head"><h3>달력 파일 내보내기</h3>
      <button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
      <label class="field"><span class="f-label">일정 범위</span><select id="cal-range">
        <option value="all">모든 일정 (${all.length}건)</option>
        <option value="visible" ${visible.length ? '' : 'disabled'}>${selected ? fullDate(selected) : heading(period(anchor, mode))} (${visible.length}건)</option>
      </select></label>
      <label class="check"><input type="checkbox" id="cal-names">기관·회사명과 자격·스펙 이름 포함</label>
      <p class="small">기본 설정에서는 일정 종류와 일시만 표시합니다. 답변·메모·첨부파일은 포함하지 않습니다.</p>
      <p class="small muted">제출 전인 지원서의 마감 24시간 전 알림을 함께 저장합니다. 날짜만 있는 마감은 23시 59분 기준이며 알림 지원 여부는 달력 앱에 따라 달라요.</p>
      <div class="modal-foot"><span class="grow"></span><button class="btn" data-act="modal-close">취소</button>
      <button class="btn primary" id="cal-download">.ics 파일 저장</button></div>`);
    $('#cal-download').onclick = () => {
      const items = $('#cal-range').value === 'all' ? all : visible;
      download(`자소서랍-지원일정-${today()}.ics`, JasoSchedule.ics(items, $('#cal-names').checked), 'text/calendar;charset=utf-8');
      closeModal();
    };
  }

  function draw(all) {
    const range = period(anchor, mode);
    const byDay = new Map(range.map(day => [day, []]));
    for (const item of all) byDay.get(item.day)?.push(item);
    const visible = selected ? byDay.get(selected) : [...byDay.values()].flat();
    const week = mode === 'week';
    const current = period(shownToday, mode).includes(anchor);
    const name = week ? '주' : '달';
    const title = selected ? fullDate(selected) : (current ? '이번 ' : '이 ') + name + ' 일정';
    const offset = weekday(range[0]);
    const arrow = (dir, glyph) => `<button class="icon-btn" data-cal="${dir}" aria-label="${dir < 0 ? '이전' : '다음'} ${name}" ${move(anchor, mode, dir) === anchor ? 'disabled' : ''}>${glyph}</button>`;
    $('#cal-board').innerHTML = `
      <section class="cal-sheet" aria-label="지원 달력">
        <div class="cal-tools">
          <div class="cal-browse">${arrow(-1, '‹')}<h2 aria-live="polite">${heading(range)}</h2>${arrow(1, '›')}</div>
          <button class="btn small" data-cal="today">오늘</button>
          <div class="cal-modes">
            <button data-cal="month" aria-pressed="${!week}">월간</button>
            <button data-cal="week" aria-pressed="${week}">주간</button>
          </div>
        </div>
        <div class="cal-grid ${week ? 'is-week' : ''}">
          ${days.map(label => `<span class="cal-weekday">${label}</span>`).join('')}
          ${'<span class="cal-blank"></span>'.repeat(offset)}
          ${range.map(day => dayCell(day, byDay.get(day))).join('')}
          ${'<span class="cal-blank"></span>'.repeat((7 - (offset + range.length) % 7) % 7)}
        </div>
      </section>
      <section class="cal-agenda">
        <div class="cal-agenda-head"><h2 aria-live="polite">${title} <span class="count">${visible.length}</span></h2>
          ${selected ? `<button class="link-btn" data-cal="clear">이 ${name} 전체</button>` : ''}</div>
        ${visible.length ? `<ul>${visible.map(eventRow).join('')}</ul>`
          : `<p class="cal-empty">등록한 일정이 없어요.${selected ? '' : '<br>지원서 설정에서 날짜를 지정해 보세요.'}</p>`}
      </section>`;
    $('[data-cal-export]').onclick = () => exportDialog(all, visible);
  }

  function render() {
    if (!anchor || anchor === shownToday && !selected) anchor = today();
    shownToday = today();
    const all = JasoSchedule.events(S.projects, liveItems('specs'));
    const pending = S.projects.filter(active).sort((a, b) =>
      (valid(a.deadline) ? at(a.deadline) : Infinity) - (valid(b.deadline) ? at(b.deadline) : Infinity));
    const count = view => {
      const range = new Set(period(shownToday, view));
      return pending.filter(p => valid(p.deadline) && range.has(p.deadline.slice(0, 10))).length;
    };
    $('#main').innerHTML = `<div class="page calendar">
      <header class="page-head"><div><h1>지원 일정</h1>
        <p class="cal-summary">제출 전 마감 · <button class="link-btn" data-cal="this-week">이번 주 ${count('week')}건</button>
          · <button class="link-btn" data-cal="this-month">이번 달 ${count('month')}건</button></p></div>
        <div class="cal-actions"><button class="btn" data-cal-export ${all.length ? '' : 'disabled'}>${NAV_I.download}달력 내보내기</button>
        <button class="btn primary" data-act="new-project">+ 새 지원서</button></div></header>
      <div id="cal-board"></div>
      <p class="cal-note">제출 전인 지원서는 마감 24시간 전부터 앱에서 알려 드려요. 마감 시각을 입력하지 않으면 23시 59분을 기준으로 해요.</p>
      <section class="cal-work">
        <h2>남은 작성 분량 <span class="count">${pending.length}</span></h2>
        ${pending.length ? `<p class="small muted">답변이 비었거나 분량을 벗어난 문항을 셉니다. 지원서를 누르면 첫 번째 해당 문항으로 이동해요.</p>
          <ul>${pending.map(workRow).join('')}</ul>` : '<p class="cal-empty">작성 중이거나 보류한 지원서가 없어요.</p>'}
      </section>
    </div>`;
    draw(all);
    $('.calendar').onclick = e => {
      const action = e.target.closest('[data-cal]')?.dataset.cal;
      if (!action) return;
      if (action === 'month' || action === 'week') mode = action;
      else if (action === '1' || action === '-1') anchor = move(anchor, mode, Number(action));
      else if (action === 'today' || action.startsWith('this-')) {
        anchor = today();
        if (action !== 'today') mode = action.slice(5);
      } else if (action !== 'clear') anchor = action;
      selected = action === anchor && selected !== anchor ? anchor : null;
      draw(all);
      $(`[data-cal="${action === 'clear' ? anchor : action}"]`)?.focus({ preventScroll: true });
      // 좁은 창에서는 달력 아래에 놓인 일정이 보이도록 한다.
      if (selected && $('.cal-agenda').offsetTop > $('.cal-sheet').offsetTop) {
        $('.cal-agenda').scrollIntoView({ block: 'nearest' });
      }
    };
  }

  let running = false, scope;
  const seen = new Set();
  const reminderId = p => p.id + '/' + p.deadline;
  function notify() {
    if (document.hidden || $('#app').inert || ['new', 'transfer'].includes(S.route.view)) return;
    const key = 'calendar.reminders.' + folder();
    if (key !== scope) {
      scope = key;
      seen.clear();
      $('.cal-alert')?.remove();
    }
    const due = JasoSchedule.reminders(S.projects);
    const previous = $('.cal-alert');
    if (!due.length) return previous?.remove();
    const stored = store.get(key, []);
    if (Array.isArray(stored)) for (const id of stored) seen.add(id);
    const ids = due.map(reminderId);
    if (!previous && ids.every(id => seen.has(id))) return;
    const signature = JSON.stringify(ids);
    if (previous?.dataset.ids === signature) return;
    const alert = previous || document.createElement('aside');
    alert.className = 'cal-alert';
    alert.dataset.ids = signature;
    alert.innerHTML = `<div role="status">24시간 안에 지원서 ${ids.length}건이 마감돼요.</div>
      <div class="small">${due.length > 1 ? '첫 마감 · ' : ''}${fullDate(due[0].deadline.slice(0, 10))} ${due[0].deadline.slice(11) || '23:59'}</div>
      <a href="#/calendar" class="link-btn">일정 보기</a>
      <button class="icon-btn" aria-label="마감 알림 닫기">✕</button>`;
    $('button', alert).onclick = () => alert.remove();
    $('a', alert).onclick = () => {
      alert.remove();
      anchor = selected = due[0].deadline.slice(0, 10);
      if (S.route.view === 'calendar') render();
    };
    $('#app').append(alert);
    ids.forEach(id => seen.add(id));
    store.set(key, ids);
  }

  function check() {
    if (!running || document.hidden) return;
    if (S.route.view === 'calendar' && shownToday !== today()) render();
    if (navigator.locks) navigator.locks.request('jasoseorab-deadline', notify).catch(notify);
    else notify();
  }

  function start() {
    if (running) return;
    running = true;
    check();
    setInterval(check, 60000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
  }

  return { render, start, check };
})();

const renderCalendar = Calendar.render;
