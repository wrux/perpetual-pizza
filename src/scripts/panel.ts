import silly from './silly.json';
import { defaultConfig, type PizzaConfig, type PizzaController } from './pizza';

/** Cycle length that the speed slider shows as 1×. */
const BASE_CYCLE_SECONDS = 7;
const IDLE_MS = 3000;

type Primitive = number | string | boolean;

/* ------------------------------------------------------------------ */
/* Controls <-> config                                                 */
/* ------------------------------------------------------------------ */

/** Every control names the setting it edits in `data-key`, as a path into the config. */
const controls = () => Array.from(document.querySelectorAll<HTMLInputElement>('[data-key]'));

/* Keys that map onto config fields with a nicer scale for humans. */
const virtual: Record<string, { get(c: PizzaConfig): number; set(v: number): Partial<PizzaConfig> }> = {
  speed: {
    get: (c) => BASE_CYCLE_SECONDS / c.cycleSeconds,
    set: (v) => ({ cycleSeconds: BASE_CYCLE_SECONDS / Math.max(v, 0.05) }),
  },
};

/** The value a key has in a config. */
const read = (config: PizzaConfig, key: string): Primitive =>
  virtual[key]
    ? virtual[key].get(config)
    : (key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], config) as Primitive);

/** The change to a config that gives a key a value. */
function patchFor(key: string, value: Primitive): Partial<PizzaConfig> {
  if (virtual[key]) return virtual[key].set(Number(value));
  const [head, tail] = key.split('.');
  return { [head]: tail ? { [tail]: value } : value } as Partial<PizzaConfig>;
}

const formatters: Record<string, (v: Primitive) => string> = {
  speed: (v) => `${Number(v).toFixed(2)}×`,
  spinTurns: (v) => `${Number(v).toFixed(2)} turns`,
  elevation: (v) => `${v}°`,
  fov: (v) => `${v}°`,
};

/* ------------------------------------------------------------------ */
/* Config <-> URL                                                      */
/* ------------------------------------------------------------------ */

/** A key's name in the URL: the last part of its path, so `toppings.olive` is just `olive`. */
const param = (key: string) => key.split('.').pop()!;

/**
 * Options encoded in the page's URL. Each control accepts what it could have
 * been set to by hand: a slider any number within its range, a choice only one
 * of its values.
 */
export function optionsFromUrl(): Partial<PizzaConfig> {
  const params = new URLSearchParams(location.search);
  const out: Partial<PizzaConfig> = {};
  for (const el of controls()) {
    const key = el.dataset.key!;
    const raw = params.get(param(key));
    const number = Number(raw);
    if (raw === null || (el.type === 'radio' ? raw !== el.value : Number.isNaN(number))) continue;
    const value = el.type === 'radio' ? (Number.isNaN(number) ? raw : number) : Math.min(Math.max(number, Number(el.min)), Number(el.max));
    const { toppings, ...rest } = patchFor(key, value);
    Object.assign(out, rest, toppings && { toppings: { ...out.toppings, ...toppings } });
  }
  return out;
}

/** The page's address with every setting that isn't at its default. */
function urlFor(config: PizzaConfig): string {
  const params = new URLSearchParams();
  for (const key of new Set(controls().map((el) => el.dataset.key!))) {
    const value = read(config, key);
    if (value !== read(defaultConfig, key)) params.set(param(key), String(typeof value === 'number' ? Number(value.toFixed(2)) : value));
  }
  const qs = params.toString();
  return location.pathname + (qs ? `?${qs}` : '');
}

/* Safari rate-limits history updates, so coalesce slider drags. */
let urlTimer = 0;
function writeUrl(config: PizzaConfig, immediate: boolean) {
  clearTimeout(urlTimer);
  const write = () => history.replaceState(null, '', urlFor(config));
  if (immediate) write();
  else urlTimer = window.setTimeout(write, 200);
}

/** Wire up the controls as soon as the pizza is ready. */
export function initPanel(pizza: PizzaController) {
  const panel = document.getElementById('options');
  if (!panel) return;
  const hud = document.querySelector<HTMLElement>('.hud')!;
  const buttons = Array.from(hud.querySelectorAll<HTMLButtonElement>('[data-tab]'));
  const panes = Array.from(panel.querySelectorAll<HTMLElement>('[data-pane]'));
  const play = document.getElementById('playback')!;
  const notice = document.getElementById('notice')!;
  const badge = document.getElementById('silly-count')!;

  const inputs = controls();
  const outputs = Array.from(panel.querySelectorAll<HTMLOutputElement>('[data-output]'));

  const readKey = (key: string) => read(pizza.config, key);

  /** Tell the slider's track how much of it to fill. */
  const paintTrack = (el: HTMLInputElement) => {
    const min = Number(el.min);
    const max = Number(el.max);
    const pct = ((Number(el.value) - min) / (max - min)) * 100;
    el.style.setProperty('--p', `${pct}%`);
  };

  const showValue = (out: HTMLOutputElement, value: Primitive) => {
    const key = out.dataset.output!;
    out.value = formatters[key] ? formatters[key](value) : String(value);
    out.closest('.topping')?.querySelector('.add')?.setAttribute('aria-pressed', String(Number(value) > 0));
  };

  /** Push the controller's config into the form. */
  function sync() {
    for (const el of inputs) {
      const value = readKey(el.dataset.key!);
      if (el.type === 'radio') el.checked = el.value === String(value);
      else el.value = String(value);
      if (el.type === 'range') paintTrack(el);
    }
    for (const out of outputs) showValue(out, readKey(out.dataset.output!));
    const n = (Object.keys(silly) as (keyof typeof silly)[]).filter(key => pizza.config.toppings[key] > 0).length;
    badge.hidden = !n;
    badge.textContent = String(n);
  }

  function apply(patch: Partial<PizzaConfig>, immediate = false) {
    clearTimeout(bakeTimer);
    if (!patch.toppings && Object.keys(baking).length) patch.toppings = { ...pizza.config.toppings, ...baking };
    baking = {};
    pizza.update(patch);
    writeUrl(pizza.config, immediate);
    sync();
  }

  /*
   * Changing a topping rebuilds the whole pizza, which is far too slow to do
   * on every step of a drag. The number follows the slider straight away and
   * the pizza is rebuilt once the slider has been still for a moment.
   */
  let baking: Partial<PizzaConfig['toppings']> = {};
  let bakeTimer = 0;
  function bake(topping: keyof PizzaConfig['toppings'], count: number) {
    if ((baking[topping] ?? pizza.config.toppings[topping]) === count) return;
    baking[topping] = count;
    clearTimeout(bakeTimer);
    bakeTimer = window.setTimeout(() => apply({ toppings: { ...pizza.config.toppings, ...baking } }), 160);
  }

  for (const el of inputs) {
    const onChange = () => {
      const key = el.dataset.key!;
      let value: Primitive;
      if (el.type === 'range') {
        value = Number(el.value);
        paintTrack(el);
      } else value = Number.isNaN(Number(el.value)) ? el.value : Number(el.value);

      if (key.startsWith('toppings.')) {
        const out = outputs.find((o) => o.dataset.output === key);
        if (out) showValue(out, value);
        bake(param(key) as keyof PizzaConfig['toppings'], Number(value));
      } else apply(patchFor(key, value), el.type === 'radio');
    };
    el.addEventListener('input', onChange);
    el.addEventListener('change', onChange);
  }

  let messageTimer = 0;
  function notify(message: string) {
    clearTimeout(messageTimer);
    notice.textContent = message;
    notice.classList.add('show');
    messageTimer = window.setTimeout(() => notice.classList.remove('show'), 1800);
  }

  type Kind = keyof PizzaConfig['toppings'];
  const current = () => ({ ...pizza.config.toppings, ...baking });
  // The thumbnail toggles the last quantity. A slider still allows precise edits.
  for (const row of panel.querySelectorAll<HTMLElement>('.topping')) {
    const key = param(row.querySelector('input')!.dataset.key!) as Kind;
    let previous = defaultConfig.toppings[key] || 6;
    row.querySelector('.add')!.addEventListener('click', () => {
      const toppings = current();
      if (toppings[key]) previous = toppings[key];
      toppings[key] = toppings[key] ? 0 : previous;
      apply({ toppings });
    });
  }

  const action = (name: string) => hud.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)!;
  action('share').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(location.origin + urlFor({ ...pizza.config, toppings: current() }));
      notify('Pizza link copied');
    } catch {
      notify('Copy the link from your address bar');
    }
  });
  action('reset').addEventListener('click', () => {
    apply({ ...defaultConfig, toppings: { ...defaultConfig.toppings } }, true);
    notify('Pizza reset');
  });

  function mixToppings(group: string, mode: 'clear' | 'shuffle' | 'restore') {
    const toppings = current();
    const keys = (Object.keys(toppings) as Kind[]).filter(key => (key in silly) === (group === 'silly'));
    for (const key of keys) toppings[key] = mode === 'restore' ? defaultConfig.toppings[key] : 0;
    if (mode === 'shuffle') {
      for (let i = 0; i < 4; i++) {
        const [key] = keys.splice(Math.floor(Math.random() * keys.length), 1);
        toppings[key] = 4 + Math.floor(Math.random() * 6);
      }
    }
    apply({ toppings }, true);
  }
  action('shuffle').addEventListener('click', () => mixToppings('silly', 'shuffle'));
  action('restore').addEventListener('click', () => mixToppings('toppings', 'restore'));
  panel.querySelectorAll('[data-clear]').forEach(el =>
    el.addEventListener('click', () => mixToppings(el.getAttribute('data-clear')!, 'clear')));

  let paused = false;
  function togglePlayback() {
    paused = !paused;
    pizza.pause(paused);
    play.classList.toggle('open', paused);
    play.title = paused ? 'Play (Space)' : 'Pause (Space)';
    play.setAttribute('aria-label', paused ? 'Play animation' : 'Pause animation');
    wake();
  }
  play.addEventListener('click', togglePlayback);

  // Use the actual panel dimensions, including the browser's safe-area insets.
  const phone = matchMedia('(max-width: 760px) and (orientation: portrait)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let right = 0, bottom = 0, moving = 0;
  function reframe() {
    const bounds = panel!.getBoundingClientRect();
    const visible = bounds.width > 0;
    const x = visible && !phone.matches ? 1 - bounds.left / innerWidth : 0;
    const y = visible && phone.matches ? (innerHeight - bounds.top - 65) / innerHeight : 0;
    const fromX = right, fromY = bottom;
    const start = performance.now();
    cancelAnimationFrame(moving);
    function step(now: number) {
      const t = reduced.matches ? 1 : Math.min(1, Math.max(0, (now - start) / 260));
      const ease = 1 - (1 - t) ** 3;
      right = fromX + (x - fromX) * ease;
      bottom = fromY + (y - fromY) * ease;
      pizza.frameEditor(right, bottom);
      if (t < 1) moving = requestAnimationFrame(step);
    }
    moving = requestAnimationFrame(step);
  }
  new ResizeObserver(reframe).observe(panel);
  window.addEventListener('resize', reframe);
  document.addEventListener('fullscreenchange', reframe);

  const previews = new Set<string>();
  function loadPreviews(id: string) {
    if (!id || id === 'motion' || previews.has(id)) return;
    previews.add(id);
    const attr = id === 'looks' ? 'data-look-preview' : 'data-topping-preview';
    void pizza.previews(id, (key, url) => {
      hud.querySelector<HTMLElement>(`[${attr}="${key}"]`)?.style.setProperty('--preview', `url(${url})`);
    }).catch(() => previews.delete(id));
  }
  let active = '';
  let last = 'toppings';
  const title = document.getElementById('options-title')!;
  const titles: Record<string, string> = { toppings: 'Toppings', silly: 'Silly toppings', motion: 'Motion & camera', looks: 'Looks' };
  function select(id: string) {
    loadPreviews(id);
    if (id) last = id;
    active = id;
    panel!.hidden = !id;
    title.textContent = titles[id] ?? '';
    for (const b of buttons) b.setAttribute('aria-expanded', String(b.dataset.tab === id));
    for (const pane of panes) pane.hidden = pane.dataset.pane !== id;
    panel!.querySelector('form')!.scrollTop = 0;
    if (id && !reduced.matches) {
      panel!.animate([{ opacity: 0, transform: phone.matches ? 'translateY(12px)' : 'translateX(12px)' }, {}], { duration: 170 });
    }
    wake();
  }
  for (const b of buttons) {
    b.addEventListener('click', () => {
      select(b.dataset.tab === active ? '' : b.dataset.tab!);
      if (active && b.matches(':focus-visible')) action('close').focus({ preventScroll: true });
    });
  }
  function closeEditor() {
    select('');
    buttons.find(b => b.dataset.tab === last)?.focus({ preventScroll: true });
  }
  action('done').addEventListener('click', closeEditor);
  action('close').addEventListener('click', closeEditor);
  // A downward swipe on the header dismisses the phone sheet.
  const header = panel.querySelector('header')!;
  let startY: number | undefined;
  header.addEventListener('pointerdown', e => {
    if (!phone.matches || e.pointerType === 'mouse' || (e.target as Element).closest('button')) return;
    header.setPointerCapture(e.pointerId);
    startY = e.clientY;
  });
  header.addEventListener('pointermove', e => {
    if (startY !== undefined) panel.style.transform = `translateY(${Math.max(0, e.clientY - startY)}px)`;
  });
  header.addEventListener('lostpointercapture', () => {
    if (startY === undefined) return;
    const moved = panel.getBoundingClientRect().top - panel.offsetTop;
    panel.style.transform = '';
    startY = undefined;
    if (moved > 65) select('');
  });
  document.addEventListener('pointerdown', e => {
    if (active && !hud.contains(e.target as Node)) select('');
  });
  document.addEventListener('keydown', e => {
    if (e.altKey || e.metaKey || e.ctrlKey || e.repeat) return;
    if (e.key === 'Escape' && active) closeEditor();
    if ((e.target as HTMLElement)?.closest('input, textarea, select, button, a')) return;
    if (e.key === 'o') select(active ? '' : last);
    if (e.code === 'Space') {
      e.preventDefault();
      togglePlayback();
    }
  });

  let idleTimer = 0;
  function wake() {
    document.body.classList.remove('is-idle');
    clearTimeout(idleTimer);
    if (!active && !paused && !hud.querySelector(':focus-visible')) {
      idleTimer = window.setTimeout(() => document.body.classList.add('is-idle'), IDLE_MS);
    }
  }
  for (const event of ['focusin', 'focusout', 'pointermove', 'pointerdown', 'click', 'keydown', 'touchstart']) {
    document.addEventListener(event, wake, { passive: true });
  }
  sync();
  history.replaceState(null, '', urlFor(pizza.config));
  wake();
}
