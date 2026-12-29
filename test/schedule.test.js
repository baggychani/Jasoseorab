'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const schedule = require('../public/schedule');
const { period, move, events, at, reminders, progress, ics } = schedule;

test('월간과 월요일 시작 주간이 윤년·연도 경계에서 실제 날짜만 포함한다', () => {
  assert.equal(period('2028-02-15', 'month').length, 29);
  assert.equal(period('2027-02-01', 'month').length, 28);
  assert.deepEqual(period('2027-01-03', 'week'), [
    '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03',
  ]);
  assert.equal(move('2028-01-31', 'month', 1), '2028-02-29');
  assert.equal(move('2028-02-29', 'week', -1), '2028-02-22');
  assert.equal(move('2028-12-31', 'month', 1), '2029-01-31');
  assert.equal(move('0001-01-01', 'month', -1), '0001-01-01');
  assert.equal(move('9999-12-31', 'month', 1), '9999-12-31');
  assert.equal(period('9999-12-31', 'week').at(-1), '9999-12-31');
});

test('제출한 지원서의 발표·면접과 스펙 만료를 함께 정렬하고 보관·무기한·틀린 날짜는 제외한다', () => {
  const items = events([
    { id: 'one', status: 'submitted', deadline: '2028-01-04T01:30', resultDate: '2028-02-04', interviewDate: '2028-02-10T09:10' },
    { id: 'two', deadline: '2028-01-04T00:30', resultDate: '2028-02-30' },
    { id: 'three', deadline: '2028-01-07', archivedAt: 5 },
    { id: 'four', interviewDate: '2028-03-01T24:00' },
  ], [{ id: 'a', expires: '2028-01-08' }, { expires: '2028-01-05', noExpiry: true }, { expires: '2028-02-30' }]);
  assert.deepEqual(items.map(x => x.type), ['deadline', 'deadline', 'expires', 'resultDate', 'interviewDate']);
  assert.deepEqual(items.map(x => x.id), ['two', 'one', 'a', 'one', 'one']);
});

test('마감까지 정확히 24시간 남은 시점부터 마감 직전까지 작성·보류 상태만 알린다', () => {
  const deadline = '2028-06-01T03:15';
  const projects = ['writing', 'submitted', 'failed', 'passed', 'hold'].map(status => ({ deadline, status }));
  projects.push({ archivedAt: 100, deadline }, { deadline: '' }, { deadline: '2028-02-30' });
  const due = new Date(2028, 5, 1, 3, 15).getTime();
  assert.deepEqual(reminders(projects, due - 86400001), []);
  assert.deepEqual(reminders(projects, due - 86400000).map(p => p.status), ['writing', 'hold']);
  assert.equal(reminders(projects, due - 1).length, 2);
  assert.deepEqual(reminders(projects, due), []);
  assert.equal(at('2028-06-01'), new Date(2028, 5, 1, 23, 59).getTime());
});

test('분량을 글자·공백·인코딩·줄바꿈별로 구분하고 초과분과 부족분을 상계하지 않는다', () => {
  const q = (id, content, unit, min, max, enc, nl) => ({ id, content, limit: { unit, min, max, enc, nl } });
  const p = progress({ questions: [
    q('1', '가 나', 'chars', 2, 4),
    q('2', '가 나', 'charsNoSpace', 3, 4),
    q('3', '가나다라마', 'charsNoSpace', 2, 4),
    q('4', '가\n', 'bytes', 0, 5, 'utf8', 2),
    q('5', '가\n', 'bytes', 0, 5, 'utf8', 1),
    q('6', '가\n', 'bytes', 0, 5, 'euckr', 1),
    q('7', ' ', 'none', 0, 500),
  ] });
  assert.equal(p.unfinished, 3);
  assert.equal(p.first, '2');
  assert.equal(p.empty, 1);
  assert.deepEqual(p.amounts.map(x => x.room), [1, 2, 0, 1, 2]);
  assert.equal(p.amounts[1].over, 1);
  assert.equal(p.amounts[1].short, 1);
  assert.equal(progress({ questions: [] }).unfinished, 0);
});

test('달력은 기본 익명이며 선택한 이름을 안전하게 접고, 제출 전 마감에만 알림을 넣는다', () => {
  const name = '예시,회사;\\' + '😀가'.repeat(40) + '\r\nBEGIN:VEVENT';
  const projects = [
    { id: 'one', name, role: '팀이름', deadline: '2028-07-15T11:05', resultDate: '2028-08-01', memo: '쓰지마' },
    { id: 'two', deadline: '2028-07-17' },
    { id: 'three', deadline: '2028-07-18', status: 'submitted' },
    { id: 'past', deadline: '2026-12-31' },
  ];
  const items = events(projects, [{ id: 'spec', name: '자격이름', expires: '2028-09-09', number: '비밀' }]);
  const now = new Date('2027-01-01T00:00:00Z');
  const plain = ics(items, false, now);
  assert.doesNotMatch(plain, /예시|팀이름|쓰지마|자격이름|비밀/);
  assert.equal(plain.match(/BEGIN:VALARM/g).length, 2);
  assert.match(plain, /DTSTART:20280715T110500\r\n/);
  assert.match(plain, /DTSTART;VALUE=DATE:20280717\r\n/);
  assert.match(plain, /TRIGGER:-PT24H\r\n/);
  const alarm = new Date(at('2028-07-17') - 86400000).toISOString().replace(/[-:]/g, '').replace('.000', '');
  assert.ok(plain.includes('TRIGGER;VALUE=DATE-TIME:' + alarm));
  const named = ics(items, true, now);
  assert.doesNotMatch(named, /팀이름|쓰지마|비밀/);
  assert.equal(named.split('\r\n').filter(line => line === 'BEGIN:VEVENT').length, items.length);
  for (const line of named.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75);
  assert.ok(named.replace(/\r\n /g, '').includes('예시\\,회사\\;\\\\' + '😀가'.repeat(40)));
  assert.ok(named.endsWith('END:VCALENDAR\r\n'));
});

test('일정 양식에서 발표·면접은 마감과 독립적으로 검사·저장·지우기 한다', () => {
  const ctx = {
    ACTIONS: {}, fv: (form, name) => form[name], Event, JasoDeadline: require('../public/deadline'),
    FormData: class { get() { return ''; } },
  };
  const source = fs.readFileSync(require.resolve('../public/project-forms'), 'utf8');
  const { bindDeadline, validateDeadline, readProjectFields } = vm.runInNewContext(source + '\nProjectForms', ctx);
  const form = { name: { value: '회사' }, role: { value: '' }, url: { value: '' }, addEventListener(type, fn) { this[type] = fn; } };
  for (const key of ['dl', 'result', 'interview']) {
    form[key + '-date'] = {
      name: key + '-date', value: '2028-01-01',
      setCustomValidity(message) { this.message = message; },
      reportValidity() { return !this.message; },
      dispatchEvent() { form.input({ target: this }); },
    };
    form[key + '-hour'] = { value: key === 'dl' ? '' : '00' };
    form[key + '-min'] = { value: '17' };
  }
  bindDeadline(form);
  assert.equal(validateDeadline(form), true);
  form['result-date'].value = '2027-02-29';
  assert.equal(validateDeadline(form), false);
  form['result-date'].value = '2028-02-29';
  form['interview-date'].value = '';
  assert.equal(validateDeadline(form), false);
  form.click({ target: { dataset: { clearDate: 'interview' } } });
  assert.equal(form['interview-min'].disabled, true);
  assert.equal(validateDeadline(form), true);
  const data = readProjectFields(form);
  assert.equal(data.deadline, '2028-01-01');
  assert.equal(data.resultDate, '2028-02-29T00:17');
  assert.equal(data.interviewDate, '');
});

test('알림은 앱 재실행·중복 검사 때 반복하지 않고, 폴더나 마감이 달라지면 다시 표시한다', () => {
  const stored = new Map();
  const source = fs.readFileSync(require.resolve('../public/calendar'), 'utf8');
  const nextHour = new Date(Date.now() + 3600000);
  const deadline = schedule.today(nextHour) + 'T' + nextHour.toTimeString().slice(0, 5);
  const S = { projects: [{ id: 'p', deadline, name: '회사이름' }], listFolderId: 'a', route: { view: 'home' } };
  function open() {
    const app = { append(node) { this.alert = node; } };
    const env = {
      JasoSchedule: schedule, JasoDrafts: require('../public/draft-store'), S, navigator: {},
      store: { get: (key, fb) => stored.get(key) || fb, set: (key, value) => stored.set(key, value) },
      $: selector => selector === '#app' ? app : selector === '.cal-alert' ? app.alert : {},
      window: { addEventListener() {} }, setInterval() {},
      document: { addEventListener() {}, createElement: () => ({ dataset: {}, remove() { delete app.alert; } }) },
    };
    const calendar = vm.runInNewContext(source + '\nCalendar', env);
    calendar.start();
    return { calendar, app };
  }
  const { calendar, app } = open();
  assert.ok(app.alert);
  assert.doesNotMatch(JSON.stringify([...stored]), /회사이름/);
  app.alert.remove();
  calendar.check();
  assert.equal(app.alert, undefined);
  assert.equal(open().app.alert, undefined);
  S.listFolderId = 'b';
  calendar.check();
  assert.ok(app.alert);
  app.alert.remove();
  S.projects[0].deadline = deadline.slice(0, -2) + (deadline.endsWith('58') ? '59' : '58');
  calendar.check();
  assert.ok(app.alert);
  S.projects[0].status = 'submitted';
  calendar.check();
  assert.equal(app.alert, undefined);
});
