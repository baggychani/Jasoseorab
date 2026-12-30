'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DeadlineMotion, poseAt } = require('../public/deadline-motion');
const { createScene } = require('../public/deadline-scene');
const { createClock } = require('../public/deadline-clock');
const T = require('../public/vendor/three/three.module.min');

test('시계 뒤에서 나타나면 멈추고, 포인터가 떠나면 원래 자세로 돌아간다', () => {
  const m = new DeadlineMotion();
  m.play('enter', 0);
  const frame = t => m.frame('day', t);
  const initial = frame(0);
  const rest = frame(1500);
  assert.ok(initial.pose.bodyY < rest.pose.bodyY - 1);
  assert.equal(rest.moving, false);
  m.point(1, -.4);
  assert.ok(frame(1516).pose.yaw > rest.pose.yaw);
  for (let t = 1550; t < 2250; t += 20) frame(t);
  assert.equal(frame(2250).moving, false);
  assert.ok(frame(2300).pose.clockYaw > rest.pose.clockYaw);
  m.point();
  for (let t = 2320; t < 2950; t += 20) frame(t);
  assert.deepEqual(frame(3000), rest);
});

test('입장 중 클릭은 한 번만 기억하고 공중 회전을 마친 뒤 제자리에 안착한다', () => {
  const m = new DeadlineMotion();
  const frame = t => m.frame('soon', t);
  const rest = frame(0);
  m.play('enter', 0);
  m.play('jump', 40);
  m.play('jump', 90);
  assert.ok(frame(100).pose.bodyY < .5);
  assert.ok(frame(780).pose.stretch < 1);
  m.play('jump', 800);
  const peak = frame(1270).pose;
  assert.ok(peak.bodyY > rest.pose.bodyY + 1);
  assert.ok(Math.abs(peak.yaw - rest.pose.yaw - Math.PI) < .01);
  assert.ok(peak.chime > 0);
  assert.ok(peak.joy);
  assert.deepEqual(frame(2400), rest);
});

test('마감 시각에 따라 시침과 분침을 함께 옮기고, 종이 울려도 시각을 유지한다', () => {
  const clock = createClock(T);
  clock.setTime(0, 0);
  const rotations = clock.root.children.map(o => o.rotation.z);
  clock.setTime(23, 59);
  const changed = clock.root.children.filter((o, i) => o.rotation.z !== rotations[i]);
  assert.equal(changed.length, 2);
  clock.ring(1, .5);
  assert.ok(Math.abs(changed[0].rotation.z + (11 + 59 / 60) * Math.PI / 6) < 1e-8);
  assert.ok(Math.abs(changed[1].rotation.z + 59 * Math.PI / 30) < 1e-8);
});

test('세 단계의 입장·점프와 화면 끝을 바라볼 때 고리와 꼬리까지 카메라 안에 있다', () => {
  const { scene, camera, pose } = createScene();
  const vp = new T.Matrix4(), transform = new T.Matrix4(), p = new T.Vector3();
  for (const level of ['day', 'soon', 'hour']) {
    for (const action of ['enter', 'jump', 'rest']) {
      for (const x of [-1, 1]) for (const y of [-1, 1]) {
        for (const t of action === 'rest' ? [0] : [0, .1, .4, .6, .8, 1.05]) {
          pose(poseAt(level, action, t, { x, y, near: 1 }));
          camera.updateMatrixWorld();
          scene.updateMatrixWorld();
          vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
          scene.traverseVisible(obj => {
            if (!obj.isMesh) return;
            transform.multiplyMatrices(vp, obj.matrixWorld);
            const vertices = obj.geometry.attributes.position;
            for (let i = 0; i < vertices.count; i += 3) {
              p.fromBufferAttribute(vertices, i).applyMatrix4(transform);
              if (!(Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1 && Math.abs(p.z) <= 1)) {
                assert.fail([level, action, t, x, y, obj.geometry.type, p.x, p.y].join(', '));
              }
            }
          });
        }
      }
    }
  }
});

test('기울어진 시계 뒤에서 등장하고 착지하는 동안 얼굴이 다이얼을 뚫지 않는다', () => {
  const { scene, pose } = createScene();
  const clock = scene.getObjectByName('clock'), kongi = scene.getObjectByName('kongi');
  const p = new T.Vector3(), inverse = new T.Matrix4(), transform = new T.Matrix4();
  for (const level of ['day', 'soon', 'hour']) {
    for (const x of [-1, 0, 1]) {
      for (const [action, t] of [['enter', .12], ['enter', .2], ['enter', .32], ['enter', .5], ['jump', .12], ['jump', 1.04]]) {
        pose(poseAt(level, action, t, { x, y: 0, near: Math.abs(x) }));
        scene.updateMatrixWorld();
        inverse.copy(clock.matrixWorld).invert();
        kongi.traverseVisible(obj => {
          if (!obj.isMesh) return;
          transform.multiplyMatrices(inverse, obj.matrixWorld);
          const vertices = obj.geometry.attributes.position;
          for (let i = 0; i < vertices.count; i += 3) {
            p.fromBufferAttribute(vertices, i).applyMatrix4(transform);
            if (p.x * p.x + p.y * p.y < 1 && p.z >= 0) assert.fail([level, x, action, t, p.z].join(', '));
          }
        });
      }
    }
  }
});
