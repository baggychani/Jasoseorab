// 마감 알림의 콩이. 몸에 감긴 흑연 선과 고리, 꼬리까지 모두 같은 공간에서 회전한다.
export function createKongi(T) {
  const root = new T.Group();
  const ink = new T.MeshStandardMaterial({ color: 0x2b2e45, roughness: .65 });
  const ivory = new T.MeshBasicMaterial({ color: 0xfffdea });
  const gold = new T.MeshBasicMaterial({ color: 0xffc244 });
  const sphere = new T.SphereGeometry(1, 40, 28);

  function oval(parent, material, x, y, z, w, h, d) {
    const mesh = new T.Mesh(sphere, material);
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    parent.add(mesh);
    return mesh;
  }

  function thread(parent, material, r, points) {
    const curve = new T.CatmullRomCurve3(points.map(p => new T.Vector3(...p)));
    const mesh = new T.Mesh(new T.TubeGeometry(curve, 32, r, 7), material);
    parent.add(mesh);
    return mesh;
  }

  oval(root, new T.MeshStandardMaterial({ color: 0x282b40, roughness: .92 }), 0, 0, 0, 1, 1, 1);
  root.add(graphite(T));

  // 같은 위치에 뿌리를 고정하고 끝의 고리만 뒤늦게 휘게 한다.
  const curl = thread(root, ink, .032, [[0, 0, 0], [.1, .18, .11], [.27, .2, .16], [.31, .1, .17],
    [.21, .06, .18], [.04, .21, .13], [-.16, .29, .07], [-.33, .23, .1]]);
  curl.position.set(.03, .95, -.04);
  const tail = thread(root, ink, .036, [[0, 0, 0], [-.36, -.18, -.09], [-.75, -.04, .05],
    [-.83, .22, .14], [-.67, .3, .2], [-.58, .16, .22], [-.75, .02, .22], [-1, .12, .19], [-1.11, .32, .17]]);
  tail.position.set(-.61, -.59, -.02);
  tail.scale.set(.79, .93, 1);

  const face = new T.Group();
  root.add(face);
  const eyes = [], smiles = [];
  for (const side of [-1, 1]) {
    const pivot = new T.Group();
    pivot.rotation.y = side * .315;
    face.add(pivot);
    eyes.push(oval(pivot, ivory, 0, .05, 1.036, .1, .21, .065));
    const smile = thread(pivot, ivory, .036, [[-.108, .018, 1.043], [-.06, .078, 1.05],
      [0, .096, 1.05], [.06, .078, 1.05], [.108, .018, 1.043]]);
    smiles.push(smile);
    for (let i = -1; i <= 1; i++) {
      const mark = new T.Group();
      mark.rotation.y = side * .575 + i * .081;
      face.add(mark);
      oval(mark, gold, 0, -.154, 1.03, .023, .076, .021).rotation.z = -.45;
    }
  }
  const mouth = thread(face, ivory, .036, [[-.095, -.115, 1.045], [-.065, -.171, 1.043],
    [0, -.19, 1.043], [.065, -.171, 1.043], [.095, -.115, 1.045]]);
  const o = oval(face, ivory, 0, -.13, 1.044, .065, .084, .032);
  const paws = [-1, 1].map(side => oval(root, ink, side * .59, -.58, .62, .177, .135, .158));

  function pose({ glance, lookUp, blink, joy, surprise, sway, tuck }) {
    face.rotation.set(-lookUp, glance, 0);
    curl.rotation.z = sway;
    tail.rotation.y = -.16 + .38 * sway;
    tail.rotation.z = -.12 + .6 * sway;
    for (let i = 0; i < 2; i++) {
      const eye = eyes[i];
      eye.visible = !joy;
      smiles[i].visible = joy;
      eye.scale.x = surprise ? .136 : .1;
      eye.scale.y = (surprise ? .233 : .21) * (1 - .88 * blink);
      paws[i].position.y = -.58 + .16 * tuck;
      paws[i].rotation.z = (i ? 1 : -1) * (.37 - .8 * tuck);
    }
    o.visible = surprise;
    mouth.visible = !surprise;
  }
  return { root, pose };
}

// 서로 다른 축에 살짝 어긋나게 감은 연필선. 가느다란 선 수십 개를 한 번에 그린다.
function graphite(T) {
  let seed = 731;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const positions = [], normals = [], colors = [], indices = [];
  const palette = [0x4c566e, 0x393e56, 0x232738, 0x151b30, 0x343952, 0x5a6379].map(c => new T.Color(c));
  const turn = Math.PI * 2;
  for (let j = 0; j < 62; j++) {
    const orientation = new T.Euler(rand() * turn, rand() * turn, rand() * turn);
    const phase = rand() * turn;
    const offset = j < 36 ? rand() - .5 : 0;
    const center = j % 9 === 0 ? 1.021 : 1.005;
    const points = Array.from({ length: 42 }, (_, i) => {
      const t = turn * i / 42;
      const z = offset + .087 * Math.cos(3 * t + phase) + .026 * Math.sin(7 * t);
      return new T.Vector3(Math.cos(t), Math.sin(t), z)
        .normalize().multiplyScalar(center + rand() * .012).applyEuler(orientation);
    });
    const curve = new T.CatmullRomCurve3(points, true);
    const tube = new T.TubeGeometry(curve, 62, .012 + rand() * .013, 5, true);
    const start = positions.length / 3;
    const c = palette[j % palette.length];
    positions.push(...tube.attributes.position.array);
    normals.push(...tube.attributes.normal.array);
    for (let i = 0; i < tube.attributes.position.count; i++) colors.push(c.r, c.g, c.b);
    for (const k of tube.index.array) indices.push(start + k);
    tube.dispose();
  }
  const geometry = new T.BufferGeometry();
  for (const [attribute, data] of [['position', positions], ['normal', normals], ['color', colors]]) {
    geometry.setAttribute(attribute, new T.Float32BufferAttribute(data, 3));
  }
  geometry.setIndex(indices);
  return new T.Mesh(geometry, new T.MeshStandardMaterial({ vertexColors: true, roughness: .68 }));
}
