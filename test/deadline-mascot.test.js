'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DeadlineMotion, duration, poseAt } = require('../public/deadline-motion');
const { handAngles } = require('../public/deadline-clock');

test('시계 뒤에서 나타난 뒤 멈추고 포인터가 떠나면 원래 자세로 돌아간다', () => {
  const motion = new DeadlineMotion();
  motion.play('enter', 0);
  const frame = t => motion.frame('day', t);
  const initial = frame(0);
  const rest = frame(1500);
  assert.ok(initial.pose.bodyY > rest.pose.bodyY + 30);
  assert.equal(rest.moving, false);
  motion.point(1, -.4);
  const next = frame(1516);
  assert.ok(next.pose.look > rest.pose.look);
  assert.ok(next.pose.nod < rest.pose.nod);
  assert.ok(next.moving);
  for (let t = 1550; t < 2250; t += 20) frame(t);
  const still = frame(2250);
  assert.equal(still.moving, false);
  assert.ok(still.pose.clockYaw > rest.pose.clockYaw);
  assert.ok(still.pose.look > next.pose.look);
  motion.point();
  for (let t = 2320; t < 2950; t += 20) frame(t);
  assert.deepEqual(frame(3000), rest);
});

test('등장 중 클릭은 한 번만 기억한다. 놀라서 종을 누르고 한쪽 눈을 뜬 뒤 웃는다', () => {
  const motion = new DeadlineMotion();
  const frame = t => motion.frame('soon', t);
  const rest = frame(0);
  motion.play('enter', 0);
  motion.play('hush', 40);
  motion.play('hush', 90);
  assert.ok(frame(500).pose.hide > 0);
  const startle = frame(820).pose;
  assert.ok(startle.alarm > .9 && startle.chime > .9);
  motion.play('hush', 835);
  const pressed = frame(1250).pose;
  assert.equal(pressed.chime, 0);
  assert.equal(pressed.down, 1);
  assert.equal(pressed.blink, 1);
  assert.ok(pressed.scale < rest.pose.scale);
  assert.ok(pressed.bodyY > rest.pose.bodyY);
  const peek = frame(1600).pose;
  assert.ok(peek.peek > .9 && peek.blink === 1);
  assert.ok(frame(2250).pose.laugh > .9);
  assert.deepEqual(frame(2700), rest);
});

test('입장과 클릭 직후 창이 오래 멈춰도 이미 끝난 동작을 재생하지 않는다', () => {
  const m = new DeadlineMotion();
  const rest = m.frame('hour', 0);
  m.play('enter', 100);
  m.play('hush', 110);
  assert.deepEqual(m.frame('hour', 5000), rest);
  m.play('hush', 5010);
  assert.ok(m.frame('hour', 5150).pose.chime > 0);
});

test('왼쪽, 오른쪽, 정면으로 다르게 기대고 마감 한 시간 전에는 눈이 커진다', () => {
  const [day, soon, hour] = ['day', 'soon', 'hour'].map(level => poseAt(level, 'rest', 0));
  assert.ok(day.bodyX < day.clockX && day.look > 0);
  assert.ok(soon.bodyX > soon.clockX && soon.look < 0);
  assert.equal(hour.bodyX, hour.clockX);
  assert.ok(hour.alarm > day.alarm && hour.alarm > soon.alarm);
  assert.equal(poseAt('day', 'enter', .38).chime, 0);
  assert.ok(poseAt('soon', 'enter', .38).chime < poseAt('hour', 'enter', .38).chime);
});

test('끝까지 기울여도 몸은 종에 닿아 있고 클릭이 끝나면 원래 자세를 유지한다', () => {
  for (const level of ['day', 'soon', 'hour']) {
    for (const x of [-1, 1]) for (const y of [-1, 1]) {
      const point = { x, y, near: 1 };
      for (let t = 0; t < duration.hush; t += 1 / 60) {
        const p = poseAt(level, 'hush', t, point);
        const bottom = p.bodyY + 42 * p.scale;
        assert.ok(bottom >= -4 && bottom <= 8);
        assert.ok(Math.abs(p.lean) < Math.PI / 6);
        assert.ok(Math.abs(p.bodyX - p.clockX) < 36);
      }
      const rest = poseAt(level, 'rest', 0, point);
      const m = new DeadlineMotion();
      m.point(x, y);
      m.play('hush', 0);
      for (let t = 0; t <= 2000; t += 20) m.frame(level, t);
      assert.deepEqual(m.frame(level, 2100), { pose: rest, moving: false });
    }
  }
});

test('시침에 분 단위까지 반영하고 23시 59분의 두 바늘을 구분한다', () => {
  assert.deepEqual(handAngles(0, 0), [0, 0]);
  assert.deepEqual(handAngles(12, 0), [0, 0]);
  assert.deepEqual(handAngles(22, 30), handAngles(10, 30));
  const [hour, minute] = handAngles(23, 59);
  assert.ok(Math.abs(hour - (360 - .5) * Math.PI / 180) < 1e-8);
  assert.ok(Math.abs(minute - 354 * Math.PI / 180) < 1e-8);
});
