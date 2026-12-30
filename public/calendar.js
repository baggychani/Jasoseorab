'use strict';

const Calendar = (() => {
  const { today, weekday, labels, active, valid, at, period, move, progress, timing } = JasoSchedule;
  const days = ['월', '화', '수', '목', '금', '토', '일'];
  const md = day => `${+day.slice(5, 7)}월 ${+day.slice(8)}일`;
  const fullDate = day => `${md(day)} (${days[weekday(day)]})`;
  const projectLink = (id, qid) => `#/p/${encodeURIComponent(id)}${qid ? '/' + encodeURIComponent(qid) : ''}`;
  const folder = () => JasoDrafts.folderKey(S.dataDir, S.listFolderId);
  let anchor, selected, mode = 'month', shownToday;

  const expanded = new Map();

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
    return `<button class="link-btn cal-settings" data-act="project-settings" data-pid="${esc(item.id)}" aria-label="${esc(item.name)} 일정 설정">일정 설정</button>`;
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

  function questionRow(pid, q, index) {
    const { blank, short, over, max, min, count, suffix, rule } = q;
    const target = max || min;
    const ratio = target ? Math.min(100, count / target * 100) : 0;
    const mark = min && min < max ? `<i style="left:${min / max * 100}%"></i>` : '';
    const meter = target ? `<span class="cal-meter" aria-hidden="true"><span style="width:${ratio}%"></span>${mark}</span>` : '';
    const state = blank ? 'blank' : over ? 'over' : short ? 'short' : 'ok';
    const status = blank ? '작성 전' : over ? `${fmt(over)}${suffix} 초과` : short ? `${fmt(short)}${suffix} 부족` : '';
    const range = max ? ` / ${fmt(max)}${suffix}` : min ? `${suffix} · 최소 ${fmt(min)}${suffix}` : suffix;
    const limit = [rule, min && `최소 ${fmt(min)}${suffix}`, max && `최대 ${fmt(max)}${suffix}`, !target && '제한 없음'].filter(Boolean).join(' · ');
    const title = q.title || '제목 없는 문항';
    return `<li>
      <a class="cal-question" data-state="${state}" href="${projectLink(pid, q.id)}" title="${esc(title)} · ${limit}">
        <span class="cal-q-name"><span>${index + 1}.</span>${esc(title)}</span>
        <span class="cal-q-track">${meter}</span>
        <span class="cal-amount">${blank ? '' : fmt(count) + range}</span>
        <span class="cal-q-state">${status}</span>
        <span class="cal-sr">${limit}</span>
      </a>
    </li>`;
  }

  function deadlineLabel(value) {
    const { label, exact, urgency } = timing(value);
    return `<span class="cal-deadline" data-deadline="${esc(value)}" data-urgency="${urgency}" title="${exact}">${label}</span>`;
  }

  function workRow(p, index) {
    const { first, rows } = progress(p);
    const name = [p.name, p.role].filter(Boolean).join(' · ');
    const opened = rows.length && (expanded.get(p.id) ?? index < 3);
    return `<article class="cal-project" data-project="${esc(p.id)}">
      <header>
        ${rows.length ? `<button class="icon-btn cal-fold" aria-expanded="${!!opened}" aria-controls="cal-questions-${index}"
          aria-label="${esc(name)} 문항 목록"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m5 3 5 5-5 5"/></svg></button>` : ''}
        <a class="cal-project-name" href="${projectLink(p.id, first)}">${esc(name)}${p.status === 'hold' ? ' · 보류' : ''}</a>
        ${deadlineLabel(p.deadline)}${editButton(p)}
      </header>
      ${rows.length ? `<ul id="cal-questions-${index}" ${opened ? '' : 'hidden'}>${rows.map((q,i) => questionRow(p.id, q, i)).join('')}</ul>`
        : '<div class="small muted">등록한 문항 없음</div>'}
    </article>`;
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
          : `<p class="cal-empty">등록한 일정이 없어요.</p>`}
      </section>`;
  }

  function render() {
    if (!anchor || anchor === shownToday && !selected) anchor = today();
    shownToday = today();
    const all = JasoSchedule.events(S.projects, liveItems('specs'));
    const pending = S.projects.filter(active).sort((a, b) => at(a.deadline) - at(b.deadline));
    const count = view => {
      const range = new Set(period(shownToday, view));
      return pending.filter(p => valid(p.deadline) && range.has(p.deadline.slice(0, 10))).length;
    };
    $('#main').innerHTML = `<div class="page calendar">
      <header class="page-head"><div><h1>지원 일정</h1>
        <p class="cal-summary">제출 전 마감 · <button class="link-btn" data-cal="this-week">이번 주 ${count('week')}건</button>
          · <button class="link-btn" data-cal="this-month">이번 달 ${count('month')}건</button></p></div>
        <button class="btn primary" data-act="new-project">+ 새 지원서</button></header>
      <div id="cal-board"></div>
      <section class="cal-work">
        <h2>남은 작성 분량</h2>
        ${pending.length ? pending.map(workRow).join('') : '<p class="cal-empty">작성 중인 지원서가 없어요.</p>'}
      </section>
    </div>`;
    draw(all);
    $('.calendar').onclick = e => {
      const fold = e.target.closest('.cal-fold');
      if (fold) {
        const list = document.getElementById(fold.getAttribute('aria-controls'));
        list.hidden = !list.hidden;
        fold.setAttribute('aria-expanded', String(!list.hidden));
        expanded.set(fold.closest('.cal-project').dataset.project, !list.hidden);
        return;
      }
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
  // 다른 지원서를 제출해도 이전에 닫은 마감이 다시 나타나지 않도록 현재 알림에 담긴 항목만 순회한다.
  const showing = new Set();
  const reminderId = p => p.id + '/' + p.deadline;

  function createAlert() {
    const alert = document.createElement('aside');
    alert.className = 'cal-alert';
    alert.innerHTML = `<button type="button" class="cal-play" aria-label="시계 뒤 콩이와 놀기">
        <deadline-kongi aria-hidden="true"></deadline-kongi>
      </button>
      <div class="cal-alert-copy">
        <div class="cal-countdown"></div>
        <div class="cal-target"></div>
        <div class="cal-alert-date"></div>
        <div class="cal-alert-progress"></div>
        <div class="cal-alert-actions">
          <a class="cal-resume"></a>
          <button class="link-btn cal-next" hidden></button>
        </div>
      </div>
      <button class="icon-btn cal-dismiss" aria-label="마감 알림 닫기">✕</button>`;
    $('.cal-dismiss', alert).onclick = () => alert.remove();
    $('.cal-resume', alert).onclick = () => alert.remove();
    $('.cal-next', alert).onclick = () => notify(true);
    alert.setAttribute('role', 'status');
    return alert;
  }

  // 분 단위로 시간만 바뀔 때는 그림과 키보드 초점, 선택 중인 알림을 유지한다.
  function updateAlert(alert, p, index, total, now) {
    const { remaining, local, urgency } = timing(p.deadline, now);
    const { first, empty, unfinished } = progress(p);
    const name = [p.name, p.role].filter(Boolean).join(' · ');
    const pending = [empty && `작성 전 ${empty}문항`, unfinished - empty && `분량 확인 ${unfinished - empty}문항`]
      .filter(Boolean).join(' · ');
    alert.dataset.current = reminderId(p);
    const mascot = $('deadline-kongi', alert);
    mascot.setAttribute('at', p.deadline.slice(11) || '23:59');
    if (alert.dataset.urgency !== urgency) {
      alert.dataset.urgency = urgency;
      mascot.setAttribute('urgency', urgency);
    }
    function setText(selector, text) {
      const el = $(selector, alert);
      if (el.textContent !== text) el.textContent = text;
      return el;
    }
    setText('.cal-countdown', '마감까지 ' + remaining);
    setText('.cal-target', name).title = name;
    setText('.cal-alert-date', local);
    setText('.cal-alert-progress', pending).hidden = !pending;
    const resume = setText('.cal-resume', unfinished ? '이어서 작성하기 →' : '지원서 확인하기 →');
    resume.href = projectLink(p.id, first);
    setText('.cal-next', `다음 마감  ${index + 1}/${total}`).hidden = total < 2;
  }

  function notify(next = false) {
    const app = $('#app');
    if (document.hidden || app.inert) return;
    const key = 'calendar.reminders.' + folder();
    if (key !== scope) {
      scope = key;
      seen.clear();
      $('.cal-alert')?.remove();
    }
    const now = Date.now();
    const due = JasoSchedule.reminders(S.projects, now);
    const previous = $('.cal-alert');
    app.toggleAttribute('data-deadline-soon', due.length > 0);
    if (!due.length) return previous?.remove();
    if (['new', 'transfer'].includes(S.route.view)) return;
    const stored = store.get(key, []);
    if (Array.isArray(stored)) for (const id of stored) seen.add(id);
    if (!previous) showing.clear();
    const pending = due.filter(p => showing.has(reminderId(p)) || !seen.has(reminderId(p)));
    if (!pending.length) return previous?.remove();
    const ids = pending.map(reminderId);
    const unseen = ids.findIndex(id => !seen.has(id));
    let index = ids.indexOf(previous?.dataset.current);
    if (next) index = (index + 1) % pending.length;
    else if (unseen !== -1) index = unseen;
    if (index < 0) index = 0;
    const alert = previous || createAlert();
    updateAlert(alert, pending[index], index, pending.length, now);
    if (!previous) app.append(alert);
    showing.clear();
    for (const id of ids) showing.add(id);
    if (unseen !== -1) {
      for (const id of ids) seen.add(id);
      store.set(key, due.map(reminderId));
    }
  }

  function check() {
    if (!running || document.hidden) return;
    if (S.route.view === 'calendar') {
      if (shownToday !== today()) render();
      else for (const el of $$('.cal-deadline')) {
        const { label, urgency } = timing(el.dataset.deadline);
        if (el.textContent !== label) el.textContent = label;
        el.dataset.urgency = urgency;
      }
    }
    if (navigator.locks) navigator.locks.request('jasoseorab-deadline', () => notify()).catch(() => notify());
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
