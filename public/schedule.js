'use strict';

// 달력의 날짜는 지역 날짜다. 달력 칸 계산만 UTC를 사용해 일광 절약 시간의 영향을 피한다.
const JasoSchedule = ((deadline, writing) => {
  const DAY = 86400000;
  const labels = { deadline: '마감', resultDate: '서류 발표', interviewDate: '면접', expires: '스펙 만료' };
  const today = (now = new Date()) => [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((x, i) => String(x).padStart(i ? 2 : 4, '0')).join('-');
  const iso = d => d.getUTCFullYear() > 0 && d.getUTCFullYear() <= 9999 ? d.toISOString().slice(0, 10) : '';
  const weekday = day => (new Date(day).getUTCDay() + 6) % 7; // 월요일부터

  function period(anchor, mode) {
    const month = mode === 'month';
    const start = month ? Date.parse(anchor.slice(0, 8) + '01') : Date.parse(anchor) - weekday(anchor) * DAY;
    const days = [];
    for (let i = 0; i < (month ? 31 : 7); i++) {
      const day = iso(new Date(start + i * DAY));
      if (!day || (month && !day.startsWith(anchor.slice(0, 7)))) break;
      days.push(day);
    }
    return days;
  }

  function move(anchor, mode, direction) {
    const date = new Date(anchor);
    if (mode === 'week') date.setUTCDate(date.getUTCDate() + direction * 7);
    else {
      date.setUTCMonth(date.getUTCMonth() + direction, 1);
      const end = new Date(date);
      end.setUTCMonth(date.getUTCMonth() + 1, 0);
      date.setUTCDate(Math.min(new Date(anchor).getUTCDate(), end.getUTCDate()));
    }
    return iso(date) || anchor;
  }

  const active = p => !p.archivedAt && !writing.isSubmitted(p);
  const valid = value => !!value && deadline.isValid(value);
  const { at } = deadline;

  function events(projects, specs) {
    const items = [];
    function add(source, type) {
      const value = source[type];
      if (!valid(value)) return;
      items.push({
        id: source.id, type, value, day: value.slice(0, 10), time: value.slice(11),
        name: source.name || '(이름 없음)', role: source.role || '', status: source.status,
      });
    }
    for (const p of projects) {
      if (p.archivedAt) continue;
      add(p, 'deadline');
      add(p, 'resultDate');
      add(p, 'interviewDate');
    }
    for (const x of specs) if (!x.noExpiry && x.expires?.length === 10) add(x, 'expires');
    const order = item => item.type === 'deadline' ? deadline.local(item.value) : item.value;
    return items.sort((a, b) => order(a).localeCompare(order(b)));
  }

  function reminders(projects, now = Date.now()) {
    return projects.filter(p => {
      if (!active(p)) return false;
      const left = at(p.deadline) - now;
      return left > 0 && left <= DAY;
    }).sort((a, b) => at(a.deadline) - at(b.deadline));
  }

  // 같은 날짜의 자정 차이 대신 지역 날짜의 차이를 센다. 24시간 알림은 실제 경과 시간을 쓴다.
  function timing(value, now = Date.now()) {
    if (!valid(value)) return { label: '마감 미정', exact: '', urgency: '' };
    const day = value.slice(0, 10), current = today(new Date(now));
    const days = (Date.parse(day) - Date.parse(current)) / DAY;
    const year = day.slice(0, 4) === current.slice(0, 4) ? '' : day.slice(0, 4) + '년 ';
    const date = `${year}${+day.slice(5, 7)}월 ${+day.slice(8)}일`;
    const [hour, minute] = deadline.local(value).slice(11).split(':').map(Number);
    const time = `${hour < 12 ? '오전' : '오후'} ${hour % 12 || 12}시${minute ? ' ' + minute + '분' : ''}`;
    const exact = `${date} ${time} 마감`;
    const left = at(value) - now;
    if (left <= 0) return { label: '마감 지남 · ' + date, exact, urgency: 'past' };
    const when = days === 0 ? '오늘' : days === 1 ? '내일' : date;
    const local = `${when} ${time} 마감`;
    if (left > DAY) return { label: days === 1 ? local : `D-${days} · ${date} ${time}`, exact, urgency: '' };
    const minutes = Math.floor(left / 60000);
    const remaining = [minutes >= 60 && Math.floor(minutes / 60) + '시간', minutes % 60 && minutes % 60 + '분']
      .filter(Boolean).join(' ') || '1분 미만';
    const urgency = left <= 3600000 ? 'hour' : left <= 6 * 3600000 ? 'soon' : 'day';
    return { label: remaining + ' 남음', exact, local, remaining, urgency };
  }

  function questionProgress(q, fallback) {
    const limit = q.limit || fallback || {};
    const { unit, enc, nl } = limit;
    const min = unit === 'none' ? 0 : Math.max(0, Number(limit.min) || 0);
    const max = unit === 'none' ? 0 : Math.max(0, Number(limit.max) || 0);
    const bytes = unit === 'bytes';
    const count = writing.measure(q.content, limit);
    const blank = writing.qEmpty(q);
    const short = Math.max(0, min - count), over = max ? Math.max(0, count - max) : 0;
    return {
      id: q.id, title: q.title, count, min, max, blank, short, over,
      suffix: bytes ? '바이트' : '자',
      rule: bytes ? `${enc === 'euckr' ? 'EUC-KR' : 'UTF-8'} · 줄바꿈 ${Number(nl) === 2 ? 2 : 1}바이트`
        : unit === 'charsNoSpace' ? '공백 제외' : '공백 포함',
    };
  }

  function progress(project) {
    let unfinished = 0, empty = 0, first;
    const rows = (project.questions || []).map(q => {
      const row = questionProgress(q, project.defaultLimit);
      if (row.blank) empty++;
      if (row.blank || row.short || row.over) {
        unfinished++;
        first ||= q.id;
      }
      return row;
    });
    return { unfinished, empty, first, rows };
  }

  return { today, weekday, period, move, labels, active, at, valid, events, reminders, timing, progress };
})(typeof module !== 'undefined' ? require('./deadline') : JasoDeadline,
  typeof module !== 'undefined' ? require('./writing') : JasoWriting);

if (typeof module !== 'undefined') module.exports = JasoSchedule;
