// 콩이의 시선, 시계의 두께, 낙서 선의 깊이를 같은 포인터로 제어한다. 시간 단위는 초.
export const duration = { enter: 1.32, hush: 1.91, rest: 0 };
const clamp = t => Math.max(0, Math.min(1, t));
function ease(t) {
  const u = clamp(t);
  return u * u * (3 - 2 * u);
}

export function poseAt(level, action, time, { x = 0, y = 0, near = 0 } = {}) {
  const day = level === 'day', hour = level === 'hour';
  const enter = action === 'enter', hush = action === 'hush';
  const t = Math.max(0, time);
  const rise = (a, b) => ease((t - a) / (b - a));
  const pulse = (a, b) => Math.sin(Math.PI * clamp((t - a) / (b - a)));
  // 머리를 내밀다 멈칫한다. 종이 울리면 몸을 낮춰 두 종을 누르고 한쪽 눈부터 조심스럽게 뜬다.
  const hide = enter ? 1 - rise(.07, .66) : 0;
  const down = hush ? rise(.23, .54) - rise(1, 1.54) : 0;
  const surprise = hush ? pulse(0, .39) : enter ? pulse(.29, .87) : 0;
  const relief = hush ? pulse(1.22, 1.86) : 0;
  const ring = hush ? 1 - rise(.14, .57) : enter && !day ? pulse(.05, .71) * (hour ? 1 : .47) : 0;
  const tap = ring ? ring * Math.sin(t * 45) : 0;
  const peek = hush ? pulse(.77, 1.22) : 0;
  const blink = hush ? rise(.32, .47) - rise(1.05, 1.3) : enter ? pulse(.82, .96) : 0;
  const side = day ? -1 : hour ? 0 : 1;
  const lean = (day ? -.18 : hour ? .04 : .18) * (1 - down);
  const scale = (day ? .9 : hour ? .985 : .95) + .02 * near + .025 * surprise - .25 * down;
  return {
    bodyX: 18 * side * (1 - .67 * down) + 5 * x,
    bodyY: 7 - 46 * scale + 42 * hide - 1.5 * surprise - 3 * down,
    scale,
    lean: lean + .1 * x + .13 * relief - .06 * surprise,
    look: (-.24 * side + .54 * x) * (1 - .68 * down) - .15 * peek,
    nod: (.1 + .32 * y) * (1 - .75 * down) - .08 * down - .18 * surprise + .12 * hide,
    blink, peek, laugh: relief, alarm: Math.max(surprise, hour ? .79 * (1 - down - relief) : 0),
    bend: -.35 * x + (hush ? .7 * pulse(.36, .76) - .34 * pulse(1.1, 1.68) : .4 * hide) + .23 * tap,
    tail: .8 * surprise + .6 * down - .35 * relief - .22 * y,
    clockX: hour ? 0 : -9 * side,
    clockYaw: -.24 * side + .21 * x,
    clockTilt: .045 * tap - .032 * side * down,
    ring: tap,
    chime: ring,
    hide,
    down,
  };
}

export class DeadlineMotion {
  action = 'rest';
  start = 0;
  last = 0;
  queued = false;
  target = { x: 0, y: 0, near: 0 };
  pointer = { ...this.target };

  play(action, now) {
    if (action === 'hush' && this.action === 'enter' && now - this.start < 660) {
      this.queued = true;
      return;
    }
    if (action === 'hush' && this.action === 'hush' && now - this.start < 1000 * duration.hush) return;
    this.queued = false;
    this.action = action;
    this.start = now;
  }

  point(x, y) {
    this.target = x === undefined ? { x: 0, y: 0, near: 0 }
      : { x: clamp((x + 1) / 2) * 2 - 1, y: clamp((y + 1) / 2) * 2 - 1, near: 1 };
  }

  frame(level, now) {
    if (this.queued && now - this.start >= 660) this.play('hush', this.start + 660);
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
