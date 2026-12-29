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
  // 날짜만 입력한 마감은 당일 23:59까지로 본다. 시각은 항상 이 기기의 시간대다.
  const at = value => Date.parse(value.length === 10 ? value + 'T23:59' : value);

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
    return items.sort((a, b) => a.value.localeCompare(b.value));
  }

  function reminders(projects, now = Date.now()) {
    return projects.filter(p => {
      if (!active(p) || !valid(p.deadline)) return false;
      const left = at(p.deadline) - now;
      return left > 0 && left <= DAY;
    }).sort((a, b) => at(a.deadline) - at(b.deadline));
  }

  // 최소 미달분·최대 초과분을 상계하지 않고, 문항별로 사용 가능한 분량도 따로 센다.
  function progress(project) {
    let unfinished = 0, empty = 0, first;
    const amounts = new Map();
    for (const q of project.questions) {
      const blank = writing.qEmpty(q);
      if (blank) empty++;
      const limit = q.limit || project.defaultLimit;
      let short = 0, over = 0;
      if (limit && limit.unit !== 'none' && (limit.min || limit.max)) {
        const bytes = limit.unit === 'bytes';
        const enc = limit.enc === 'euckr' ? 'EUC-KR' : 'UTF-8';
        const unit = bytes ? `${enc} · 줄바꿈 ${Number(limit.nl) === 2 ? 2 : 1}B`
          : limit.unit === 'charsNoSpace' ? '공백 제외' : '공백 포함';
        const n = bytes ? writing.byteLen(q.content, limit.enc, limit.nl) : writing.textCounts(q.content)[limit.unit];
        const amount = amounts.get(unit) || { unit, suffix: bytes ? '바이트' : '자', short: 0, over: 0, room: 0 };
        short = Math.max(0, (limit.min || 0) - n);
        over = limit.max ? Math.max(0, n - limit.max) : 0;
        amount.short += short;
        amount.over += over;
        amount.room += Math.max(0, (limit.max || 0) - n);
        amounts.set(unit, amount);
      }
      if (blank || short || over) {
        unfinished++;
        first ||= q.id;
      }
    }
    return { unfinished, empty, first, amounts: [...amounts.values()] };
  }

  // iCalendar 텍스트 이스케이프와 75옥텟 접기. 한글·이모지의 바이트 중간에서 자르지 않는다.
  const escapeText = s => String(s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/[\\;,]/g, '\\$&');
  const stamp = date => date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  function fold(line) {
    if (line.length * 3 <= 75) return line;
    let result = '', size = 0;
    for (const ch of line) {
      const n = writing.byteLen(ch);
      if (size + n > 75) { result += '\r\n '; size = 1; }
      result += ch;
      size += n;
    }
    return result;
  }

  function ics(items, includeNames, now = new Date()) {
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Jasoseorab//Schedule//KO', 'CALSCALE:GREGORIAN'];
    for (const item of items) {
      const { type, name, value, time, id } = item;
      const summary = labels[type] + (includeNames ? ' · ' + escapeText(name) : '');
      lines.push('BEGIN:VEVENT', `UID:${type}-${encodeURIComponent(id)}@jasoseorab.local`,
        'DTSTAMP:' + stamp(now),
        time ? 'DTSTART:' + value.replace(/[-:]/g, '') + '00' : 'DTSTART;VALUE=DATE:' + value.replace(/-/g, ''),
        'SUMMARY:' + summary, 'TRANSP:TRANSPARENT');
      if (type === 'deadline' && active(item) && at(value) > now.getTime()) {
        // 종일 일정은 자정이 기준이므로, 앱과 같은 마감 알림 시각을 UTC로 명시한다.
        lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:지원 마감 24시간 전',
          time ? 'TRIGGER:-PT24H' : 'TRIGGER;VALUE=DATE-TIME:' + stamp(new Date(at(value) - DAY)), 'END:VALARM');
      }
      lines.push('END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return lines.map(fold).join('\r\n') + '\r\n';
  }

  return { today, weekday, period, move, labels, active, at, valid, events, reminders, progress, ics };
})(typeof module !== 'undefined' ? require('./deadline') : JasoDeadline,
  typeof module !== 'undefined' ? require('./writing') : JasoWriting);

if (typeof module !== 'undefined') module.exports = JasoSchedule;
