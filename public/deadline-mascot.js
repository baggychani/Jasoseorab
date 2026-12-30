import { DeadlineMotion, poseAt } from './deadline-motion.js';

const reduce = matchMedia('(prefers-reduced-motion: reduce)');

// 알림이 열리고 화면에 보일 때만 Three.js와 모델을 불러온다.
class DeadlineKongi extends HTMLElement {
  static observedAttributes = ['urgency', 'at'];
  #motion = new DeadlineMotion();
  #stage;
  #button;
  #frame;
  #visible = false;
  #loading = false;
  #observer = new IntersectionObserver(([entry]) => {
    this.#visible = entry.isIntersecting;
    this.#refresh();
  });

  connectedCallback() {
    this.#button = this.closest('button');
    this.#button.addEventListener('click', this.#jump);
    this.#button.addEventListener('pointerenter', this.#follow);
    this.#button.addEventListener('pointermove', this.#follow);
    this.#button.addEventListener('pointerleave', this.#leave);
    this.#button.addEventListener('pointercancel', this.#leave);
    document.addEventListener('visibilitychange', this.#refresh);
    reduce.addEventListener('change', this.#refresh);
    this.#observer.observe(this);
  }

  disconnectedCallback() {
    this.#observer.disconnect();
    this.#visible = false;
    this.#button.removeEventListener('click', this.#jump);
    this.#button.removeEventListener('pointerenter', this.#follow);
    this.#button.removeEventListener('pointermove', this.#follow);
    this.#button.removeEventListener('pointerleave', this.#leave);
    this.#button.removeEventListener('pointercancel', this.#leave);
    document.removeEventListener('visibilitychange', this.#refresh);
    reduce.removeEventListener('change', this.#refresh);
    this.#dispose();
  }

  #dispose() {
    cancelAnimationFrame(this.#frame);
    this.#frame = null;
    this.firstChild?.removeEventListener('webglcontextlost', this.#fallback);
    this.#stage?.dispose();
    this.#stage = null;
    this.replaceChildren();
  }

  get #level() { return this.getAttribute('urgency') || 'day'; }
  get #active() { return this.isConnected && this.#visible && !document.hidden; }

  attributeChangedCallback(name, oldValue, value) {
    if (value === oldValue) return;
    this.removeAttribute('happy');
    if (name === 'at') {
      const [h, m] = (value || '23:59').split(':').map(Number);
      this.style.setProperty('--hour', (30 * h + m / 2) + 'deg');
      this.style.setProperty('--minute', (6 * m) + 'deg');
    }
    if (name === 'urgency' && this.#stage && this.#active && !reduce.matches) {
      this.#motion.play('enter', performance.now());
    }
    this.#request();
  }

  #fallback = () => {
    this.#dispose();
    this.style.removeProperty('--shadow-x');
    this.setAttribute('still', '');
  };

  async #load() {
    this.#loading = true;
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power' });
      if (!gl) return this.#fallback();
      const { renderStage } = await import('./deadline-scene.js');
      if (!this.isConnected) {
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return;
      }
      this.#stage = renderStage(canvas, gl);
      this.replaceChildren(canvas);
      canvas.addEventListener('webglcontextlost', this.#fallback);
      if (!reduce.matches && this.#active && this.#motion.action !== 'jump') this.#motion.play('enter', performance.now());
      this.#request();
    } catch (error) {
      console.warn('마감 알림의 3D 장면을 불러오지 못했습니다.', error);
      this.#fallback();
    } finally {
      this.#loading = false;
    }
  }

  #refresh = () => {
    if (!this.#active || reduce.matches) {
      cancelAnimationFrame(this.#frame);
      this.#frame = null;
      this.#motion = new DeadlineMotion();
    }
    if (!this.#active) return;
    if (this.#stage) this.#request();
    else if (!this.#loading && !this.hasAttribute('still')) this.#load();
  };

  #follow = e => {
    if (reduce.matches || e.pointerType === 'touch' || !this.#stage) return;
    const box = this.getBoundingClientRect();
    this.#motion.point(2 * (e.clientX - box.left) / box.width - 1, 2 * (e.clientY - box.top) / box.height - 1);
    this.#request();
  };

  #leave = () => {
    if (reduce.matches || !this.#stage) return;
    this.#motion.point();
    this.#request();
  };

  #jump = () => {
    if (reduce.matches || this.hasAttribute('still')) this.toggleAttribute('happy');
    else this.#motion.play('jump', performance.now());
    this.#request();
  };

  #request() {
    if (this.#active && this.#stage && !this.#frame) this.#frame = requestAnimationFrame(this.#draw);
  }

  #draw = now => {
    this.#frame = null;
    if (!this.#active || !this.#stage) return;
    const { pose, moving } = reduce.matches
      ? { pose: poseAt(this.#level, 'rest', 0) }
      : this.#motion.frame(this.#level, now);
    if (reduce.matches && this.hasAttribute('happy')) {
      pose.joy = true;
      pose.surprise = false;
    }
    const shadowX = (50 + pose.clockX * 22) + '%';
    if (this.style.getPropertyValue('--shadow-x') !== shadowX) this.style.setProperty('--shadow-x', shadowX);
    try {
      this.#stage.draw(pose, this.getAttribute('at') || '23:59');
      if (moving) this.#request();
    } catch (error) {
      console.warn('마감 알림을 정지 그림으로 전환합니다.', error);
      this.#fallback();
    }
  };
}

customElements.define('deadline-kongi', DeadlineKongi);
