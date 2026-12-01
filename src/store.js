import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { dataDir } from './paths.js';
import { currentOrgId, orgDataDir } from './context.js';
import { decryptJson, encryptJson, isEncrypted } from './secure.js';
import { onWorkers, readText, removeEntry, writeBlob, writeText } from './storage.js';

export const systemDir = path.join(dataDir, 'system');

const orgFile = (name) => path.join(orgDataDir(), name);
const mediaDir = () => orgFile('media');
const postsFile = () => orgFile('posts.json');
const historyFile = () => orgFile('history.json');
const mediaFile = () => orgFile('media.json');
const analysisFile = () => orgFile('analyses.json');

export const NETWORKS = new Set(['youtube', 'linkedin', 'instagram', 'x', 'hashnode', 'devto', 'slack', 'reddit']);

function networkTokenFile(network) {
  if (!NETWORKS.has(network)) throw new Error('Unknown network.');
  return orgFile(`token-${network}.json`);
}

function networkOauthFile(network) {
  if (!NETWORKS.has(network)) throw new Error('Unknown network.');
  return orgFile(`oauth-${network}.json`);
}

let queue = Promise.resolve();

// Serialises read-modify-write updates within one Node process. Workers isolates cannot share
// promises across requests, so there each update runs on its own.
export function enqueue(fn) {
  if (onWorkers()) return Promise.resolve().then(fn);
  const run = queue.then(fn, fn);
  queue = run.then(() => undefined, () => undefined);
  return run;
}

export async function readJson(file, fallback) {
  const text = await readText(file);
  return text == null ? fallback : JSON.parse(text);
}

export async function writeJson(file, value) {
  await writeText(file, JSON.stringify(value, null, 2));
}

export async function ensureData() {
  if (!onWorkers()) await fs.mkdir(systemDir, { recursive: true, mode: 0o700 });
}

export function updateJson(file, fallback, mutator) {
  return enqueue(async () => {
    const current = await readJson(file, fallback);
    const next = await mutator(current);
    await writeJson(file, next);
    return next;
  });
}

export async function listPosts() {
  const posts = await readJson(postsFile(), []);
  return Array.isArray(posts) ? posts : [];
}

export function updatePostYoutube(youtubeId, fields) {
  return updateJson(postsFile(), [], (posts) => {
    const list = Array.isArray(posts) ? posts : [];
    return list.map((post) => (post.youtubeId === youtubeId ? { ...post, ...fields } : post));
  });
}

export function addPost(post) {
  return updateJson(postsFile(), [], (posts) => {
    const list = Array.isArray(posts) ? posts : [];
    list.unshift(post);
    return list.slice(0, 200);
  });
}

// Brew's conversation: `display` is what the dashboard shows, `model` is what the assistant sees.
// Without a file it is the organisation's older shared chat; with one (`brewChatFile`) it is one
// person's conversation, which also keeps its title, provider, and creation time.
export async function loadHistory(file = historyFile()) {
  const history = await readJson(file, { display: [], model: [] });
  return {
    ...history,
    display: Array.isArray(history.display) ? history.display : [],
    model: Array.isArray(history.model) ? history.model : [],
  };
}

export function saveHistory(history, file = historyFile()) {
  return enqueue(() => writeJson(file, {
    ...history,
    display: history.display.slice(-100),
    model: history.model,
  }));
}

/** One person's Brew conversation in the current organisation. */
export function brewChatFile(userId, chatId) {
  const user = String(userId || '').replace(/[^\w-]/g, '').slice(0, 64);
  const chat = String(chatId || '');
  if (!user || !/^[\w-]{1,64}$/.test(chat)) throw new Error('Unknown conversation.');
  return orgFile(`brew-chat-${user}-${chat}.json`);
}

export function removeBrewChat(userId, chatId) {
  return enqueue(() => removeEntry(brewChatFile(userId, chatId)));
}

export async function listAnalyses() {
  const list = await readJson(analysisFile(), []);
  return Array.isArray(list) ? list : [];
}

export function saveAnalysis(record) {
  return updateJson(analysisFile(), [], (list) => {
    const next = Array.isArray(list) ? list : [];
    next.unshift(record);
    return next.slice(0, 100);
  });
}

export function clearHistory() {
  return enqueue(() => writeJson(historyFile(), { display: [], model: [] }));
}

export async function readToken() {
  return readNetworkToken('youtube');
}

export function writeToken(token) {
  return writeNetworkToken('youtube', token);
}

export function clearToken() {
  return clearNetworkToken('youtube');
}

export async function readNetworkToken(network) {
  const stored = await readJson(networkTokenFile(network), null);
  if (!stored || typeof stored !== 'object') return null;
  if (!isEncrypted(stored)) return null;
  const token = decryptJson(stored, `${currentOrgId()}:token:${network}`);
  return token && typeof token === 'object' ? token : null;
}

export function writeNetworkToken(network, token) {
  const file = networkTokenFile(network);
  const box = encryptJson(token, `${currentOrgId()}:token:${network}`);
  return enqueue(() => writeJson(file, box));
}

export function clearNetworkToken(network) {
  const file = networkTokenFile(network);
  return enqueue(() => removeEntry(file));
}

export async function readOauthState(network = 'youtube') {
  return readJson(networkOauthFile(network), null);
}

export function writeOauthState(state, network = 'youtube') {
  const file = networkOauthFile(network);
  return enqueue(() => writeJson(file, state));
}

export function clearOauthState(network = 'youtube') {
  const file = networkOauthFile(network);
  return enqueue(() => removeEntry(file));
}

export async function getMedia(id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ''))) return null;
  const index = await readJson(mediaFile(), []);
  const record = (Array.isArray(index) ? index : []).find((item) => item.id === id);
  if (!record) return null;
  return record;
}

/** The organisation's video library, newest first (the last 100 uploads and generated clips). */
export async function listMedia() {
  const index = await readJson(mediaFile(), []);
  return (Array.isArray(index) ? index : []).map(({ id, name, title, mime, bytes, createdAt, source, prompt, script, postIds }) => ({
    id, name, mime, bytes, createdAt, source,
    title: cleanTitle(title),
    prompt: String(prompt || '').slice(0, 300),
    script: cleanScript(script),
    postIds: cleanPostIds(postIds),
  }));
}

/**
 * A read-along script: timed lines a person reads while the video plays. Times are seconds into the
 * video. Lines are sorted, capped, and never overlap (an end past the next start is pulled back).
 */
export function cleanScript(input) {
  const cues = [];
  for (const cue of Array.isArray(input) ? input.slice(0, 400) : []) {
    const text = String(cue?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 600);
    const start = Number(cue?.start);
    const end = Number(cue?.end);
    if (!text || !Number.isFinite(start) || start < 0 || start > 36000) continue;
    cues.push({ start: Math.round(start * 100) / 100, end: Number.isFinite(end) && end > start ? Math.round(end * 100) / 100 : Math.round((start + 2) * 100) / 100, text });
  }
  cues.sort((a, b) => a.start - b.start);
  for (let i = 0; i < cues.length - 1; i += 1) {
    if (cues[i].end > cues[i + 1].start) cues[i].end = Math.max(cues[i].start + 0.1, cues[i + 1].start);
  }
  return cues.slice(0, 200);
}

/** A display title for a library video. Empty means "show the file name". */
export function cleanTitle(input) {
  return String(input ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

function cleanPostIds(input) {
  const ids = (Array.isArray(input) ? input : []).map((id) => String(id || '')).filter((id) => /^[\w-]{1,80}$/.test(id));
  return [...new Set(ids)].slice(0, 50);
}

/** Change a library record's title, read-along script, or the posts it is linked to. Other fields are fixed. */
export async function updateMedia(id, patch = {}) {
  if (!(await getMedia(id))) return null;
  let updated = null;
  await updateJson(mediaFile(), [], (index) => {
    const list = Array.isArray(index) ? index : [];
    const record = list.find((item) => item.id === id);
    if (record) {
      if (patch.title !== undefined) record.title = cleanTitle(patch.title);
      if (patch.script !== undefined) record.script = cleanScript(patch.script);
      if (patch.postIds !== undefined) record.postIds = cleanPostIds(patch.postIds);
      updated = record;
    }
    return list;
  });
  return updated;
}

/** Remove a video from the library: its file first, then its record. Posts already made stay. */
export async function deleteMedia(id) {
  const record = await getMedia(id);
  if (!record) return false;
  await removeEntry(mediaPath(record));
  await updateJson(mediaFile(), [], (index) => (Array.isArray(index) ? index : []).filter((item) => item.id !== id));
  return true;
}

export function mediaPath(record) {
  const base = path.resolve(mediaDir(), path.basename(record.file || ''));
  const root = path.resolve(mediaDir());
  if (!base.startsWith(`${root}${path.sep}`)) {
    throw new Error('Bad media path.');
  }
  return base;
}

export function addMediaRecord(record) {
  return updateJson(mediaFile(), [], (index) => {
    const list = Array.isArray(index) ? index : [];
    list.unshift(record);
    return list.slice(0, 100);
  });
}

export async function createMedia({ buffer, name, mime, source, prompt, script, title }) {
  const id = randomUUID();
  const ext = mime === 'video/webm' ? '.webm' : mime === 'video/quicktime' ? '.mov' : '.mp4';
  const file = `${id}${ext}`;
  await writeBlob(path.join(mediaDir(), file), buffer, { mime });
  const record = {
    id,
    name: name || `short${ext}`,
    file,
    mime,
    bytes: buffer.length,
    createdAt: new Date().toISOString(),
    source,
    prompt: prompt || '',
  };
  if (script) record.script = cleanScript(script);
  if (cleanTitle(title)) record.title = cleanTitle(title);
  await addMediaRecord(record);
  return record;
}

export async function allocateMedia({ name, mime, source, prompt }) {
  const id = randomUUID();
  const ext = mime === 'video/webm' ? '.webm' : mime === 'video/quicktime' ? '.mov' : '.mp4';
  const file = `${id}${ext}`;
  const record = {
    id,
    name: name || `short${ext}`,
    file,
    mime,
    bytes: 0,
    createdAt: new Date().toISOString(),
    source,
    prompt: prompt || '',
  };
  return { record, filePath: path.join(mediaDir(), file) };
}

export function rememberMedia(record) {
  return addMediaRecord(record);
}
