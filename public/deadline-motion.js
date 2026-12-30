// 시계의 종과 콩이는 서로 다른 박자로 반응한다. 시간 단위는 초, 무대 단위는 시계 반지름.
export const duration = { enter: 1.45, jump: 1.55, rest: 0 };
const clamp = t => Math.max(0, Math.min(1, t));
function ease(t) {
  const u = clamp(t);
  return u * u * (3 - 2 * u);
}

export function poseAt(level, action, time, { x = 0, y = 0, near = 0 } = {}) {
  const day = level === 'day', hour = level === 'hour';
  const jump = action === 'jump', enter = action === 'enter';
  const t = Math.max(0, time);
  const p = clamp((t - .21) / .76);
  const flight = jump ? 4 * p * (1 - p) : 0;
  const duck = jump ? Math.sin(Math.PI * clamp(t / .21)) : 0;
  const out = !enter ? 1 : ease((t - .08) / .58);
  const hidden = 1 - out;
  const settle = (start, rate) => {
    const u = Math.max(0, t - start);
    return Math.sin(u * rate) * Math.exp(-u * 8) * clamp((duration[action] - t) * 4);
  };
  const landing = jump ? settle(.97, 21) : enter ? settle(.52, 16) : 0;
  const rattle = jump || (enter && !day);
  const ring = rattle ? Math.sin(t * 48) * (1 - ease((t - .22) / .63)) * (jump || hour ? 1 : .48) : 0;
  const blink = jump ? duck : enter ? Math.sin(Math.PI * clamp((t - .83) / .14)) : 0;
  const spin = jump ? ease((p - .04) / .92) * Math.PI * 2 : 0;
  const follow = 1 - Math.max(hidden, flight);
  const tilt = (day ? .31 : hour ? -.09 : -.31) * follow;
  // 24시간에는 옆으로 빼꼼, 6시간에는 반대편에서 종을 보고, 마지막 한 시간은 두 종 사이에서 눈을 크게 뜬다.
  const offset = day ? -.57 : hour ? 0 : .72;
  const height = day ? 1.38 : hour ? 1.68 : 1.45;
  const bodyY = height + .16 * near - 1.46 * hidden + (2.63 - height) * flight - .28 * duck - .23 * landing;
  const compression = .14 * duck + .19 * landing - .055 * flight;
  return {
    bodyX: offset * follow + .13 * x,
    bodyY,
    // 기울어진 시계의 앞면을 뚫지 않게 뒤에서 올라온 다음 몸을 앞으로 내민다.
    bodyZ: -1.27 - 1.25 * hidden + 1.03 * flight * flight - .22 * duck,
    yaw: spin + .44 * x - offset * .15 + hidden * .67,
    roll: tilt - .11 * x + .12 * landing + .23 * flight,
    pitch: -.18 + .2 * y + (hour ? .11 : .012) * follow + .15 * duck,
    stretch: 1 - compression,
    glance: .17 * x - .09 * offset,
    lookUp: -.12 * y,
    joy: jump && t > .25 && t < 1.24,
    surprise: (hour && !jump) || (enter && t > .2 && t < .74),
    sway: .56 * landing + .14 * ring - .25 * x - .34 * flight,
    tuck: flight + .7 * duck,
    blink,
    clockX: day ? .43 : -.53 * offset,
    clockYaw: offset * .55 + .32 * x + .27 * hidden,
    clockTilt: .074 * ring + .075 * landing,
    ring,
    chime: rattle ? Math.sin(Math.PI * clamp((t - .04) / .78)) : 0,
    zoom: Math.max(0, bodyY - 1.22) * .245,
  };
}

// 포인터가 정지하면 마지막 자세를 그리고 프레임 예약을 끝낸다.
export class DeadlineMotion {
  action = 'rest';
  queued = false;
  start = 0;
  last = 0;
  target = { x: 0, y: 0, near: 0 };
  pointer = { ...this.target };

  play(action, now) {
    // 입장 직후 누르면 몸을 내밀 때까지 한 번만 기억한다.
    if (action === 'jump' && this.action === 'enter' && now - this.start < 680) {
      this.queued = true;
      return;
    }
    if (action === 'jump' && this.action === 'jump' && now - this.start < 1000 * duration.jump) return;
    this.queued = false;
    this.action = action;
    this.start = now;
  }

  point(x, y) {
    this.target = x === undefined ? { x: 0, y: 0, near: 0 }
      : { x: clamp((x + 1) / 2) * 2 - 1, y: clamp((y + 1) / 2) * 2 - 1, near: 1 };
  }

  frame(level, now) {
    if (this.queued && now - this.start >= 680) this.play('jump', this.start + 680);
    const elapsed = (now - this.start) / 1000;
    if (elapsed >= duration[this.action]) this.action = 'rest';
    let moving = this.action !== 'rest';
    const rate = 1 - Math.exp(-Math.min(48, Math.max(0, now - this.last)) / 78);
    this.last = now;
    for (const key of ['x', 'y', 'near']) {
      const delta = this.target[key] - this.pointer[key];
      if (Math.abs(delta) < .002) this.pointer[key] = this.target[key];
      else {
        this.pointer[key] += delta * rate;
        moving = true;
      }
    }
    return { pose: poseAt(level, this.action, elapsed, this.pointer), moving };
  }
}
