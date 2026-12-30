import * as T from './vendor/three/three.module.min.js';
import { createClock } from './deadline-clock.js';
import { createKongi } from './deadline-kongi.js';

// 앱의 다른 효과가 Three.js 색 관리를 꺼 두어도 재질의 sRGB 팔레트는 그대로 읽는다.
export function createScene() {
  const previous = T.ColorManagement.enabled;
  try {
    T.ColorManagement.enabled = true;
    return stage();
  } finally {
    T.ColorManagement.enabled = previous;
  }
}

function stage() {
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(24, 1, .5, 32);
  const clock = createClock(T), kongi = createKongi(T);
  clock.root.name = 'clock';
  kongi.root.name = 'kongi';
  const key = new T.DirectionalLight(0xfff4da, 2.15);
  const rim = new T.DirectionalLight(0xb6cfff, 4.3);
  key.position.set(-4, 5, 5);
  rim.position.set(2, 4, -3);
  scene.add(new T.HemisphereLight(0xfffaff, 0xe7c9ab, 1.58), key, rim, clock.root, kongi.root);

  function pose(p) {
    // 카메라가 점프 높이를 따라 조금씩 물러나 발밑은 화면에 남긴다.
    const target = .68 + p.zoom * 2;
    camera.position.set(0, target + 1.66, 9.98 * (1 + p.zoom));
    camera.lookAt(0, target, 0);
    clock.root.position.set(p.clockX, .56 * Math.abs(p.clockTilt), 0);
    clock.root.rotation.set(-.05, p.clockYaw, p.clockTilt);
    clock.ring(p.ring, p.chime);
    kongi.root.position.set(p.bodyX, p.bodyY, p.bodyZ);
    kongi.root.rotation.set(p.pitch, p.yaw, p.roll, 'ZXY');
    const width = 1 / Math.sqrt(p.stretch);
    kongi.root.scale.set(1.07 * width, .97 * p.stretch, width);
    kongi.pose(p);
  }
  return { scene, camera, pose, setTime: clock.setTime };
}

export function renderStage(canvas, context) {
  const renderer = new T.WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  const { scene, camera, pose, setTime } = createScene();
  renderer.setSize(336, 336, false);
  return {
    draw(p, at) {
      const [hours, minutes] = at ? at.split(':').map(Number) : [null, 0];
      setTime(hours, minutes);
      pose(p);
      renderer.render(scene, camera);
    },
    dispose() {
      const resources = new Set();
      scene.traverse(o => {
        if (o.isMesh) {
          resources.add(o.geometry);
          resources.add(o.material);
        }
      });
      for (const resource of resources) resource.dispose();
      renderer.dispose();
      if (!context.isContextLost()) renderer.forceContextLoss();
    },
  };
}
