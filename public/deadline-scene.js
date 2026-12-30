import { kongiBrush as brush } from './kongi-character.js';
import { createClock } from './deadline-clock.js';
import { createKongi } from './deadline-kongi.js';

// 기울어진 머리카락 위에 여백을 두고, 바닥은 그림자 아래까지 포함한다.
const size = 242, top = 125;

export function renderStage(canvas) {
  const ctx = canvas.getContext('2d');
  const clock = createClock(brush);
  const kongi = createKongi(brush);
  const { gesture, oval, series } = brush;
  canvas.width = canvas.height = 320;
  const scale = canvas.width / size;

  // 시계 테두리에 늘어진 짧은 낙서 고리. 종을 누를 때 양옆으로 벌어진다.
  const loop = series([-8, -2], [-12, 10], [11, 11], [8, -2], [7, -8], [-4, -6], [-8, -2]);
  function hold(side, p) {
    ctx.save();
    const spread = p.down * 16;
    ctx.translate(side * (17 + spread) + Math.sin(p.clockYaw) * 8, -46 - .62 * spread);
    ctx.rotate(side * (.26 + p.down * .28));
    const width = (1 - p.hide) * (1 + .09 * p.down);
    ctx.scale(width, width);
    brush.fill(ctx, loop, '#2b2e3d');
    gesture(ctx, loop, 2.6, '#191b29', 98, .82);
    gesture(ctx, [[-6, 0], [-4, -3], [3, -3], [7, 0]], 1.65, '#98a1bc', 213, .9);
    gesture(ctx, [[-6, 3], [0, -2], [2, 3], [4, -1]], 1.27, '#565e76', 39, 1);
    ctx.restore();
  }

  function marks(side, p, dark) {
    if (p.chime < .04) return;
    ctx.save();
    ctx.translate(side * 55, -43);
    ctx.scale(p.chime * side, p.chime);
    ctx.rotate(.06 * p.ring);
    const color = dark ? '#ffda7a' : '#ad5d19';
    for (const k of [-1, 0, 1]) {
      gesture(ctx, [[4, k * 6], [k ? 14 : 21, k * 13]], 3.8, color, k + 75, .8);
    }
    ctx.restore();
  }

  return function draw(p, at, dark) {
    const [hour, minute] = at.split(':').map(Number);
    ctx.setTransform(scale, 0, 0, scale, canvas.width / 2, top * scale);
    ctx.clearRect(-size / 2, -top, size, size);
    ctx.lineCap = ctx.lineJoin = 'round';
    for (let i = 0; i < 8; i++) {
      oval(ctx, p.clockX, 103, 58 - i * 5, 8.5 - i * .82, 0, '#393045', .065);
    }
    kongi(ctx, p, dark);
    ctx.save();
    ctx.translate(p.clockX, 49 - Math.abs(p.clockTilt) * 23);
    ctx.rotate(p.clockTilt);
    clock(ctx, { yaw: p.clockYaw, ring: p.ring, hour, minute, dark });
    for (const side of [-1, 1]) {
      if (p.hide < .97) hold(side, p);
      marks(side, p, dark);
    }
    ctx.restore();
  };
}
