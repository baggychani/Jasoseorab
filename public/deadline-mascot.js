import { DeadlineMotion, poseAt } from './deadline-motion.js';

const reduce = matchMedia('(prefers-reduced-motion: reduce)');

class DeadlineKongi extends HTMLElement {
  static observedAttributes = ['urgency', 'at'];
  #motion = new DeadlineMotion();
  #paint;
  #events;
  #frame;
  #visible = false;
  #loading = false;
  #observer = new IntersectionObserver(([entry]) => {
    this.#visible = entry.isIntersecting;
    this.#refresh();
  });
  #theme = new MutationObserver(() => this.#request());

  connectedCallback() {
    this.#events = new AbortController();
    const options = { signal: this.#events.signal };
    const button = this.closest('button');
    button.addEventListener('click', this.#press, options);
    button.addEventListener('pointerenter', this.#follow, options);
    button.addEventListener('pointermove', this.#follow, options);
    button.addEventListener('pointerleave', this.#leave, options);
    button.addEventListener('pointercancel', this.#leave, options);
    document.addEventListener('visibilitychange', this.#refresh, options);
    reduce.addEventListener('change', this.#refresh, options);
    this.#theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    this.#observer.observe(this);
  }

  disconnectedCallback() {
    this.#observer.disconnect();
    this.#theme.disconnect();
    this.#visible = false;
    this.#events.abort();
    cancelAnimationFrame(this.#frame);
    this.#frame = null;
    this.#paint = null;
    this.replaceChildren();
  }

  get #level() { return this.getAttribute('urgency') || 'day'; }
  get #active() { return this.isConnected && this.#visible && !document.hidden; }

  attributeChangedCallback(name, oldValue, value) {
    if (value === oldValue) return;
    this.removeAttribute('happy');
    if (name === 'urgency' && this.#paint && this.#active && !reduce.matches) {
      this.#motion.play('enter', performance.now());
    }
    this.#request();
  }

  async #load() {
    this.#loading = true;
    try {
      const { renderStage } = await import('./deadline-scene.js');
      if (!this.#active) return;
      const canvas = document.createElement('canvas');
      this.#paint = renderStage(canvas);
      this.replaceChildren(canvas);
      if (!reduce.matches && this.#motion.action !== 'hush') this.#motion.play('enter', performance.now());
      this.#request();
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
    if (this.#paint) this.#request();
    else if (!this.#loading) this.#load();
  };

  #follow = e => {
    if (reduce.matches || e.pointerType === 'touch' || !this.#paint) return;
    const box = this.getBoundingClientRect();
    this.#motion.point(2 * (e.clientX - box.left) / box.width - 1, 2 * (e.clientY - box.top) / box.height - 1);
    this.#request();
  };

  #leave = () => {
    if (reduce.matches || !this.#paint) return;
    this.#motion.point();
    this.#request();
  };

  #press = () => {
    if (reduce.matches) this.toggleAttribute('happy');
    else this.#motion.play('hush', performance.now());
    this.#request();
  };

  #request() {
    if (this.#active && this.#paint && !this.#frame) this.#frame = requestAnimationFrame(this.#draw);
  }

  #draw = now => {
    this.#frame = null;
    if (!this.#active || !this.#paint) return;
    const { pose, moving } = reduce.matches
      ? { pose: poseAt(this.#level, 'rest', 0) }
      : this.#motion.frame(this.#level, now);
    if (reduce.matches && this.hasAttribute('happy')) {
      pose.laugh = 1;
      pose.alarm = 0;
    }
    this.#paint(pose, this.getAttribute('at') || '23:59', document.documentElement.dataset.theme === 'dark');
    if (moving) this.#request();
  };
}

customElements.define('deadline-kongi', DeadlineKongi);
