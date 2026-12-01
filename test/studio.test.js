import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { handleRpc, MCP_TOOLS } from '../src/mcp.js';
import { runWithOrg } from '../src/context.js';
import { useStorage, fileStorage } from '../src/storage.js';
import { dataDir } from '../src/paths.js';
import { atempoChain, composeHtml, listStudioDocs, listVideoStyles, normalizeBrand, readStudioDoc } from '../src/studio.js';
import { STUDIO_FILES } from '../src/studio-pack.js';

const ORG = 'c'.repeat(24);
const inOrg = (fn) => runWithOrg({ org: { id: ORG, name: 'Studio' }, config: {}, user: null, role: 'owner' }, fn);
const call = (name, args = {}) => handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
const json = (res) => JSON.parse(res.result.content[0].text);

test('studio pack is in sync with studio/', () => {
  execFileSync(process.execPath, ['scripts/build-studio-pack.mjs', '--check'], { stdio: 'pipe' });
});

test('studio pack has guides, styles, playbooks, brands, and vendored licenses', () => {
  for (const file of ['guides/style-guide.md', 'guides/copy-rules.md', 'motion/cinematic.md', 'motion/graph-to-3d-pillars.md',
    'playbooks/launch-video.md', 'brands/openlit.json', 'brands/default.json', 'templates/composition.html',
    'vendor/brag/LICENSE', 'vendor/cinetic/LICENSE', 'vendor/cinetic/SKILL.md', 'vendor/rive/LICENSE', 'vendor/rive/SKILL.md', 'motion/rive.md', 'LICENSES.md']) {
    assert.ok(Object.hasOwn(STUDIO_FILES, file), file);
  }
  const styles = listVideoStyles();
  assert.ok(styles.styles.some((s) => s.id === 'cinematic' && s.summary));
  assert.ok(styles.brands.some((b) => b.id === 'openlit'));
  assert.ok(listStudioDocs().every((d) => d.uri.startsWith('studio://')));
  assert.throws(() => readStudioDoc('../package.json'), /No studio document/);
  const openlit = JSON.parse(STUDIO_FILES['brands/openlit.json']);
  assert.equal(openlit.colors.button, '#C2410C');
  assert.equal(openlit.colors.buttonText, '#FFFFFF');
});

test('house copy rules: no em or en dashes in the guides we wrote', () => {
  for (const [file, text] of Object.entries(STUDIO_FILES)) {
    if (file.startsWith('vendor/')) continue;
    assert.ok(!/[\u2013\u2014]/.test(text), `${file} has an em or en dash`);
  }
});

test('composeHtml builds a HyperFrames composition from scenes and a brand', () => {
  const brand = normalizeBrand(JSON.parse(STUDIO_FILES['brands/openlit.json']));
  const out = composeHtml({
    format: '9x16',
    brand,
    scenes: [
      { headline: 'Your agent said Done \u2014 it lied', highlight: 'lied', duration: 3, captions: [{ at: 0, text: 'Your agent said Done' }] },
      { headline: 'Trace every step', image: 'https://example.com/shot.png', focus: { x: 30, y: 40, scale: 2 }, duration: 4, effect: 'zoom-through' },
      { headline: 'GPU load', pillars: [10, 40, 25], duration: 3 },
      { headline: 'OpenLIT', duration: 4, effect: 'endcard' },
    ],
    question: 'What does your agent lie about?<script>',
  });
  assert.equal(out.duration, 14);
  assert.equal(out.width, 1080);
  assert.match(out.html, /data-composition-id="main"/);
  assert.match(out.html, /data-duration="14.000"/);
  assert.match(out.html, /window.__timelines\['main'\]/);
  assert.match(out.html, /--button: #C2410C; --buttonText: #FFFFFF;/);
  assert.match(out.html, /STYLIZED TRANSITION/);
  assert.match(out.html, /Book a call with the founder/);
  assert.ok(!out.html.includes('<script>\'') && out.html.includes('lie about?&lt;script&gt;'));
  assert.ok(!/[\u2014]/.test(out.html.split('<script id="spec"')[0]));
  assert.ok(!/\{\{\w+\}\}/.test(out.html));
  assert.throws(() => composeHtml({ scenes: [{ headline: 'x', image: 'file:///etc/passwd' }] }), /https/);
  assert.throws(() => composeHtml({ scenes: [{ headline: 'x', effect: 'pillars' }] }), /measured bar heights/);
});

test('the new motion effects compose: pop, kinetic, split, wipe, and a counted-up stat', () => {
  const out = composeHtml({
    scenes: [
      { headline: 'Your agent broke at 2am', effect: 'kinetic', duration: 3 },
      { headline: 'Logs say nothing. Traces say everything.', effect: 'split', duration: 2.5 },
      { headline: 'of failures are tool calls', stat: { value: 73.5, suffix: '%<b>', decimals: 1 }, effect: 'counter', duration: 3 },
      { headline: 'Fix it', effect: 'pop', duration: 2 },
      { headline: 'Here is the fix', effect: 'wipe', duration: 2 },
    ],
  });
  assert.equal(out.duration, 12.5);
  assert.match(out.html, /<div class="stat"><span class="num" data-value="73.5" data-decimals="1">0.0<\/span>%&lt;b&gt;<\/div>/);
  assert.match(out.html, /<div class="wipe"><\/div>/);
  assert.match(out.html, /fx === 'kinetic'/);
  assert.throws(() => composeHtml({ scenes: [{ headline: 'x', effect: 'counter' }] }), /stat.value/);
});

test('the browser renderer shares the pure composition module', async () => {
  const pure = await import('../src/studio-compose.js');
  const out = pure.composeHtml(STUDIO_FILES['templates/composition.html'], { brand: normalizeBrand({}), scenes: [{ headline: 'Hi', duration: 2 }] });
  assert.equal(out.html, composeHtml({ scenes: [{ headline: 'Hi', duration: 2 }] }).html);
  assert.ok(pure.SCENE_SCHEMA.properties.stat);
  assert.ok(pure.EFFECTS.includes('counter'));
});

test('atempo chains stay inside ffmpeg limits', () => {
  assert.equal(atempoChain(1.25), 'atempo=1.25');
  assert.equal(atempoChain(3), 'atempo=2.0,atempo=1.5');
});

test('connector exposes studio tools, resources, and prompts', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sb-studio-test-'));
  useStorage(fileStorage(dir));
  try {
    await inOrg(async () => {
      const init = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
      assert.ok(init.result.capabilities.resources && init.result.capabilities.prompts);
      const names = MCP_TOOLS.map((t) => t.name);
      for (const n of ['list_video_styles', 'get_video_playbook', 'create_video_project', 'render_video', 'generate_voiceover']) assert.ok(names.includes(n), n);

      const resources = await handleRpc({ jsonrpc: '2.0', id: 2, method: 'resources/list' });
      assert.ok(resources.result.resources.some((r) => r.uri === 'studio://guides/style-guide.md'));
      const read = await handleRpc({ jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'studio://motion/cinematic.md' } });
      assert.match(read.result.contents[0].text, /Rack focus/);

      const prompts = await handleRpc({ jsonrpc: '2.0', id: 4, method: 'prompts/list' });
      assert.ok(prompts.result.prompts.some((p) => p.name === 'make_launch_video'));
      const prompt = await handleRpc({ jsonrpc: '2.0', id: 5, method: 'prompts/get', params: { name: 'make_launch_video', arguments: { source: 'https://github.com/x/y/pull/1', brand: 'openlit', style: 'cinematic' } } });
      assert.match(prompt.result.messages[0].content.text, /4IRPuRJvf53MmuBPNKJI/);

      const playbook = json(await call('get_video_playbook', { playbook: 'product-short', brand: 'openlit' }));
      assert.equal(playbook.brand.id, 'openlit');
      assert.match(playbook.text, /Pain-first hook/);

      const saved = json(await call('save_brand_kit', { id: 'acme', name: 'Acme', colors: { accent: '#FF0000' } }));
      assert.equal(saved.colors.accent, '#FF0000');
      const bad = await call('save_brand_kit', { id: 'acme2', colors: { accent: 'red' } });
      assert.equal(bad.result.isError, true);

      const created = json(await call('create_video_project', {
        title: 'Test', template: 'launch-landscape', brand: 'acme', formats: ['16x9', '9x16'],
        scenes: [{ headline: 'Hello', duration: 2 }, { headline: 'Bye', duration: 2, effect: 'endcard' }], question: 'Why?',
      }));
      assert.deepEqual(created.formats, ['16x9', '9x16']);
      assert.equal(created.duration, 4);
      const project = json(await call('get_video_project', { projectId: created.projectId }));
      assert.match(project.html['16x9'], /--accent: #FF0000/);
      const updated = json(await call('update_video_project', { projectId: created.projectId, scenes: [{ headline: 'Only', duration: 5 }] }));
      assert.equal(updated.duration, 5);
      const voice = await call('generate_voiceover', { text: 'hello', provider: 'elevenlabs', voiceId: 'v' });
      assert.equal(voice.result.isError, true);
      assert.match(voice.result.content[0].text, /ElevenLabs API key/);
    });
  } finally {
    useStorage(fileStorage(dataDir));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('the end card draws the brand mark when the brand has one, and a spinner otherwise', async () => {
  const { composeHtml, normalizeBrand, normalizeMark } = await import('../src/studio-compose.js');
  const fs = await import('node:fs/promises');
  const template = await fs.readFile(new URL('../studio/templates/composition.html', import.meta.url), 'utf8');
  const brand = JSON.parse(await fs.readFile(new URL('../studio/brands/openlit.json', import.meta.url), 'utf8'));
  const scenes = [{ headline: 'Try it', effect: 'endcard', duration: 5 }];
  const withMark = composeHtml(template, { brand: normalizeBrand({}, brand), scenes }).html;
  assert.match(withMark, /class="mark"/);
  assert.equal(withMark.match(/class="mark-trace"/g).length, brand.mark.paths.length);
  assert.doesNotMatch(withMark, /class="loader"/);
  const plain = composeHtml(template, { brand: normalizeBrand({ mark: null }, brand), scenes }).html;
  assert.match(plain, /class="loader"/);
  assert.throws(() => normalizeMark({ viewBox: '0 0 10 10', paths: [{ d: 'M0 0"><script>', color: '#fff' }] }), /plain SVG path data/);
  assert.throws(() => normalizeMark({ viewBox: '0 0 10', paths: [{ d: 'M0 0Z', color: '#fff' }] }), /viewBox/);
  assert.throws(() => normalizeMark({ viewBox: '0 0 10 10', paths: [{ d: 'M0 0Z', color: 'red' }] }), /hex/);
});

test('the writing guide carries the house rules and the vendored humanizer skill', async () => {
  const { WRITING_DIGEST, WRITING_TOOL, writingGuide } = await import('../src/writing.js');
  const { MCP_TOOLS } = await import('../src/mcp.js');
  const guide = writingGuide();
  assert.ok(guide.startsWith('# Human writing'));
  assert.ok(guide.includes('# Humanizer: remove AI writing patterns'));
  assert.ok(guide.includes('### 26. Re-explaining what the reader knows'), 'the whole skill is there');
  assert.ok(!/^name: humanizer$/m.test(guide), 'the skill frontmatter is left out');
  assert.ok(MCP_TOOLS.some((tool) => tool.name === WRITING_TOOL.name));
  // Our own rules never use the dashes they forbid.
  const { STUDIO_FILES } = await import('../src/studio-pack.js');
  assert.ok(!/[–—]/.test(STUDIO_FILES['guides/human-writing.md'] + WRITING_DIGEST));
  assert.ok(STUDIO_FILES['vendor/humanizer/LICENSE'].includes('Copyright (c) 2025 Siqi Chen'));
  const { DRAFT_SYSTEM } = await import('../src/email.js');
  assert.ok(DRAFT_SYSTEM.includes('No em dashes or en dashes'));
});

test('style one-dot turns on the dot look, tones, and a dot grid for counters', () => {
  const scenes = [{ kicker: 'We track', headline: 'incidents', duration: 3 }, { effect: 'counter', stat: { value: 4 }, headline: 'in eight days', tone: 'dark', duration: 3 }];
  const out = composeHtml({ style: 'one-dot', scenes }).html;
  assert.match(out, /<div id="root" class="look-dot"/);
  assert.match(out, /--tone-bg: #ECECEC/);
  assert.match(out, /<div class="scene count" id="s1"><div class="grid"><\/div><div class="plate" style="background:#0A0A0A"><div class="stat">/);
  assert.match(out, /<span class="nb"><span class="w">incidents<\/span><i class="dm"><\/i><\/span>/);
  assert.match(out, /"look":"dot"/);
  assert.match(out, /"tone":"dark"/);
  const plain = composeHtml({ style: 'cinematic', scenes }).html;
  assert.match(plain, /<div id="root" class=""/);
  assert.doesNotMatch(plain, /class="dm"|"look"|class="grid"/);
});

test('style retro-pop gives each scene a color block, bouncing letters, a hollow last word, and fillers', () => {
  const scenes = [{ kicker: 'The cause', headline: 'Upstream provider', duration: 4 }, { effect: 'counter', stat: { value: 164, suffix: ' hours' }, headline: 'missing', duration: 4 }, { effect: 'endcard', headline: 'Thanks', duration: 4 }];
  const out = composeHtml({ style: 'retro-pop', scenes }).html;
  assert.match(out, /<div id="root" class="look-retro"/);
  assert.match(out, /id="s0" style="--rbg:#F4E9D2;--rink:#1B1A17;--rpop:#E4572E;--fit:1\.000;--fitw:1\.000"/);
  assert.match(out, /<span class="w"><span class="ch">U<\/span>/);
  assert.match(out, /<span class="w ol"><span class="ch">p<\/span>/);
  assert.match(out, /<div class="burst" style="right:6%;top:8%">.*<b>01<\/b>/);
  assert.match(out, /<div class="ticker"><div class="tk">[^<]+<i><\/i>The cause<i><\/i>/);
  assert.match(out, /id="s1" style="--rbg:#1F4D3A/);
  assert.match(out, /<div class="rays"><\/div>/);
  assert.match(out, /<span class="sfx"> hours<\/span>/);
  assert.match(out, /class="scene end" id="s2" style="--rbg:#1B1A17/);
  assert.match(out, /"look":"retro"/);
  assert.doesNotMatch(out, /"tones"|class="dm"/);
  assert.doesNotMatch(composeHtml({ scenes }).html, /class="ch"|class="ticker"|class="burst"|"look"/);
});
