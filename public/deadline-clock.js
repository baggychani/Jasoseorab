// 알람시계의 원본 좌표는 다이얼 중심이 (0, 0), 위쪽이 -Y, 정면이 +Z다.
// 색연필 결은 각 판에 한 번 그려 붙이고 방향이 바뀔 때는 투영과 가려지는 면만 바꾼다.
export function handAngles(hour, minute) {
  return [(hour % 12 + minute / 60) * Math.PI / 6, minute * Math.PI / 30];
}

export function createClock(brush) {
  const { sin, cos, PI } = Math;
  const { rng, points, series, path, gesture, fill, stroke, oval, tooth } = brush;
  const ink = '#202538', blue = '#35468a', ochre = '#9f481c', cream = '#fff6d6';
  const arc = (r, from, span, seed = 0) => points(60, t => {
    const a = from + span * t;
    const v = r + .66 * sin(5 * a + seed) + .32 * cos(9 * a + seed);
    return [v * cos(a), v * sin(a)];
  });
  const rim = arc(46, 0, PI * 2), dial = arc(36.6, 0, PI * 2, 1);

  function layer(size, paint) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size * 3;
    const g = canvas.getContext('2d');
    g.setTransform(3, 0, 0, 3, size * 1.5, size * 1.5);
    g.lineCap = g.lineJoin = 'round';
    paint(g);
    return canvas;
  }

  // 누른 곳은 짙고 중간중간 종이가 드러나는 짧은 빗금.
  function crayon(g, shape, radius, base, seed) {
    const random = rng(seed);
    fill(g, shape, base);
    g.save();
    path(g, shape, true);
    g.clip();
    const r = radius;
    for (let i = -2 * r; i < 2 * r; i++) {
      const y = i + random() * 1.8;
      const color = y < 0 ? cream : ochre;
      stroke(g, [[-r, y + r * .83], [random() * 2, y], [r, y - r * .77]],
        color, .65 + 2 * random(), .08 + .5 * random());
    }
    g.restore();
    tooth(g, shape, [-r, -r], [r, -r], [-r, r], 1);
  }

  function face(g) {
    crayon(g, rim, 46, '#ffc630', 174);
    gesture(g, rim, 3.4, ink, 861, 1.18);
    gesture(g, arc(44, -2.82, 1.46), 1.9, cream, 236, .85);
    gesture(g, arc(41.5, .12, 1.61), 1.55, ochre, 356, 1);
    fill(g, dial, '#fff5d7');
    // 표면 안쪽의 얕은 턱과 어긋난 두 번째 선.
    fill(g, arc(34.7, 0, PI * 2, 3).map(([x, y]) => [x + .7, y + 1.2]), '#fffdf0');
    tooth(g, dial, [-36, -36], [36, -36], [-36, 36], .62);
    gesture(g, dial, 2.25, ink, 745, .88);
    gesture(g, arc(34.8, -3.02, 2.2), 1.2, ochre, 475, .65, .58);
    const r = rng(950);
    for (let i = 0; i < 12; i++) {
      const a = i * PI / 6 + (r() - .5) * .04;
      const long = i % 3 === 0;
      const p = k => [k * sin(a), -k * cos(a)];
      gesture(g, [p(long ? 24.5 : 28), p(31 + r())], long ? 3.9 : 2.9, ink, 892 + i, .52);
    }
  }

  function bell(g, side) {
    const cap = series([-17, 3], [-17, -19], [16, -18], [17, 3], [9, 5], [-10, 5], [-17, 3]);
    oval(g, 0, -12.5, 3.8, 3.4, 0, ink);
    crayon(g, cap, 17, '#ffc736', side < 0 ? 491 : 254);
    gesture(g, cap, 2.8, ink, 531 + side, .81);
    gesture(g, [[-16, 1], [-10, .25], [3, .6], [16, .7]], 1.7, ochre, 112, .64);
    gesture(g, [[-12, -2], [-10, -5], [-5, -8]], 1.7, cream, 152, .62);
  }

  function hands(g, h, m) {
    const pointer = (a, length, width, color) => {
      const p = n => [sin(a) * n, -cos(a) * n];
      gesture(g, [p(-4), p(length * .53), p(length)], width, color, 42, .52);
    };
    const [hour, minute] = handAngles(h, m);
    pointer(hour, 17.3, 5.2, ink);
    pointer(minute, 23, 3.6, blue);
    oval(g, 0, 0, 4.9, 4.5, .1, ink);
    oval(g, -.25, .1, 2.6, 2.3, -.4, '#ffac30');
  }

  let front, bells;
  return function drawClock(ctx, { yaw = 0, ring = 0, hour = 0, minute = 0, dark = false }) {
    front ??= layer(104, face);
    bells ??= [-1, 1].map(side => layer(42, g => bell(g, side)));
    const c = cos(yaw), s = sin(yaw), tilt = .12;
    const project = (x, y, z) => [c * x + s * z, y + tilt * (c * z - s * x)];
    const hardware = dark ? '#c0b89d' : ink;
    ctx.save();
    ctx.lineCap = ctx.lineJoin = 'round';

    for (const side of [-1, 1]) {
      const leg = [project(side * 21, 34, 0), project(side * 28, 52, 0)];
      const stem = [project(side * 23, -33, 0), project(side * 32, -49, 0)];
      gesture(ctx, leg, 9, ink, 5, .7);
      gesture(ctx, leg, 4, '#e18229', 6, .72);
      gesture(ctx, stem, 4.9, hardware, 7, .74);
      const [x, y] = project(side * 29, 53, 0);
      oval(ctx, x, y, 7.2, 3.4, side * -.15, ink);
      if (dark) gesture(ctx, [[x - 5, y], [x + 5, y]], 2.6, hardware, 8, .45);
    }
    // 회전한 원통의 옆면. 앞·뒤 타원의 공통 접점에서 보이는 반원끼리 연결한다.
    const start = Math.atan2(-tilt, -s * c) - PI / 2;
    const half = arc(46, start, PI);
    const back = half.map(([x, y]) => project(x, y, -11));
    const edge = half.map(([x, y]) => project(x, y, 11));
    fill(ctx, back.concat(edge.slice().reverse()), '#ec882b');
    for (let i = 3; i < 58; i += 4) {
      stroke(ctx, [back[i], edge[i + 3]], back[i][1] < -20 ? cream : ochre, 1.6, .76);
    }
    gesture(ctx, [edge[0], ...back, edge.at(-1)], 3, ink, 17, .88);
    ctx.save();
    ctx.transform(c, -tilt * s, 0, 1, s * 11, tilt * c * 11);
    ctx.drawImage(front, -52, -52, 104, 104);
    hands(ctx, hour, minute);
    ctx.restore();

    // 종은 양쪽 고정 핀에서 같은 방향으로 떨리고 그 사이의 망치는 반대로 움직인다.
    for (let i = 0; i < 2; i++) {
      const direction = i ? 1 : -1;
      ctx.save();
      ctx.translate(...project(direction * 32, -46, 0));
      ctx.rotate(direction * .55 + .16 * ring);
      ctx.scale(.91 + c * .09, 1);
      ctx.drawImage(bells[i], -21, -24, 42, 42);
      ctx.restore();
    }
    const hammer = 8 * ring;
    gesture(ctx, [project(0, -45, 0), project(hammer, -49, 0)], 3, hardware, 39, .5);
    gesture(ctx, [project(hammer - 5, -49, 0), project(hammer + 5, -49, 0)], 4.6, hardware, 14, .4);
    ctx.restore();
  };
}
