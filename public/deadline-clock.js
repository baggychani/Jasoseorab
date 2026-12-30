// 원점은 다이얼 중심, 앞은 +Z. 종과 망치는 몸통에 고정한 축을 기준으로 흔들린다.
export function createClock(T) {
  const root = new T.Group();
  const enamel = (color, roughness, metalness = 0) => new T.MeshStandardMaterial({ color, roughness, metalness });
  const yellow = enamel(0xffbc19, 0.29, 0.08);
  const orange = enamel(0xf57916, 0.33, 0.08);
  const brass = enamel(0xcb7729, 0.36, 0.3);
  const ink = enamel(0x192342, 0.47);
  const cream = enamel(0xfff6d9, 0.78);

  function mesh(parent, geometry, material, x = 0, y = 0, z = 0) {
    const part = new T.Mesh(geometry, material);
    part.position.set(x, y, z);
    parent.add(part);
    return part;
  }
  function lathe(profile, segments = 32) {
    return new T.LatheGeometry(profile.map(([r, y]) => new T.Vector2(r, y)), segments);
  }

  // 옆에서 보아도 둥글도록 뒤판부터 앞쪽의 말린 가장자리까지 한 번에 돌려 깎는다.
  const shell = lathe([
    [0, -0.29], [0.80, -0.29], [0.884, -0.279], [0.944, -0.25], [0.981, -0.204],
    [1, -0.13], [1, 0.104], [0.986, 0.18], [0.951, 0.239], [0.9, 0.277],
    [0.86, 0.29], [0.825, 0.284], [0.797, 0.255], [0.792, 0.19], [0, 0.19],
  ], 64);
  mesh(root, shell.rotateX(Math.PI / 2), yellow);
  mesh(root, new T.TorusGeometry(0.99, 0.018, 6, 64), orange, 0, 0, -0.135);
  mesh(root, new T.TorusGeometry(0.793, 0.033, 10, 64), ink, 0, 0, 0.226);
  mesh(root, new T.CylinderGeometry(0.78, 0.78, 0.02, 64).rotateX(Math.PI / 2), cream, 0, 0, 0.203);

  // 네 방향을 길게 표시하고 12개 눈금은 메시 하나로 그린다.
  const ticks = Array.from({ length: 12 }, (_, i) => {
    const a = i * Math.PI / 6, major = i % 3 === 0;
    const outer = 0.68, inner = major ? 0.558 : 0.625, r = major ? 0.043 : 0.032;
    const mark = new T.Shape();
    mark.absarc(inner * Math.cos(a), inner * Math.sin(a), r, a + Math.PI / 2, a + 1.5 * Math.PI);
    mark.absarc(outer * Math.cos(a), outer * Math.sin(a), r, a - Math.PI / 2, a + Math.PI / 2);
    mark.closePath();
    return mark;
  });
  mesh(root, new T.ExtrudeGeometry(ticks, { depth: 0.02, bevelEnabled: false, curveSegments: 3 }), ink, 0, 0, 0.212);

  function hand(length, width, z) {
    const stick = new T.CapsuleGeometry(width, length, 4, 12).scale(1, 1, 0.23);
    return mesh(root, stick.translate(0, length / 2, 0), ink, 0, 0, z);
  }
  const short = hand(0.335, 0.067, 0.235), long = hand(0.525, 0.049, 0.267);
  mesh(root, new T.SphereGeometry(0.093, 16, 10), orange, 0, 0, 0.275).scale.z = 0.46;
  function setTime(hours, minutes) {
    // WebGL이 없는 환경에 쓸 원화를 뽑을 때만 바늘을 빼고 렌더링한다.
    short.visible = long.visible = hours !== null;
    short.rotation.z = -(hours % 12 + minutes / 60) * Math.PI / 6;
    long.rotation.z = -minutes * Math.PI / 30;
  }
  setTime(10, 10);

  const leg = new T.CapsuleGeometry(0.094, 0.218, 4, 12);
  const foot = new T.SphereGeometry(1, 16, 8).scale(0.139, 0.058, 0.14);
  const stem = new T.CylinderGeometry(0.046, 0.065, 0.32, 12);
  const cap = lathe([
    [0, 0.181], [0.363, 0.181], [0.383, 0.2], [0.38, 0.247], [0.347, 0.325],
    [0.29, 0.394], [0.21, 0.455], [0.117, 0.487], [0, 0.499],
  ]);
  const lip = new T.TorusGeometry(0.367, 0.027, 8, 32).rotateX(Math.PI / 2);
  const knob = new T.SphereGeometry(0.072, 12, 8);
  const bells = [-1, 1].map(side => {
    mesh(root, leg, brass, side * 0.544, -0.947).rotation.z = side * 0.46;
    mesh(root, foot, ink, side * 0.607, -1.102);
    const bell = new T.Group();
    bell.position.set(side * 0.585, 0.855, 0);
    root.add(bell);
    mesh(bell, stem, ink, 0, 0.05);
    mesh(bell, cap, yellow);
    mesh(bell, lip, orange, 0, 0.179);
    mesh(bell, knob, brass, 0, 0.504);
    return bell;
  });

  // 무음 알림에서 종이 울리는 순간을 나타내는 짧은 두 획.
  const ray = new T.Shape();
  for (const a of [.12, .75]) {
    const x = Math.cos(a), y = Math.sin(a);
    ray.moveTo(.12 * x, .12 * y);
    ray.lineTo(.41 * x - .055 * y, .41 * y + .055 * x);
    ray.lineTo(.41 * x + .055 * y, .41 * y - .055 * x);
    ray.closePath();
  }
  const marks = new T.ShapeGeometry(ray);
  const glow = new T.MeshBasicMaterial({ color: 0xffb320, side: T.DoubleSide });
  const chimes = [-1, 1].map(side => mesh(root, marks, glow, side * 1.06, .97, .14));

  const hammer = new T.Group();
  hammer.position.set(0, 0.965, 0);
  root.add(hammer);
  mesh(hammer, new T.CylinderGeometry(0.034, 0.041, 0.26, 10), brass, 0, 0.13);
  mesh(hammer, new T.CapsuleGeometry(0.068, 0.224, 4, 12).rotateZ(Math.PI / 2), ink, 0, 0.254);
  function ring(amplitude, chime = 0) {
    for (const [i, marks] of chimes.entries()) {
      marks.visible = chime > .01;
      const size = chime * (1 + .15 * amplitude);
      marks.scale.set(i ? size : -size, size, 1);
    }
    const swing = Math.max(-1, Math.min(1, amplitude));
    bells[0].rotation.z = 0.57 - 0.13 * swing;
    bells[1].rotation.z = -0.57 - 0.13 * swing;
    hammer.position.x = 0.164 * swing;
    hammer.rotation.z = -0.37 * swing;
  }
  ring(0);
  return { root, ring, setTime };
}
