'use strict';

// node dev/render-deadline.js — WebGL이 꺼져 있을 때도 같은 콩이 모델을 쓴다.
// 제작할 때만 playwright-core와 Chromium이 필요하다.
const { chromium } = require('playwright-core');
const fs = require('node:fs/promises');
const path = require('node:path');

async function render() {
  const dir = path.resolve(__dirname, '../public');
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH, args: ['--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => {
      const file = new URL(route.request().url()).pathname.slice(1);
      if (!file) return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' });
      if (!/^(deadline-[a-z]+|vendor\/three\/three\.(core|module)\.min)\.js$/.test(file)) return route.abort();
      return route.fulfill({ contentType: 'text/javascript', path: path.join(dir, file) });
    });
    await page.goto('http://localhost/');
    const data = await page.evaluate(async () => {
      const { renderStage } = await import('/deadline-scene.js');
      const { poseAt } = await import('/deadline-motion.js');
      const frame = document.createElement('canvas');
      const stage = renderStage(frame, frame.getContext('webgl2', { alpha: true, antialias: true }));
      const strip = document.createElement('canvas');
      const side = 256;
      strip.width = side * 3;
      strip.height = side * 2;
      const ctx = strip.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      for (const [i, level] of ['day', 'soon', 'hour'].entries()) {
        const pose = poseAt(level, 'rest', 0);
        for (const row of [0, 1]) {
          stage.draw({ ...pose, joy: !!row, surprise: !row && pose.surprise }, null);
          ctx.drawImage(frame, i * side, row * side, side, side);
        }
      }
      stage.dispose();
      return strip.toDataURL().split(',')[1];
    });
    await fs.writeFile(path.join(dir, 'deadline-poses.png'), Buffer.from(data, 'base64'));
  } finally {
    await browser.close();
  }
}

render().catch(error => { console.error(error); process.exitCode = 1; });
