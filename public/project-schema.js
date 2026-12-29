'use strict';

// 저장된 지원서와 가져올 양식의 공통 규칙. 예전 파일에 없는 칸을 추가하거나 값을 고치지 않는다.
const JasoProjectSchema = (() => {
  const deadline = typeof module === 'undefined' ? JasoDeadline : require('./deadline');
  const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  const validId = id => typeof id === 'string' && ID_RE.test(id);
  const validProjectFile = name => typeof name === 'string' && name.endsWith('.json') && validId(name.slice(0, -5));
  const validArchiveTime = value => value === null ||
    (Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime()));
  const dateLabels = Object.freeze({ deadline: '마감', resultDate: '서류 발표일', interviewDate: '면접일' });
  const invalidDate = (field, value) => Object.hasOwn(dateLabels, field) && !deadline.isValid(value);

  // 새 지원서·공유 파일은 저장할 때 새 번호를 받는다. 기존 문항은 번호로 기록과 첨삭을 연결한다.
  function validQuestions(questions, { identified = true } = {}) {
    if (!Array.isArray(questions)) return false;
    const ids = identified ? new Set() : null;
    for (const q of questions) {
      if (!q || typeof q !== 'object' || Array.isArray(q)) return false;
      if (q.content != null && typeof q.content !== 'string') return false;
      if (ids) {
        if (!validId(q.id) || ids.has(q.id)) return false;
        ids.add(q.id);
      }
    }
    return true;
  }

  // 파일명과 본문에 있는 번호가 같아야 한다. 잘못된 옛 날짜는 읽기를 막지 않고 수정 시 검증한다.
  function validProject(project, id) {
    return validId(id) && project?.id === id && validQuestions(project.questions);
  }

  return Object.freeze({ ID_RE, validId, validProjectFile, validArchiveTime, dateLabels, invalidDate, validQuestions, validProject });
})();

if (typeof module !== 'undefined') module.exports = JasoProjectSchema;
