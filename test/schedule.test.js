'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const schedule = require('../public/schedule');
const { period, move, events, at, reminders, progress, timing } = schedule;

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
  assert.ok(at('2028-06-01') > at('2028-06-01T10:00'));
  assert.equal(at(''), Infinity);
  assert.deepEqual(events([{ deadline: '2028-06-01' }, { deadline: '2028-06-01T10:00' }], []).map(x => x.value),
    ['2028-06-01T10:00', '2028-06-01']);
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
  assert.deepEqual(p.rows.map(x => x.count), [3, 2, 5, 5, 4, 3, 1]);
  assert.equal(p.rows[2].over, 1);
  assert.equal(p.rows[1].short, 1);
  assert.equal(p.rows[3].suffix, '바이트');
  assert.equal(p.rows[5].rule, 'EUC-KR · 줄바꿈 1바이트');
  assert.equal(progress({ questions: [] }).unfinished, 0);
});

test('남은 시간은 실제 마감 시각을 기준으로 24시간·6시간·1시간에 맞춰 바뀐다', () => {
  const value = '2028-01-01T12:00';
  const show = left => timing(value, at(value) - left);
  const hour = 3600000;
  assert.equal(show(24 * hour + 1).label, '내일 오후 12시 마감');
  assert.equal(show(24 * hour).urgency, 'day');
  assert.equal(show(24 * hour).label, '24시간 남음');
  assert.equal(show(6 * hour).urgency, 'soon');
  assert.equal(show(204 * 60000).remaining, '3시간 24분');
  assert.equal(show(hour).urgency, 'hour');
  assert.equal(show(hour).local, '오늘 오후 12시 마감');
  assert.equal(show(59000).remaining, '1분 미만');
  assert.equal(show(0).urgency, 'past');
  assert.equal(show(-1).label, '마감 지남 · 1월 1일');
});

test('날짜만 입력하면 23시 59분까지로 표시하고 D-day는 지역 날짜로 계산한다', () => {
  const now = at('2027-12-30T22:45');
  assert.equal(timing('2027-12-30', now).label, '1시간 14분 남음');
  assert.equal(timing('2027-12-30', now).local, '오늘 오후 11시 59분 마감');
  assert.equal(timing('2027-12-31T00:00', now).local, '내일 오전 12시 마감');
  assert.equal(timing('2028-01-01T17:30', now).label, 'D-2 · 2028년 1월 1일 오후 5시 30분');
  assert.equal(timing('2027-02-29', now).label, '마감 미정');
  assert.equal(timing('', now).label, '마감 미정');
});

test('지원서 기본 분량을 적용하고 제한이 없는 문항에는 최소·최대 기준을 그리지 않는다', () => {
  const p = progress({ defaultLimit: { unit: 'charsNoSpace', min: 5 }, questions: [
    { id: 'a', content: '한 글' }, { id: 'b', content: '글', limit: { unit: 'none', min: 10, max: 100 } },
  ] });
  assert.equal(p.rows[0].short, 3);
  assert.equal(p.rows[0].rule, '공백 제외');
  assert.equal(p.rows[1].max, 0);
  assert.equal(p.rows[1].min, 0);
  assert.equal(p.unfinished, 1);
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
  const deadline = '2028-03-01T10:00';
  let now = at(deadline) - 1800000;
  const S = { projects: [{ id: 'p', deadline, name: '회사이름', questions: [{ id: 'q', content: '' }] }],
    listFolderId: 'a', route: { view: 'home' } };
  function open() {
    const app = { append(node) { this.alert = node; }, toggleAttribute(key, enabled) { this[key] = enabled; } };
    const children = {};
    const env = {
      JasoSchedule: schedule, JasoDrafts: require('../public/draft-store'), S, navigator: {},
      store: { get: (key, fb) => stored.get(key) || fb, set: (key, value) => stored.set(key, value) },
      Date: { now: () => now },
      $: selector => selector === '#app' ? app : selector === '.cal-alert' ? app.alert
        : children[selector] ||= { setAttribute(attr, value) { this[attr] = value; } },
      window: { addEventListener() {} }, setInterval() {},
      document: { addEventListener() {}, createElement: () => ({ dataset: {}, setAttribute() {}, remove() { delete app.alert; } }) },
    };
    const calendar = vm.runInNewContext(source + '\nCalendar', env);
    calendar.start();
    return { calendar, app, children };
  }
  const { calendar, app, children } = open();
  assert.equal(children['.cal-countdown'].textContent, '마감까지 30분');
  assert.equal(children['.cal-resume'].href, '#/p/p/q');
  assert.equal(children['deadline-kongi'].urgency, 'hour');
  assert.equal(children['deadline-kongi'].at, '10:00');
  assert.equal(app['data-deadline-soon'], true);
  const initial = app.alert;
  now += 60000;
  calendar.check();
  assert.equal(children['.cal-countdown'].textContent, '마감까지 29분');
  assert.equal(app.alert, initial);
  assert.ok(app.alert);
  assert.doesNotMatch(JSON.stringify([...stored]), /회사이름/);
  children['.cal-dismiss'].onclick();
  calendar.check();
  assert.equal(app['data-deadline-soon'], true);
  assert.equal(app.alert, undefined);
  assert.equal(open().app.alert, undefined);
  S.listFolderId = 'b';
  calendar.check();
  assert.ok(app.alert);
  app.alert.remove();
  S.projects[0].deadline = '2028-03-01T10:30';
  calendar.check();
  assert.ok(app.alert);
  S.projects.push({ id: 'other', deadline: '2028-03-01T12:30', name: '다음 기관' });
  calendar.check();
  assert.equal(children['.cal-target'].textContent, '다음 기관');
  assert.equal(children['deadline-kongi'].urgency, 'soon');
  children['.cal-next'].onclick();
  assert.equal(children['.cal-target'].textContent, '회사이름');
  S.projects[0].status = 'submitted';
  calendar.check();
  assert.equal(children['.cal-target'].textContent, '다음 기관');
  children['.cal-dismiss'].onclick();
  S.projects.push({ id: 'third', deadline: '2028-03-01T12:00', name: '새 지원서' });
  calendar.check();
  assert.equal(children['.cal-target'].textContent, '새 지원서');
  assert.equal(children['.cal-next'].hidden, true);
  S.projects[2].status = 'submitted';
  calendar.check();
  assert.equal(app.alert, undefined);
  assert.equal(app['data-deadline-soon'], true);
  now = at(S.projects[1].deadline);
  calendar.check();
  assert.equal(app.alert, undefined);
  assert.equal(app['data-deadline-soon'], false);
});
