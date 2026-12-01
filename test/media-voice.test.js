import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'socialbrewery-voice-test-'));
process.env.SOCIALBREWERY_HOME = temp;
const { runWithOrg } = await import('../src/context.js');
const store = await import('../src/store.js');
const { addVoiceToMedia, cameraBox, cameraMergeArgs, floorOfSamples, voicedName, voiceMergeArgs } = await import('../src/media-voice.js');
const ctx = { org: { id: 'a'.repeat(24), name: 'Brewery' }, config: {}, user: null, role: 'admin' };

const hasFfmpeg = (() => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); execFileSync('ffprobe', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

test('read-along scripts are cleaned, sorted, and kept from overlapping', () => {
  const cues = store.cleanScript([
    { start: 5, end: 9, text: '  second   line ' },
    { start: 1, end: 7, text: 'first line' },
    { start: -1, text: 'negative' },
    { start: 12, text: 'no end' },
    { start: 3, end: 4, text: '' },
    'nonsense',
  ]);
  assert.deepEqual(cues, [
    { start: 1, end: 5, text: 'first line' },
    { start: 5, end: 9, text: 'second line' },
    { start: 12, end: 14, text: 'no end' },
  ]);
  assert.deepEqual(store.cleanScript(null), []);
});

test('voiced copies keep the cut suffix last so both cuts stay one video', () => {
  assert.equal(voicedName('launch-16x9.mp4'), 'launch-my-voice-16x9.mp4');
  assert.equal(voicedName('launch.webm'), 'launch-my-voice.mp4');
  assert.equal(voicedName('launch-my-voice-9x16.mp4'), 'launch-my-voice-9x16.mp4');
  const args = voiceMergeArgs({ video: 'v.mp4', audio: 'a.webm', out: 'o.mp4', seconds: 12.5, offset: 0.04, keepOriginal: true });
  assert.ok(args.join(' ').includes('adelay=40:all=1'));
  assert.ok(args.join(' ').includes('amix=inputs=2'));
  // Background noise comes out of the recording before it is levelled, and never out of the video's own sound.
  assert.match(args.join(' '), /\[1:a:0\]aresample=48000,highpass=f=80,afftdn=nr=20:nf=-47,agate=[^,]+,adelay=40:all=1,loudnorm/);
  assert.ok(!/\[0:a:0\][^;]*afftdn/.test(args.join(' ')));
  assert.ok(!voiceMergeArgs({ video: 'v.mp4', audio: 'a.webm', out: 'o.mp4', seconds: 5, clean: false }).join(' ').includes('afftdn'));
  assert.ok(cameraMergeArgs({ video: 'v.mp4', take: 't.webm', out: 'o.mp4', seconds: 5, box: cameraBox({ width: 1920, height: 1080 }), floor: -40 }).join(' ').includes('afftdn=nr=20:nf=-32'));
  // The background level is the quietest tenth of the recording, and silence is not counted.
  const pcm = Buffer.alloc(16000 * 2 * 4);
  for (let i = 0; i < 16000 * 4; i += 1) pcm.writeInt16LE(Math.round((i < 16000 ? 0 : i < 32000 ? 33 : 3277) * Math.sin(i / 5) * Math.SQRT2), i * 2);
  assert.ok(Math.abs(floorOfSamples(pcm) + 60) < 1.5, `floor ${floorOfSamples(pcm)}`);
  assert.equal(floorOfSamples(Buffer.alloc(100)), null);
  assert.equal(args[args.indexOf('-c:v') + 1], 'copy');
  assert.equal(args[args.indexOf('-t') + 1], '12.500');
});

test('library records take a script and post links, and can be deleted', async () => {
  await runWithOrg(ctx, async () => {
    const record = await store.createMedia({ buffer: Buffer.from('not really a video'), name: 'clip-16x9.mp4', mime: 'video/mp4', source: 'upload' });
    await store.updateMedia(record.id, { script: [{ start: 0.5, end: 2, text: 'Hello there.' }], postIds: ['p1', 'p1', 'bad id!', 'p2'] });
    await store.updateMedia(record.id, { title: '  Who is   watching?  ' });
    assert.equal((await store.listMedia()).find((m) => m.id === record.id).title, 'Who is watching?');
    const [listed] = await store.listMedia();
    assert.deepEqual(listed.script, [{ start: 0.5, end: 2, text: 'Hello there.' }]);
    assert.deepEqual(listed.postIds, ['p1', 'p2']);
    assert.equal(await store.updateMedia('00000000-0000-0000-0000-000000000000', { postIds: [] }), null);
    const file = store.mediaPath(await store.getMedia(record.id));
    assert.equal(await store.deleteMedia(record.id), true);
    assert.deepEqual(await store.listMedia(), []);
    await assert.rejects(fs.stat(file));
    assert.equal(await store.deleteMedia(record.id), false);
  });
});

test('a recording is laid over a video and saved as a new video', { skip: !hasFfmpeg && 'ffmpeg is not installed', timeout: 60000 }, async () => {
  const video = path.join(temp, 'v.mp4');
  const voice = path.join(temp, 'voice.webm');
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video]);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=1.5', '-c:a', 'libopus', voice]);
  await runWithOrg(ctx, async () => {
    const source = await store.createMedia({ buffer: await fs.readFile(video), name: 'demo-9x16.mp4', mime: 'video/mp4', source: 'studio', prompt: 'Demo', script: [{ start: 0, end: 1, text: 'Hi' }] });
    for (const keepOriginal of [false, true]) {
      const made = await addVoiceToMedia({ id: source.id, audio: await fs.readFile(voice), offset: 0.05, keepOriginal });
      assert.equal(made.name, 'demo-my-voice-9x16.mp4');
      assert.equal(made.source, 'voiceover');
      assert.deepEqual(made.script, [{ start: 0, end: 1, text: 'Hi' }]);
      const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name:format=duration', '-of', 'json', store.mediaPath(made)]).toString());
      assert.deepEqual(probe.streams.map((s) => `${s.codec_type}:${s.codec_name}`).sort(), ['audio:aac', 'video:h264']);
      assert.ok(Math.abs(Number(probe.format.duration) - 3) < 0.2, `duration ${probe.format.duration}`);
    }
    await assert.rejects(addVoiceToMedia({ id: source.id, audio: Buffer.alloc(0) }), /empty/);
    await assert.rejects(addVoiceToMedia({ id: source.id, audio: Buffer.from('not audio') }), /no sound/);
  });
});

test('the camera inset is placed inside a margin, sized from the shorter side, and shaped', () => {
  const corner = cameraBox({ width: 1080, height: 1920, x: 1, y: 1, size: 0.3, shape: 'circle' });
  assert.deepEqual(corner, { shape: 'circle', w: 324, h: 324, x: 713, y: 1553, radius: 162, border: 6 });
  const top = cameraBox({ width: 1920, height: 1080, x: 0, y: 0, size: 0.3, shape: 'wide', border: false });
  assert.deepEqual(top, { shape: 'wide', w: 576, h: 324, x: 43, y: 43, radius: 39, border: 0 });
  // Out-of-range and unknown values fall back instead of leaving the picture.
  const odd = cameraBox({ width: 1080, height: 1920, x: 7, y: -3, size: 9, shape: 'star' });
  assert.equal(odd.shape, 'circle');
  assert.ok(odd.x + odd.w <= 1080 - 43 && odd.y === 43 && odd.h <= 1920 * 0.6);
  const narrow = cameraBox({ width: 400, height: 1000, x: 0.5, y: 0.5, size: 0.6, shape: 'wide' });
  assert.ok(narrow.w <= 400 - 2 * 16);
  assert.equal(voicedName('launch-16x9.mp4', 'on-camera'), 'launch-on-camera-16x9.mp4');
  assert.equal(voicedName('launch-my-voice-16x9.mp4', 'on-camera'), 'launch-on-camera-16x9.mp4');
  const args = cameraMergeArgs({ video: 'v.mp4', take: 't.webm', out: 'o.mp4', seconds: 5, offset: 0.05, box: corner });
  assert.equal(args[args.indexOf('-c:v') + 1], 'libx264');
  assert.ok(args.join(' ').includes('overlay=707:1547'));
});

test('a camera take is laid over the video as an inset, with its sound', { skip: !hasFfmpeg && 'ffmpeg is not installed', timeout: 60000 }, async () => {
  const video = path.join(temp, 'base.mp4');
  const take = path.join(temp, 'take.webm');
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:size=320x180:rate=15:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video]);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:size=160x120:rate=15:duration=1.5', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=1.5', '-c:v', 'libvpx', '-c:a', 'libopus', take]);
  await runWithOrg(ctx, async () => {
    const source = await store.createMedia({ buffer: await fs.readFile(video), name: 'cam-16x9.mp4', mime: 'video/mp4', source: 'studio' });
    const made = await addVoiceToMedia({ id: source.id, audio: await fs.readFile(take), offset: 0, camera: { x: 1, y: 1, size: 0.5, shape: 'square', border: false } });
    assert.equal(made.name, 'cam-on-camera-16x9.mp4');
    const file = store.mediaPath(made);
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', file]).toString());
    assert.deepEqual(probe.streams.find((s) => s.codec_type === 'video'), { codec_type: 'video', width: 320, height: 180 });
    assert.ok(Math.abs(Number(probe.format.duration) - 3) < 0.2);
    // One pixel in the middle of the inset, and one outside it: red while the take runs, black after.
    const pixel = (at, x, y) => [...execFileSync('ffmpeg', ['-loglevel', 'error', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', `crop=2:2:${x}:${y},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])];
    const inside = pixel(0.5, 250, 120);
    assert.ok(inside[0] > 180 && inside[1] < 70, `inset should be red, got ${inside}`);
    assert.ok(pixel(0.5, 40, 40)[0] < 40, 'outside the inset stays black');
    assert.ok(pixel(2.5, 250, 120)[0] < 40, 'the inset goes when the take ends');
    await assert.rejects(addVoiceToMedia({ id: source.id, audio: await fs.readFile(path.join(temp, 'voice.webm')), camera: { shape: 'circle' } }), /no camera picture/);
  });
});

test.after(() => fs.rm(temp, { recursive: true, force: true }));

test('a post the extension made from a library video is linked to that video', async () => {
  const { mergeExtensionRuns } = await import('../src/extension.js');
  await runWithOrg(ctx, async () => {
    const record = await store.createMedia({ buffer: Buffer.from('clip'), name: 'linked-16x9.mp4', mime: 'video/mp4', source: 'upload' });
    const post = (url, mediaId) => ({ network: 'YouTube', url, title: 'Short', at: Date.now(), mediaId });
    await mergeExtensionRuns('user_link', {
      runs: [{ id: 'run-link', title: 'Post video', provider: 'claude', status: 'done', createdAt: Date.now(), updatedAt: Date.now(), steps: [], posts: [
        post('https://youtube.com/shorts/aaa', record.id),
        // A video id that is not in this library, and a malformed one, link nothing.
        post('https://youtube.com/shorts/bbb', '11111111-2222-3333-4444-555555555555'),
        post('https://youtube.com/shorts/ccc', '../media'),
      ] }],
    });
    const posts = await store.listPosts();
    assert.equal(posts.find((p) => p.url.endsWith('/aaa')).mediaId, record.id);
    assert.equal(posts.find((p) => p.url.endsWith('/bbb')).mediaId, undefined);
    assert.equal(posts.find((p) => p.url.endsWith('/ccc')).mediaId, undefined);
  });
});
