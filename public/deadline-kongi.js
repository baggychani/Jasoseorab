// 납작하게 엉킨 낙서. 안쪽은 짧은 흑연선이 포개지고 바깥쪽은 미처 감기지 않은 고리가 삐져나온다.
export function createKongi(brush) {
  const { gesture, series, points, rng, cross, drawFace } = brush;
  const random = rng(1573);
  const { cos, sin, sqrt, PI } = Math;
  const tau = 2 * PI;
  const normalize = v => {
    const length = Math.hypot(...v);
    return v.map(n => n / length);
  };

  // 서로 다른 평면에 놓인 선을 만든다. 앞뒤가 바뀌는 지점에서 끊어 뒷면을 가린다.
  const strands = Array.from({ length: 67 }, (_, i) => {
    const n = normalize([random() - .5, random() - .5, random() - .5]);
    const u = normalize(cross(n, [0, 1, 0]));
    const v = cross(n, u);
    const h = i < 13 ? 0 : random() * 1.72 - .86;
    const phase = random() * tau;
    const radius = sqrt(1 - h * h) * (i < 13 ? 1.04 : .98);
    const positions = points(56, t => {
      const a = t * tau + phase;
      const size = radius * (1 + .042 * sin(3 * a + phase) + .027 * cos(7 * a) + .03 * random());
      return n.map((d, j) => h * d + size * (u[j] * cos(a) + v[j] * sin(a)));
    });
    return { positions, width: i < 13 ? 1.35 + random() : .8 + random() * 2.7 };
  });
  const tones = ['#070b17', '#606c87', '#181c2c', '#919db6', '#343b4a', '#242935', '#131620'];

  // 바닥이 눌리고 한쪽이 살짝 접힌 외곽과 그 위에 얹힌 낙서가 같은 굴곡을 따른다.
  const px = (x, y) => x * (58 + 7 * y) + 4 * y * y - 2 * y;
  const py = (x, y) => 48 * y + 3 * x - 6 * y * y + 4 * x * x * (1 + y) + 1.6 * sin(6 * x);
  const shape = points(94, t => {
    const r = .985 + .027 * sin(t * tau * 9) + .018 * sin(t * tau * 16);
    const x = r * cos(t * tau), y = r * sin(t * tau);
    return [px(x, y), py(x, y)];
  });
  const tuft = series([-8, -41], [-11, -65], [22, -78], [18, -60],
    [12, -42], [-13, -84], [-30, -65]);
  const loose = series([-30, 15], [-64, 47], [-90, 13], [-78, 1],
    [-59, -14], [-56, 32], [-89, 41], [-99, 44], [-97, 30], [-89, 28]);
  const hatch = series([-47, -20], [-39, -35], [-23, -43], [-13, -43]);

  let yaw, pitch;
  function project(look, nod) {
    if (look === yaw && nod === pitch) return;
    yaw = look;
    pitch = nod;
    const cy = cos(yaw), sy = sin(yaw), cx = cos(pitch), sx = sin(pitch);
    for (const strand of strands) {
      const line = new Path2D();
      let open = false;
      for (const [a, b, c] of strand.positions) {
        const d = c * cy - a * sy;
        const z = d * cx - b * sx;
        if (z < -.06) {
          open = false;
          continue;
        }
        const x = a * cy + c * sy, y = b * cx + d * sx;
        const u = px(x, y), v = py(x, y);
        if (open) line.lineTo(u, v);
        else line.moveTo(u, v);
        open = true;
      }
      strand.line = line;
    }
  }

  function shade(ctx, dark) {
    const base = ctx.createRadialGradient(-23, -31, 3, -12, -9, 70);
    base.addColorStop(0, '#73819c');
    base.addColorStop(.48, '#353c50');
    base.addColorStop(1, '#161822');
    brush.fill(ctx, shape, base);
    ctx.save();
    for (const [i, strand] of strands.entries()) {
      ctx.strokeStyle = i < 13 ? (dark ? '#b6bfd9' : '#222432') : tones[i % tones.length];
      ctx.lineWidth = strand.width;
      ctx.globalAlpha = i < 13 ? .92 : .68;
      ctx.stroke(strand.line);
    }
    ctx.restore();
    const shadow = ctx.createLinearGradient(-16, -53, 16, 40);
    shadow.addColorStop(0, '#c0d0f866');
    shadow.addColorStop(.4, '#45577908');
    shadow.addColorStop(1, '#080b19ad');
    brush.fill(ctx, shape, shadow);
    const face = ctx.createRadialGradient(34 * yaw, 5 + 25 * pitch, 2, 29 * yaw, 8 + 22 * pitch, 41);
    face.addColorStop(0, '#1d2031ed');
    face.addColorStop(.7, '#1b1e2b87');
    face.addColorStop(1, '#14172800');
    brush.fill(ctx, shape, face);
    brush.tooth(ctx, shape, [-68, -60], [67, -60], [-68, 58], 1.13);
    gesture(ctx, hatch, 1.75, '#d8e2f4', 71, 1, .8);
    gesture(ctx, [[-44, -14], [-34, -28], [-23, -34]], 1.4, '#cedaf8', 43, 1.45, .7);
  }

  return function draw(ctx, p, dark) {
    const ink = dark ? '#c3cce0' : '#222535';
    ctx.save();
    ctx.translate(p.bodyX, p.bodyY);
    // 꼬리 선은 몸 아래에서 풀려 나와 끝으로 갈수록 크게 흔들린다.
    ctx.save();
    const side = p.clockX < 0 ? -1 : 1;
    ctx.scale(side * .88, 1);
    ctx.rotate(p.tail * .25);
    gesture(ctx, loose, 3.1, ink, 9, .91);
    gesture(ctx, loose.slice(11, 54), 1.2, '#68718c', 11, 1.34);
    ctx.restore();
    ctx.rotate(p.lean);
    ctx.scale(1 / sqrt(p.scale), p.scale);
    ctx.save();
    ctx.translate(-8, -41);
    ctx.rotate(p.bend);
    ctx.translate(8, 41);
    gesture(ctx, tuft, 3.35, ink, 23, .97);
    gesture(ctx, tuft.slice(5, 36), 1.24, '#8994ae', 42, 1.24);
    ctx.restore();
    project(p.look, p.nod);
    shade(ctx, dark);
    // 눈과 볼, 입은 홈과 같은 펜으로 그리되 고개 방향과 놀란 표정은 시계 동작을 따른다.
    ctx.scale(1, 1 / sqrt(p.scale));
    drawFace(ctx, p.look, .7 * p.nod, p);
    ctx.restore();
  };
}
