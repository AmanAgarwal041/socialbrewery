// Puts a recorded take onto a library video. Voice only: the picture is copied untouched and the
// recording becomes the sound (or sits on top of the original sound, turned down). With a camera take,
// the person's picture is also laid over the video as a small shaped inset. Either way the result is
// added to the library as a new video. Needs ffmpeg, so it runs on the Node server only.
import path from 'node:path';
import { createMedia, getMedia, mediaPath } from './store.js';
import { blobStream, onWorkers } from './storage.js';

export const MAX_VOICE_BYTES = 150 * 1024 * 1024;

/** Inset shapes: width over height, and corner radius as a share of the shorter side. */
export const CAMERA_SHAPES = { circle: { aspect: 1, round: 0.5 }, square: { aspect: 1, round: 0.16 }, wide: { aspect: 16 / 9, round: 0.12 }, tall: { aspect: 3 / 4, round: 0.12 } };
const CUT_SUFFIX = /([-_ ](?:16x9|9x16|1x1|landscape|vertical|square))$/i;

/** `launch-16x9.mp4` becomes `launch-my-voice-16x9.mp4`, so both cuts still group as one video. */
export function voicedName(name, tag = 'my-voice') {
  const base = String(name || 'video.mp4').replace(/\.\w+$/, '').replace(/-(?:my-voice|on-camera)(?=$|[-_ ])/i, '');
  const cut = CUT_SUFFIX.exec(base)?.[1] || '';
  return `${(cut ? base.slice(0, -cut.length) : base) || 'video'}-${tag}${cut}.mp4`;
}

/**
 * The filters that clean a spoken take before it is levelled. `floor` is how loud the take's
 * background is (dBFS, measured from its quietest moments by `noiseFloor`), so the same settings work
 * for a quiet microphone and a hot one. A high-pass takes out rumble below the voice, a spectral
 * denoiser takes out steady noise (room hiss, a fan, a laptop), and a gentle gate lowers what is left
 * in the pauses by at most 12 dB, so breaths and word endings are not chopped. This runs before
 * loudnorm, which would otherwise turn the noise up in the pauses.
 * (ffmpeg's anlmdn removes more, but it crashes on browser recordings in ffmpeg 9, so it is not used.)
 */
export function cleanFilter(floor = -55) {
  const level = Number.isFinite(Number(floor)) ? Math.min(-25, Math.max(-85, Number(floor))) : -55;
  const nf = Math.min(-20, Math.max(-80, Math.round(level + 8)));
  const gate = Math.min(0.05, Math.max(0.0005, 10 ** ((level + 9) / 20)));
  return `highpass=f=80,afftdn=nr=20:nf=${nf},agate=threshold=${gate.toFixed(5)}:ratio=2:range=0.25:attack=5:release=250:knee=4`;
}

/** The background level of 16 kHz mono 16-bit samples, in dBFS: the quietest tenth of 50 ms slices. */
export function floorOfSamples(pcm) {
  const size = 800;
  const levels = [];
  for (let at = 0; at + size * 2 <= pcm.length; at += size * 2) {
    let energy = 0;
    for (let i = 0; i < size; i += 1) energy += (pcm.readInt16LE(at + i * 2) / 32768) ** 2;
    const db = 10 * Math.log10(energy / size + 1e-12);
    // Digital silence (a muted track, padding) says nothing about the room.
    if (db > -90) levels.push(db);
  }
  if (levels.length < 10) return null;
  levels.sort((a, b) => a - b);
  return Math.round(levels[Math.floor(levels.length * 0.1)] * 10) / 10;
}

const voiceChain = (delay, clean, floor) => `[1:a:0]aresample=48000,${clean ? `${cleanFilter(floor)},` : ''}adelay=${delay}:all=1,loudnorm=I=-16:TP=-1.5:LRA=11,apad[voice]`;

const unit = (value, fallback) => (Number.isFinite(Number(value)) ? Math.min(1, Math.max(0, Number(value))) : fallback);

/**
 * Where the camera inset sits, in pixels of a `width` x `height` video. `x` and `y` run 0..1 across the
 * room left inside a small margin (0,0 is top left; 1,1 bottom right); `size` is the inset's height as a
 * share of the video's shorter side. The dashboard preview uses the same sums, so what you place is
 * what you get.
 */
export function cameraBox({ width, height, x, y, size, shape, border } = {}) {
  const kind = CAMERA_SHAPES[shape] ? shape : 'circle';
  const short = Math.min(width, height);
  const margin = Math.round(short * 0.04);
  let h = Math.round(short * Math.min(0.6, Math.max(0.1, Number(size) || 0.28)));
  let w = Math.round(h * CAMERA_SHAPES[kind].aspect);
  if (w > width - 2 * margin) { w = width - 2 * margin; h = Math.round(w / CAMERA_SHAPES[kind].aspect); }
  w -= w % 2; h -= h % 2;
  return {
    shape: kind, w, h,
    x: margin + Math.round(unit(x, 1) * (width - w - 2 * margin)),
    y: margin + Math.round(unit(y, 1) * (height - h - 2 * margin)),
    radius: Math.round(Math.min(w, h) * CAMERA_SHAPES[kind].round),
    border: border === false ? 0 : Math.max(2, Math.round(short * 0.006)),
  };
}

// A soft-edged rounded rectangle (a circle when the radius is half the side) as a grey mask picture.
const maskSource = (w, h, r) => `color=c=black:s=${w}x${h}:r=30,format=gray,geq=lum='255*clip(${r}-hypot(max(abs(X-${w / 2}+0.5)-${w / 2 - r},0),max(abs(Y-${h / 2}+0.5)-${h / 2 - r},0))+0.5,0,1)',trim=end_frame=1,loop=loop=-1:size=1`;

/**
 * The ffmpeg arguments for a camera take: its picture is cropped to the shape, masked, given a thin
 * white rim, and laid over the video from `offset` on; its sound is handled as in voiceMergeArgs.
 * The video is re-encoded, since the picture changes.
 */
export function cameraMergeArgs({ video, take, out, seconds, offset = 0, keepOriginal = false, clean = true, floor, box, fps = 30 }) {
  const delay = Math.max(0, Math.round(offset * 1000));
  const { w, h, x, y, radius, border: b } = box;
  const aspect = (w / h).toFixed(5);
  const parts = [
    `[1:v:0]fps=${fps},crop='min(iw,ih*${aspect})':'min(ih,iw/${aspect})',scale=${w}:${h}:flags=lanczos,setsar=1,format=rgb24,setpts=PTS-STARTPTS+${offset.toFixed(3)}/TB[face]`,
    `${maskSource(w, h, radius)}[mask]`,
    '[face][mask]alphamerge=shortest=1[inset]',
  ];
  // The rim and the picture are joined first, so the rim goes when the take ends.
  if (b) {
    parts.push(
      `color=c=white:s=${w + 2 * b}x${h + 2 * b}:r=${fps},format=rgb24[rimfill]`,
      `${maskSource(w + 2 * b, h + 2 * b, radius + b)}[rimmask]`,
      '[rimfill][rimmask]alphamerge[rim]',
      `[rim][inset]overlay=${b}:${b}:shortest=1:format=auto[badge]`,
    );
  }
  parts.push(`[0:v:0]${b ? '[badge]' : '[inset]'}overlay=${x - b}:${y - b}:eof_action=pass,format=yuv420p[vout]`);
  const voice = voiceChain(delay, clean, floor);
  parts.push(keepOriginal ? `${voice};[0:a:0]aresample=48000,volume=0.18[bed];[voice][bed]amix=inputs=2:duration=first:normalize=0[aout]` : `${voice};[voice]anull[aout]`);
  return [
    '-y', '-loglevel', 'error', '-i', video, '-i', take,
    '-filter_complex', parts.join(';'), '-map', '[vout]', '-map', '[aout]',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-t', seconds.toFixed(3), '-movflags', '+faststart', out,
  ];
}

/**
 * The ffmpeg arguments for the merge. `offset` is where in the video the recording began (seconds);
 * `keepOriginal` mixes the video's own sound underneath at a low level instead of dropping it.
 * `clean` (on unless false) removes background noise from the recording first (see cleanFilter;
 * `floor` is the recording's measured background level); the video's own sound is never filtered.
 */
export function voiceMergeArgs({ video, audio, out, seconds, offset = 0, keepOriginal = false, clean = true, floor }) {
  const delay = Math.max(0, Math.round(offset * 1000));
  const voice = voiceChain(delay, clean, floor);
  const graph = keepOriginal
    ? `${voice};[0:a:0]aresample=48000,volume=0.18[bed];[voice][bed]amix=inputs=2:duration=first:normalize=0[out]`
    : `${voice};[voice]anull[out]`;
  return [
    '-y', '-loglevel', 'error', '-i', video, '-i', audio,
    '-filter_complex', graph, '-map', '0:v:0', '-map', '[out]',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-t', seconds.toFixed(3), '-movflags', '+faststart', out,
  ];
}

export async function addVoiceToMedia({ id, audio, offset = 0, keepOriginal = false, clean = true, camera = null }) {
  if (onWorkers()) throw Object.assign(new Error('Adding a voice track needs the Node server with ffmpeg. It is not available on the Cloudflare deploy.'), { status: 501 });
  const record = await getMedia(id);
  if (!record) throw Object.assign(new Error('That video is not in the library.'), { status: 404 });
  if (!audio?.length) throw Object.assign(new Error('The recording is empty.'), { status: 400 });
  const start = Number(offset);
  if (!Number.isFinite(start) || start < 0 || start > 3600) throw Object.assign(new Error('Bad recording offset.'), { status: 400 });

  const [{ execFile }, fs, os, { pipeline }] = await Promise.all([import('node:child_process'), import('node:fs/promises'), import('node:os'), import('node:stream/promises')]);
  const { createWriteStream } = await import('node:fs');
  const run = (cmd, args) => new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024, timeout: 10 * 60 * 1000 }, (err, stdout, stderr) => {
      if (err) { err.stderr = String(stderr || ''); reject(err); } else resolve(String(stdout));
    });
  });
  if (!(await run('ffmpeg', ['-version']).then(() => true, () => false))) {
    throw Object.assign(new Error('ffmpeg is not installed on this server, so the voice track cannot be added.'), { status: 501 });
  }

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'socialbrewery-voice-'));
  try {
    const video = path.join(dir, `in${path.extname(record.file || '') || '.mp4'}`);
    const voice = path.join(dir, 'voice.audio');
    const out = path.join(dir, 'out.mp4');
    await pipeline(await blobStream(mediaPath(record)), createWriteStream(video));
    await fs.writeFile(voice, audio);

    const probe = async (file, entries, streams) => run('ffprobe', ['-v', 'error', ...(streams ? ['-select_streams', streams] : []), '-show_entries', entries, '-of', 'csv=p=0', file]).then((s) => s.trim(), () => '');
    const seconds = Number(await probe(video, 'format=duration'));
    if (!(seconds > 0)) throw Object.assign(new Error('That video could not be read.'), { status: 422 });
    if (!(await probe(voice, 'stream=codec_type', 'a'))) throw Object.assign(new Error('The recording has no sound in it.'), { status: 422 });
    const hasSound = Boolean(await probe(video, 'stream=codec_type', 'a'));
    // mp4 cannot copy every codec a webm or mov may hold; those are re-encoded.
    const codec = await probe(video, 'stream=codec_name', 'v:0');
    // How loud the recording's background is, from a quick decode of up to eight minutes of it.
    const floor = clean ? await new Promise((resolve) => {
      execFile('ffmpeg', ['-v', 'error', '-t', '480', '-i', voice, '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', '-'], { encoding: 'buffer', maxBuffer: 20 * 1024 * 1024, timeout: 120000 }, (err, stdout) => resolve(err ? null : floorOfSamples(stdout)));
    }) : null;
    let args;
    if (camera) {
      if (!(await probe(voice, 'stream=codec_type', 'v'))) throw Object.assign(new Error('The recording has no camera picture in it.'), { status: 422 });
      const [width, height] = (await probe(video, 'stream=width,height', 'v:0')).split(',').map(Number);
      if (!(width > 0 && height > 0)) throw Object.assign(new Error('That video could not be read.'), { status: 422 });
      const rate = (await probe(video, 'stream=r_frame_rate', 'v:0')).split('/').map(Number);
      const fps = rate[0] > 0 && rate[1] > 0 ? Math.min(60, Math.max(10, Math.round(rate[0] / rate[1]))) : 30;
      args = cameraMergeArgs({ video, take: voice, out, seconds, offset: start, keepOriginal: keepOriginal && hasSound, clean, floor: floor ?? undefined, box: cameraBox({ ...camera, width, height }), fps });
    } else {
      args = voiceMergeArgs({ video, audio: voice, out, seconds, offset: start, keepOriginal: keepOriginal && hasSound, clean, floor: floor ?? undefined });
      if (!/^(h264|hevc|av1|mpeg4)/.test(codec)) args.splice(args.indexOf('copy'), 1, 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18');
    }
    try {
      await run('ffmpeg', args);
    } catch (err) {
      const reason = String(err.stderr || err.message).trim().split('\n').pop().slice(0, 200);
      throw Object.assign(new Error(`ffmpeg could not add the voice track. ${reason}`), { status: 422 });
    }
    return await createMedia({
      buffer: await fs.readFile(out),
      name: voicedName(record.name, camera ? 'on-camera' : 'my-voice'),
      mime: 'video/mp4',
      source: 'voiceover',
      prompt: record.prompt || '',
      script: record.script,
      // A take is a version of the same video (the dashboard shows them on one card), so it shares the title.
      title: record.title || '',
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
