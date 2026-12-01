// The pure part of Video Studio: scene validation and filling the HyperFrames composition template.
// No imports and no I/O, so the Chrome extension bundles it too (it renders compositions in the
// browser for free). src/studio.js wraps it with the bundled template and brand kits.

export const FORMATS = {
  '9x16': { w: 1080, h: 1920, u: 20, hsize: 6.4, shotw: '92%', capy: '300px' },
  '16x9': { w: 1920, h: 1080, u: 20, hsize: 5.2, shotw: '72%', capy: '70px' },
};
export const TEMPLATES = {
  'short-vertical': { format: '9x16', description: 'Vertical Short, 1080x1920, 20 to 60 s.' },
  'launch-landscape': { format: '16x9', description: 'Landscape launch or promo, 1920x1080, 30 to 90 s.' },
};
export const EFFECTS = ['focus', 'zoom-through', 'rack', 'hinge', 'slats', 'shutter', 'pillars', 'endcard', 'pop', 'kinetic', 'split', 'wipe', 'counter'];
/** Motion styles that change the whole look of a composition, not just one scene's entrance. */
export const LOOKS = { 'one-dot': 'dot', 'retro-pop': 'retro' };
// Retro pop: every scene is a flat color block. bg is the block, ink the type, pop the shadow and shapes.
const RETRO = [
  { bg: '#F4E9D2', ink: '#1B1A17', pop: '#E4572E' },
  { bg: '#1F4D3A', ink: '#F6E7B8', pop: '#F2B33D' },
  { bg: '#F2B33D', ink: '#1B1A17', pop: '#D7263D' },
  { bg: '#3A1F5C', ink: '#FBE9D0', pop: '#FF7AA2' },
  { bg: '#D94A2B', ink: '#FFF3DC', pop: '#1B1A17' },
  { bg: '#0F6E73', ink: '#FFF3DC', pop: '#F2B33D' },
];
const RETRO_END = { bg: '#1B1A17', ink: '#F4E9D2', pop: '#F2B33D' };
const retroColors = (s, i) => (s.effect === 'endcard' ? RETRO_END : RETRO[i % RETRO.length]);
// Where the filler shapes sit, so they stay near the edges. Two layouts, alternating by scene.
const RETRO_SPOTS = [
  { burst: 'right:6%;top:8%', a: 'left:4%;top:21%', b: 'right:3%;top:66%', c: 'left:3.5%;top:72%', d: 'left:-3%;top:3%' },
  { burst: 'left:6%;top:8%', a: 'right:5%;top:22%', b: 'left:3%;top:65%', c: 'right:3.5%;top:73%', d: 'right:-3%;top:3%' },
];
const BURST = Array.from({ length: 28 }, (_, k) => { const r = k % 2 ? 39 : 50; const a = (k * Math.PI) / 14; return `${(r * Math.cos(a)).toFixed(1)},${(r * Math.sin(a)).toFixed(1)}`; }).join(' ');
const TONES = { light: { bg: '#ECECEC', ink: '#111111' }, dark: { bg: '#0A0A0A', ink: '#F5F5F5' } };
const MAX_SCENES = 30;

/** JSON Schema for one scene, shared by the MCP connector, Brew, and the Chrome extension. */
export const SCENE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kicker: { type: 'string', description: 'Small mono label above the headline.' },
    headline: { type: 'string', description: 'On-screen headline, max about 8 words. No em dashes.' },
    highlight: { type: 'string', description: 'One word of the headline to color with the accent.' },
    sub: { type: 'string' },
    image: { type: 'string', description: 'REAL screenshot: https URL, data:image URI, or assets/<file> from add_studio_asset.' },
    label: { type: 'string', description: 'Corner label, e.g. "STYLIZED TRANSITION" for anything illustrative.' },
    focus: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, scale: { type: 'number' } }, description: 'Zoom target in % of the screenshot and the zoom scale.' },
    effect: { type: 'string', enum: EFFECTS, description: 'Entry effect. zoom-through/shutter also style the exit of the previous scene. endcard shows the brand mark being drawn (or a spinner when the brand has none), CTA, and question. pop: soft clay-like squash-in. kinetic: words land one at a time. split: headline halves slide in from both sides. wipe: accent panel wipes away. counter: counts stat.value up.' },
    stat: { type: 'object', properties: { value: { type: 'number' }, prefix: { type: 'string' }, suffix: { type: 'string' }, decimals: { type: 'integer' } }, required: ['value'], description: 'A REAL number shown big and counted up (effect "counter"), e.g. { value: 40, suffix: "%" }. Never invent one.' },
    pillars: { type: 'array', items: { type: 'number' }, description: 'For effect "pillars": measured bar heights from the real chart.' },
    captions: { type: 'array', items: { type: 'object', properties: { at: { type: 'number' }, text: { type: 'string' } } }, description: 'Burned-in caption chunks, seconds from scene start.' },
    duration: { type: 'number', description: 'Seconds. Match the voiceover line length.' },
    tone: { type: 'string', enum: ['light', 'dark'], description: 'Style "one-dot" only: light paper or black background for this scene. Default light.' },
  },
};


const HEX = /^#[0-9a-f]{3,8}$/i;

export function normalizeBrand(input = {}, base) {
  const out = structuredClone(base);
  if (input.id) out.id = String(input.id).toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 40);
  for (const key of ['name', 'tagline', 'logoUrl', 'website', 'github', 'notes']) {
    if (input[key] != null) out[key] = String(input[key]).slice(0, 500);
  }
  for (const [key, value] of Object.entries(input.colors || {})) {
    if (!HEX.test(String(value))) throw new Error(`Brand color ${key} must be a hex color like #C2410C.`);
    out.colors[key] = value;
  }
  if (input.fonts) out.fonts = { ...out.fonts, ...input.fonts };
  if (input.voice) out.voice = { ...out.voice, ...input.voice };
  if (input.cta) out.cta = { ...out.cta, ...input.cta };
  if (Array.isArray(input.keywords)) out.keywords = input.keywords.map(String).slice(0, 30);
  if (input.mark !== undefined) out.mark = normalizeMark(input.mark);
  return out;
}

/**
 * A brand's mark as vector outlines: `{ viewBox: "x y w h", paths: [{ d, color }] }`. The end card draws
 * it in place of the generic spinner: each outline is traced, then filled from the bottom. Only plain
 * SVG path data and hex colors get through, since this ends up inside the composition's HTML.
 */
export function normalizeMark(input) {
  if (!input) return null;
  const box = String(input.viewBox || '').trim().split(/[\s,]+/).map(Number);
  if (box.length !== 4 || box.some((n) => !Number.isFinite(n)) || box[2] <= 0 || box[3] <= 0) throw new Error('Brand mark needs a viewBox like "0 0 100 120".');
  const paths = (Array.isArray(input.paths) ? input.paths : []).slice(0, 8).map((item) => {
    const d = String(item?.d || '').trim();
    if (!d || d.length > 20000 || !/^[MmLlHhVvCcSsQqTtAaZz0-9\s.,+-]+$/.test(d)) throw new Error('Brand mark paths must be plain SVG path data.');
    if (!HEX.test(String(item.color))) throw new Error('Brand mark colors must be hex colors like #C2410C.');
    return { d, color: item.color };
  });
  if (!paths.length) throw new Error('Brand mark needs at least one path.');
  return { viewBox: box.join(' '), paths };
}

function markHtml(mark) {
  const [, , w, h] = mark.viewBox.split(' ').map(Number);
  const open = `<svg viewBox="${mark.viewBox}" preserveAspectRatio="xMidYMid meet"`;
  const fills = mark.paths.map((p) => `${open} class="mark-fill"><path d="${p.d}" fill="${p.color}" /></svg>`).join('');
  const lines = mark.paths.map((p) => `<path d="${p.d}" pathLength="1" />`).join('');
  const traces = mark.paths.map((p) => `<path class="mark-trace" d="${p.d}" pathLength="1" stroke="${p.color}" />`).join('');
  return `<div class="mark" style="aspect-ratio:${w}/${h}">${fills}${open} class="mark-lines" fill="none" stroke-width="${(h / 90).toFixed(2)}" stroke-linejoin="round" stroke-linecap="round"><g class="mark-ghost">${lines}</g>${traces}</svg></div>`;
}

export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const noDashes = (s) => String(s ?? '').replace(/\s*[\u2013\u2014]\s*/g, ', ');

function imageSrc(src) {
  const value = String(src || '');
  if (!value) return '';
  if (/^https:\/\//i.test(value) || /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(value) || /^assets\/[\w.-]+$/.test(value)) return value;
  throw new Error('Scene images must be https URLs, data:image URIs, or assets/<file> from add_studio_asset.');
}

function headlineHtml(text, highlight, anchor = '', letters = false) {
  const list = noDashes(text).split(/\s+/).filter(Boolean);
  const words = list.map((word, k) => {
    const hl = highlight && word.toLowerCase().replace(/[^\w]/g, '') === String(highlight).toLowerCase().replace(/[^\w]/g, '');
    // Retro pop: every letter is its own piece so it can bounce, and the last word is drawn hollow.
    if (letters) return `<span class="w${hl ? ' hl' : k === list.length - 1 && list.length > 1 ? ' ol' : ''}">${[...word].map((ch) => `<span class="ch">${escapeHtml(ch)}</span>`).join('')}</span>`;
    return `<span class="w${hl ? ' hl' : ''}">${escapeHtml(word)}</span>`;
  });
  // The dot's resting place stays on the last word's line.
  if (anchor && words.length) words.push(`<span class="nb">${words.pop()}${anchor}</span>`);
  return words.join(' ');
}

export function normalizeScenes(scenes) {
  if (!Array.isArray(scenes) || !scenes.length) throw new Error('Give at least one scene.');
  if (scenes.length > MAX_SCENES) throw new Error(`At most ${MAX_SCENES} scenes.`);
  return scenes.map((s, i) => {
    const duration = Number(s.duration || 4);
    if (!(duration >= 0.5 && duration <= 30)) throw new Error(`Scene ${i + 1}: duration must be 0.5 to 30 seconds.`);
    const effect = s.effect || (s.pillars ? 'pillars' : 'focus');
    if (!EFFECTS.includes(effect)) throw new Error(`Scene ${i + 1}: effect must be one of ${EFFECTS.join(', ')}.`);
    const pillars = Array.isArray(s.pillars) ? s.pillars.map(Number).filter((n) => n > 0).slice(0, 12) : [];
    if (effect === 'pillars' && !pillars.length) throw new Error(`Scene ${i + 1}: pillars needs the measured bar heights from the real chart.`);
    const stat = s.stat && Number.isFinite(Number(s.stat.value))
      ? { value: Number(s.stat.value), prefix: noDashes(s.stat.prefix).slice(0, 8), suffix: noDashes(s.stat.suffix).slice(0, 12), decimals: Math.min(3, Math.max(0, Math.floor(Number(s.stat.decimals) || 0))) }
      : null;
    if (effect === 'counter' && !stat) throw new Error(`Scene ${i + 1}: counter needs stat.value, a real number to count up to.`);
    const captions = Array.isArray(s.captions) ? s.captions.map((c) => ({ at: Math.max(0, Number(c.at) || 0), text: noDashes(c.text).slice(0, 80) })) : [];
    return {
      kicker: noDashes(s.kicker).slice(0, 60),
      headline: noDashes(s.headline).slice(0, 140),
      highlight: s.highlight ? String(s.highlight) : '',
      sub: noDashes(s.sub).slice(0, 220),
      image: imageSrc(s.image),
      label: noDashes(s.label || (pillars.length ? 'STYLIZED TRANSITION' : '')).slice(0, 40),
      focus: s.focus ? { x: Number(s.focus.x ?? 50), y: Number(s.focus.y ?? 50), scale: Number(s.focus.scale ?? 1.6) } : null,
      effect,
      pillars,
      stat,
      captions,
      duration,
      tone: s.tone === 'dark' ? 'dark' : 'light',
    };
  });
}

/** The filler pieces of a retro pop scene: sun rays, a numbered starburst, small shapes, and a ticker band. */
function retroFillers(s, i, brand) {
  const spot = RETRO_SPOTS[i % RETRO_SPOTS.length];
  const out = [];
  if (s.stat || s.effect === 'endcard') out.push('<div class="rays"></div>');
  out.push(`<i class="fz f-d" style="${spot.d}"></i><i class="fz f-a" style="${spot.a}"></i><i class="fz f-b" style="${spot.b}"></i><i class="fz f-c" style="${spot.c}"></i>`);
  if (s.effect === 'endcard') return out.join('');
  out.push(`<div class="burst" style="${spot.burst}"><svg viewBox="-50 -50 100 100"><polygon points="${BURST}" /></svg><b>${String(i + 1).padStart(2, '0')}</b></div>`);
  const line = [brand.name, s.kicker || s.headline].filter(Boolean).map((t) => `${escapeHtml(t)}<i></i>`).join('');
  if (line) out.push(`<div class="ticker"><div class="tk">${line.repeat(8)}</div></div>`);
  return out.join('');
}

function sceneHtml(s, i, start, brand, end, look) {
  const parts = [];
  const retro = look === 'retro';
  // In the one-dot look the dot comes to rest where a full stop would sit, after the headline.
  const anchor = look === 'dot' ? '<i class="dm"></i>' : '';
  if (s.kicker) parts.push(`<div class="kicker">${escapeHtml(s.kicker)}</div>`);
  if (s.effect === 'endcard') {
    parts.push(brand.mark ? markHtml(brand.mark) : '<div class="loader"><b></b><b></b><b></b></div>');
    if (s.headline) parts.push(`<div class="headline">${headlineHtml(s.headline, s.highlight, anchor, retro)}</div>`);
    if (end.cta?.label) parts.push(`<div class="btn">${escapeHtml(noDashes(end.cta.label))}</div>`);
    if (end.cta?.url) parts.push(`<div class="url">${escapeHtml(end.cta.url.replace(/^https?:\/\//, ''))}</div>`);
    if (end.question) parts.push(`<div class="question">${escapeHtml(noDashes(end.question))}</div>`);
  } else {
    if (s.headline) parts.push(`<div class="headline">${headlineHtml(s.headline, s.highlight, anchor, retro)}</div>`);
    if (s.stat) parts.unshift(`<div class="stat">${escapeHtml(s.stat.prefix)}<span class="num" data-value="${s.stat.value}" data-decimals="${s.stat.decimals}">${(0).toFixed(s.stat.decimals)}</span>${retro && s.stat.suffix ? `<span class="sfx">${escapeHtml(s.stat.suffix)}</span>` : escapeHtml(s.stat.suffix)}</div>`);
    if (s.sub) parts.push(`<div class="sub">${escapeHtml(s.sub)}</div>`);
    if (s.pillars.length) {
      const max = Math.max(...s.pillars);
      parts.push(`<div class="pillars">${s.pillars.map((h) => `<div class="pillar" style="height:${Math.round((h / max) * 100)}%"></div>`).join('')}${s.label ? `<div class="label">${escapeHtml(s.label)}</div>` : ''}</div>`);
    } else if (s.image) {
      parts.push(`<div class="shot"><img src="${escapeHtml(s.image)}" alt="" />${s.label ? `<div class="label">${escapeHtml(s.label)}</div>` : ''}</div>`);
    }
  }
  // A one-dot counter sits on a plate in the scene's tone, over a dot grid that fills the frame.
  if (look === 'dot' && s.stat) parts.splice(0, parts.length, '<div class="grid"></div>', `<div class="plate" style="background:${TONES[s.tone].bg}">${parts.join('')}</div>`);
  let attrs = '';
  if (retro) {
    const c = retroColors(s, i);
    const longest = Math.max(1, ...noDashes(s.headline).split(/\s+/).map((w) => w.length));
    // Long words are set smaller so they stay inside the frame (tall, then wide).
    attrs = ` style="--rbg:${c.bg};--rink:${c.ink};--rpop:${c.pop};--fit:${Math.min(1, 9 / longest).toFixed(3)};--fitw:${Math.min(1, 12 / longest).toFixed(3)}"`;
    parts.unshift(retroFillers(s, i, brand));
  }
  const slats = s.effect === 'slats' ? `<div class="slats">${'<i></i>'.repeat(8)}</div>` : s.effect === 'wipe' ? '<div class="wipe"></div>' : '';
  const caps = s.captions.map((c, k) => {
    const next = s.captions[k + 1]?.at ?? s.duration;
    const dur = Math.max(0.2, next - c.at);
    return `    <div class="clip caption" id="cap-${i}-${k}" data-start="${(start + c.at).toFixed(3)}" data-duration="${dur.toFixed(3)}" data-track-index="3">${escapeHtml(c.text)}</div>`;
  });
  return [`    <div class="scene${s.effect === 'endcard' ? ' end' : ''}${look === 'dot' && s.stat ? ' count' : ''}" id="s${i}"${attrs}>${parts.join('')}${slats}</div>`, ...caps].join('\n');
}

/** Fills a composition template (studio/templates/composition.html) from a brand kit and scenes. */
export function composeHtml(template, { format = '9x16', brand, scenes, cta, question, audio, style }) {
  const f = FORMATS[format];
  if (!f) throw new Error('format must be 9x16 or 16x9.');
  const kit = brand;
  const list = normalizeScenes(scenes);
  const look = Object.hasOwn(LOOKS, String(style || '')) ? LOOKS[style] : '';
  const total = list.reduce((sum, s) => sum + s.duration, 0);
  const vars = {
    ...Object.fromEntries(Object.entries(kit.colors).map(([k, v]) => [`--${k}`, v])),
    '--sans': `"${kit.fonts?.sans || 'Inter'}"`,
    '--mono': `"${kit.fonts?.mono || 'Geist Mono'}"`,
    '--u': `${f.u}px`,
    '--hsize': f.hsize,
    '--shotw': f.shotw,
    '--capy': f.capy,
  };
  if (look === 'dot') Object.assign(vars, { '--tone-bg': TONES[list[0].tone].bg, '--tone-ink': TONES[list[0].tone].ink });
  if (look === 'retro') vars['--tone-bg'] = retroColors(list[0], 0).bg;
  let at = 0;
  const end = { cta: cta || kit.cta, question };
  const html = list.map((s, i) => { const out = sceneHtml(s, i, at, kit, end, look); at += s.duration; return out; }).join('\n');
  const audioTag = audio ? `  <audio id="vo" src="${escapeHtml(audio)}" data-start="0" data-duration="${total.toFixed(3)}" data-track-index="2"></audio>` : '';
  const spec = JSON.stringify({ ...(look ? { look } : {}), ...(look === 'dot' ? { tones: TONES } : {}), scenes: list.map(({ duration, effect, focus, tone }) => ({ duration, effect, focus, ...(look === 'dot' ? { tone } : {}) })) }).replace(/</g, '\\u003c');
  const fill = {
    W: String(f.w),
    H: String(f.h),
    DURATION: total.toFixed(3),
    CSS_VARS: Object.entries(vars).map(([k, v]) => `${k}: ${v};`).join(' '),
    SCENES_HTML: html,
    AUDIO: audioTag,
    SPEC_JSON: spec,
    ROOT_CLASS: look ? `look-${look}` : '',
  };
  const out = template.replace(/\{\{(\w+)\}\}/g, (m, key) => (Object.hasOwn(fill, key) ? fill[key] : m));
  return { html: out, duration: Number(total.toFixed(3)), width: f.w, height: f.h, scenes: list };
}

