import http from 'node:http';
import fs from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { appUrl, loadEnv, normalizeOrgSettings, normalizeSystem, orgDefaults, orgSettingsView, secureCookies } from './env.js';
import {
  findOrgByConnectorToken,
  getOrg,
  loadOrgConfig,
  orgForClerk,
  roleAtLeast,
  rotateConnectorToken,
  saveOrgConfig,
} from './accounts.js';
import { clerkConfigured, clerkPublishableKey, extraOrigins, verifySessionToken } from './clerk.js';
import { conversationTranscript, deleteConversation, getConversation, listConversations, loadExtensionRuns, mergeExtensionRuns } from './extension.js';
import { cfg, currentContext, publicOrigin, runWithOrg } from './context.js';
import {
  DRAFT_SYSTEM,
  addLead,
  applyResendEvent,
  campaignAnalytics,
  campaignDetails,
  deleteCampaign,
  deleteLeads,
  emailStatus,
  sendSettingsTest,
  verifyEmailConnection,
  importLeads,
  isEmailId,
  listCampaigns,
  listLeads,
  parseDraft,
  retryFailed,
  saveCampaign,
  sendCampaignChunk,
  sendTest,
  unsubscribeLead,
  unsubscribePage,
  updateLead,
  verifyResendWebhook,
  verifyUnsubscribe,
  verifyOpen,
  recordOpen,
  TRACKING_PIXEL,
  BANNER_MAX_BYTES,
  verifyBanner,
  uploadCampaignBanner,
  clearCampaignBanner,
  readCampaignBanner,
} from './email.js';
import { sign, verifySignature } from './secure.js';
import { AGENT_PROVIDERS, agentChat, agentKeyMissing, agentName, agentProvider, agentsReady, runAgent } from './agent.js';
import { publicDir } from './paths.js';
import { blobSize, blobStream, maxVideoBytes, onWorkers } from './storage.js';
import { clearHistory, createMedia, deleteMedia, ensureData, enqueue, getMedia, listAnalyses, listMedia, listPosts, loadHistory, mediaPath, updateMedia } from './store.js';
import { addVoiceToMedia, MAX_VOICE_BYTES } from './media-voice.js';
import { analyzeVideo } from './analysis.js';
import { connectorDetails, connectorTokenFrom, handleRpc, mcpClientFrom } from './mcp.js';
import {
  beginConnect,
  disconnectYoutube,
  finishConnect,
  listChannelVideos,
  publishShort,
  redirectUri,
  updateVideo,
  youtubeStatus,
} from './youtube.js';
import {
  beginLinkedinConnect,
  commentLinkedin,
  disconnectLinkedin,
  finishLinkedinConnect,
  linkedinRedirectUri,
  linkedinStatus,
  publishLinkedin,
} from './linkedin.js';
import {
  beginInstagramConnect,
  disconnectInstagram,
  finishInstagramConnect,
  instagramRedirectUri,
  instagramStatus,
  publishInstagramReel,
} from './instagram.js';
import {
  instagramVerifyToken,
  instagramWebhookUrl,
  listInstagramEvents,
  recordInstagramEvents,
  subscribeInstagramWebhooks,
  validSignature,
  verifyChallenge,
} from './instagram-webhooks.js';
import { beginXConnect, deleteX, disconnectX, finishXConnect, publishX, replyX, xRedirectUri, xStatus } from './x.js';
import {
  connectHashnode,
  disconnectHashnode,
  hashnodeStatus,
  listHashnodePosts,
  publishHashnode,
  updateHashnode,
} from './hashnode.js';
import { connectDevto, devtoStatus, disconnectDevto, listDevtoPosts, publishDevto, updateDevto } from './devto.js';
import {
  SLACK_MANIFEST,
  connectSlack,
  disconnectSlack,
  listSlackChannels,
  postSlack,
  replySlack,
  slackStats,
  slackStatus,
} from './slack.js';
import {
  beginRedditConnect,
  commentReddit,
  disconnectReddit,
  finishRedditConnect,
  listRedditSubreddits,
  redditRedirectUri,
  redditStats,
  redditStatus,
  submitReddit,
  subredditDetails,
  trackRedditPost,
} from './reddit.js';
import { deleteRedditLead, listRedditLeads, saveRedditLeads, searchReddit, updateRedditLead } from './reddit-research.js';

// Created on first use: Workers forbid random values while a module loads.
let bootValue = '';
const bootId = () => (bootValue ||= randomUUID());
const EXT_MIME = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
};
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json; charset=utf-8',
  '.zip': 'application/zip',
};


function sendJson(res, status, data, done) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(body, done);
}

function fail(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        settled = true;
        reject(fail('That upload is too large.', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (!settled) reject(err);
    });
  });
}

async function readJsonBody(req) {
  const raw = await readBody(req, 1_000_000);
  try {
    return JSON.parse(raw.toString('utf8') || '{}');
  } catch {
    throw fail('That request was not valid JSON.');
  }
}

function filenameFrom(req) {
  const raw = String(req.headers['x-filename'] || 'short.mp4');
  let name = raw;
  try {
    name = decodeURIComponent(raw);
  } catch {
    name = raw;
  }
  name = path.basename(name).replace(/[\r\n"]/g, '').slice(0, 180);
  return name || 'short.mp4';
}

function videoKind(name, header) {
  const ext = path.extname(name).toLowerCase();
  const mime = EXT_MIME[ext];
  const type = String(header || '').split(';')[0].trim().toLowerCase();
  const typeOk = !type || type === 'application/octet-stream' || type.startsWith('video/');
  if (!mime || !typeOk) return null;
  return { mime };
}

function redirect(res, location) {
  res.writeHead(302, {
    Location: location,
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  });
  res.end();
}

function notice(message) {
  return `/?notice=${encodeURIComponent(message)}`;
}

async function health() {
  const [youtube, linkedin, instagram, x, hashnode, devto, slack, reddit] = await Promise.all([
    youtubeStatus(),
    linkedinStatus(),
    instagramStatus(),
    xStatus(),
    hashnodeStatus(),
    devtoStatus(),
    slackStatus(),
    redditStatus(),
  ]);
  return {
    ok: true,
    bootId: bootId(),
    xai: Boolean(cfg.XAI_API_KEY),
    // Brew's assistant and whether its key is set. Clips always need the xAI key.
    agent: agentProvider(),
    agentReady: agentsReady()[agentProvider()],
    // Per-assistant readiness for the Grok/Claude/OpenAI tabs under Brew's text area.
    agents: agentsReady(),
    youtubeApp: Boolean(cfg.YOUTUBE_CLIENT_ID && cfg.YOUTUBE_CLIENT_SECRET),
    youtubeConnected: youtube.connected,
    linkedinApp: Boolean(cfg.LINKEDIN_CLIENT_ID && cfg.LINKEDIN_CLIENT_SECRET),
    linkedinConnected: linkedin.connected,
    instagramApp: Boolean(cfg.INSTAGRAM_APP_ID && cfg.INSTAGRAM_APP_SECRET),
    instagramConnected: instagram.connected,
    xApp: Boolean(cfg.X_CLIENT_ID),
    xConnected: x.connected,
    hashnodeApp: Boolean(cfg.HASHNODE_TOKEN),
    hashnodeConnected: hashnode.connected,
    devtoApp: Boolean(cfg.DEVTO_API_KEY),
    devtoConnected: devto.connected,
    slackApp: Boolean(cfg.SLACK_BOT_TOKEN),
    slackConnected: slack.connected,
    redditApp: Boolean(cfg.REDDIT_CLIENT_ID && cfg.REDDIT_CLIENT_SECRET),
    redditConnected: reddit.connected,
    redirectUri: redirectUri(),
    url: appUrl(),
    maxUploadMb: Math.floor(maxVideoBytes() / 1024 / 1024),
    voiceTrack: !onWorkers(),
  };
}

const CONNECT_COOKIE = 'sb_connect';
const CONNECT_MINUTES = 20;
const NETWORK_CALLBACK = /^\/api\/(youtube|linkedin|instagram|x|hashnode|devto|slack|reddit)\/callback$/;
const NETWORK_CONNECT = /^\/api\/(youtube|linkedin|instagram|x|hashnode|devto|slack|reddit)\/connect$/;

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) {
      try {
        out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        // Skip a cookie that is not valid percent-encoding.
      }
    }
  }
  return out;
}

// Browsers send Origin on state-changing requests; anything from another site is refused.
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (origin && extraOrigins().includes(origin)) return true;
  if (origin) return origin === new URL(appUrl()).origin || origin === `http://${req.headers.host}` || origin === `https://${req.headers.host}`;
  return req.headers['sec-fetch-site'] === 'same-origin';
}

function requireRole(ctx, needed) {
  if (!roleAtLeast(ctx.role, needed)) throw fail(`Only an organisation ${needed} can do that.`, 403);
}

function bearer(req) {
  const match = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''));
  return match ? match[1] : '';
}

// The Clerk session behind a request: the Authorization header the dashboard sends with fetches, or the
// __session cookie Clerk keeps fresh for navigations (connect links, video playback). Null when neither is there.
async function clerkSession(req) {
  const token = bearer(req) || cookies(req).__session || '';
  if (!token) return null;
  const host = req.headers.host;
  return verifySessionToken(token, { requestOrigins: host ? [`http://${host}`, `https://${host}`] : [] });
}

async function orgContext(org, role, userId) {
  return { org: { id: org.id, name: org.name }, config: await loadOrgConfig(org.id), user: userId ? { id: userId } : null, role };
}

// A network's consent screen can take longer than a Clerk session token lives (about a minute), so the
// connect step leaves a signed, 20-minute ticket for its callback, naming the organisation and role it
// started in. The callback still has to match that organisation's single-use OAuth state.
function connectTicketCookie(ctx) {
  const exp = Math.floor(Date.now() / 1000) + CONNECT_MINUTES * 60;
  const body = `${ctx.org.id}.${ctx.role}.${exp}`;
  return cookieHeader(CONNECT_COOKIE, `${body}.${sign(`connect:${body}`)}`, CONNECT_MINUTES * 60);
}

function cookieHeader(name, value, maxAge) {
  const parts = [`${name}=${value}`, 'Path=/api', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (secureCookies()) parts.push('Secure');
  return parts.join('; ');
}

async function connectTicketContext(req) {
  const [orgId, role, exp, sig] = String(cookies(req)[CONNECT_COOKIE] || '').split('.');
  if (!sig || !(Number(exp) > Date.now() / 1000) || !verifySignature(`connect:${orgId}.${role}.${exp}`, sig)) return null;
  const org = await getOrg(orgId);
  return org ? orgContext(org, role, null) : null;
}

const busyOrgs = new Set();

// Meta calls this without a session: GET verifies the endpoint, POST delivers signed events.
async function serveInstagramWebhook(req, res, url, orgId) {
  const org = await getOrg(orgId);
  if (!org) throw fail('Not found.', 404);
  const ctx = { org: { id: org.id, name: org.name }, config: await loadOrgConfig(org.id), user: null, role: 'member' };
  await runWithOrg(ctx, async () => {
    if (req.method === 'GET') {
      const challenge = verifyChallenge(url.searchParams);
      if (!challenge) throw fail('Verify token does not match.', 403);
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(challenge);
      return;
    }
    if (req.method !== 'POST') throw fail('Method not allowed.', 405);
    const raw = await readBody(req, 1_000_000);
    if (!validSignature(raw, req.headers['x-hub-signature-256'])) throw fail('Bad signature.', 401);
    let payload;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      throw fail('That request was not valid JSON.');
    }
    await recordInstagramEvents(payload);
    sendJson(res, 200, { ok: true });
  });
}

function staticFile(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const file = path.resolve(publicDir, `.${path.posix.normalize(decoded)}`);
  if (!file.startsWith(publicDir + path.sep)) return null;
  if (!TYPES[path.extname(file).toLowerCase()]) return null;
  return file;
}

async function serveStatic(res, file) {
  const body = await fs.readFile(file);
  const hashed = file.includes(`${path.sep}assets${path.sep}`);
  res.writeHead(200, {
    'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(body);
}

async function serveMedia(req, res, id) {
  const record = await getMedia(id);
  if (!record) throw fail('That video is not in the library.', 404);
  const file = mediaPath(record);
  const size = await blobSize(file);
  if (size == null) throw fail('That video file is missing from storage.', 404);
  const mime = record.mime || 'video/mp4';
  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(range);
    if (!match) throw fail('Ask for a byte range like bytes=0-.');
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : size - 1;
    if (start > end || end >= size) throw fail('That range is outside the video.');
    res.writeHead(206, {
      'Content-Type': mime,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    });
    const stream = await blobStream(file, { start, end });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
    return;
  }
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': size,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  });
  const stream = await blobStream(file);
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

// The Workers entry moves video bytes between the browser and R2 itself, because streaming them
// through node:http would spend the free plan's CPU budget. These apply the same checks as route().
export function mediaUploadInfo(req) {
  const name = filenameFrom(req);
  const kind = videoKind(name, req.headers['content-type']);
  if (!kind) throw fail('Use an mp4, mov, or webm file.');
  return { name, mime: kind.mime };
}

// The organisation a request acts in: the active organisation of its Clerk session, linked to a
// Socialbrewery organisation on first use. `pathname` lets network callbacks fall back to their ticket.
export async function signedInContext(req, { pathname = '' } = {}) {
  const unsafe = req.method !== 'GET' && req.method !== 'HEAD';
  if (unsafe && !sameOrigin(req)) throw fail('Cross-site request refused.', 403);
  if (req.method === 'GET' && NETWORK_CALLBACK.test(pathname)) {
    const ticket = await connectTicketContext(req);
    if (ticket) return ticket;
  }
  const session = await clerkSession(req);
  if (!session) throw fail('Sign in to continue.', 401);
  if (!session.orgId) throw fail('Choose an organisation first.', 409);
  const org = await orgForClerk({ clerkOrgId: session.orgId, clerkUserId: session.userId, role: session.role });
  return orgContext(org, session.role, session.userId);
}

export async function publicMediaContext(orgId, mediaId, searchParams) {
  const exp = Number(searchParams.get('exp'));
  if (!exp || exp < Date.now() / 1000 || !verifySignature(`media:${orgId}:${mediaId}:${exp}`, searchParams.get('sig'))) {
    throw fail('That media link expired.', 403);
  }
  const org = await getOrg(orgId);
  if (!org) throw fail('Not found.', 404);
  return { org: { id: org.id, name: org.name }, config: await loadOrgConfig(org.id), user: null, role: 'member' };
}

async function serveMcp(req, res, url) {
  const org = await findOrgByConnectorToken(connectorTokenFrom(req, url));
  if (!org) {
    sendJson(res, 401, {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32001, message: 'Connector token required.' },
    });
    return;
  }
  if (req.method !== 'POST') {
    sendJson(res, 405, {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32000, message: 'POST JSON-RPC messages to this URL.' },
    });
    return;
  }
  const body = await readJsonBody(req);
  const messages = Array.isArray(body) ? body : [body];
  const responses = [];
  const ctx = { org: { id: org.id, name: org.name }, config: await loadOrgConfig(org.id), user: null, role: 'member' };
  const client = mcpClientFrom(url);
  await runWithOrg(ctx, async () => {
    for (const message of messages) {
      const response = await handleRpc(message, { client });
      if (response) responses.push(response);
    }
  });
  if (!responses.length) {
    res.writeHead(202, { 'Cache-Control': 'no-store' });
    res.end();
    return;
  }
  sendJson(res, 200, Array.isArray(body) ? responses : responses[0]);
}

async function route(req, res) {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const { pathname } = url;

  // MCP clients such as Claude look for OAuth metadata here; the connector uses its token instead.
  if (pathname.startsWith('/.well-known/')) {
    sendJson(res, 404, { error: 'Not found.' });
    return;
  }

  const isApp = !/^\/(api|public|webhooks)\//.test(pathname) && pathname !== '/mcp';
  if (req.method === 'GET' && isApp) {
    const file = pathname === '/' ? null : staticFile(pathname);
    const exists = file ? await fs.stat(file).then((s) => s.isFile(), () => false) : false;
    if (exists) {
      await serveStatic(res, file);
      return;
    }
    if (!path.extname(pathname)) {
      await serveStatic(res, path.join(publicDir, 'index.html'));
      return;
    }
  }

  if (pathname === '/mcp') {
    await serveMcp(req, res, url);
    return;
  }

  const publicMedia = pathname.match(/^\/public\/media\/([a-f0-9]{24})\/([0-9a-f-]{36})$/i);
  if (req.method === 'GET' && publicMedia) {
    const [, orgId, mediaId] = publicMedia;
    const ctx = await publicMediaContext(orgId, mediaId, url.searchParams);
    await runWithOrg(ctx, () => serveMedia(req, res, mediaId));
    return;
  }

  const igWebhook = pathname.match(/^\/webhooks\/instagram\/([a-f0-9]{24})$/);
  if (igWebhook) {
    await serveInstagramWebhook(req, res, url, igWebhook[1]);
    return;
  }

  // Unsubscribe links in every email: GET asks to confirm, POST unsubscribes. Mail apps' one-click
  // unsubscribe (RFC 8058) POSTs to the same signed URL.
  const unsub = pathname.match(/^\/public\/unsubscribe\/([a-f0-9]{24})\/([a-f0-9]{16})$/);
  if (unsub && (req.method === 'GET' || req.method === 'POST')) {
    const [, orgId, leadId] = unsub;
    const org = verifyUnsubscribe(orgId, leadId, url.searchParams.get('sig')) ? await getOrg(orgId) : null;
    if (!org) throw fail('That unsubscribe link is not valid.', 404);
    if (req.method === 'POST') {
      await readBody(req, 10_000).catch(() => null);
      await runWithOrg(await orgContext(org, 'member', null), () => unsubscribeLead(leadId));
    }
    const html = unsubscribePage({ orgName: org.name, done: req.method === 'POST', action: `${pathname}${url.search}` });
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    res.end(html);
    return;
  }

  // Open-tracking pixel: always returns a 1×1 GIF so mail clients never show a broken image.
  // Invalid signatures are ignored quietly; test-send lead ids are not counted.
  const openHit = pathname.match(/^\/public\/open\/([a-f0-9]{24})\/([a-f0-9]{16})\/([a-f0-9]{16})$/);
  if (req.method === 'GET' && openHit) {
    const [, orgId, campaignId, leadId] = openHit;
    if (verifyOpen(orgId, campaignId, leadId, url.searchParams.get('sig'))) {
      const org = await getOrg(orgId);
      if (org) {
        await runWithOrg(await orgContext(org, 'member', null), () => recordOpen(campaignId, leadId)).catch(() => null);
      }
    }
    res.writeHead(200, {
      'Content-Type': 'image/gif',
      'Content-Length': TRACKING_PIXEL.length,
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      Pragma: 'no-cache',
      Expires: '0',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    res.end(TRACKING_PIXEL);
    return;
  }

  // Uploaded campaign banner for recipients (signed; no auth cookies).
  const bannerHit = pathname.match(/^\/public\/email-banner\/([a-f0-9]{24})\/([a-f0-9]{16})\/([a-f0-9]{16})$/);
  if (req.method === 'GET' && bannerHit) {
    const [, orgId, campaignId, assetId] = bannerHit;
    if (!verifyBanner(orgId, campaignId, assetId, url.searchParams.get('sig'))) throw fail('That banner link is not valid.', 404);
    const org = await getOrg(orgId);
    if (!org) throw fail('Not found.', 404);
    const file = await runWithOrg(await orgContext(org, 'member', null), () => readCampaignBanner(campaignId));
    if (!file || file.assetId !== assetId) throw fail('That banner is gone.', 404);
    res.writeHead(200, {
      'Content-Type': file.mime,
      'Content-Length': file.buffer.length,
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    res.end(file.buffer);
    return;
  }

  // Resend reports bounces and spam complaints here, signed with the organisation's webhook secret.
  const resendHook = pathname.match(/^\/webhooks\/resend\/([a-f0-9]{24})$/);
  if (resendHook) {
    if (req.method !== 'POST') throw fail('Method not allowed.', 405);
    const org = await getOrg(resendHook[1]);
    if (!org) throw fail('Not found.', 404);
    const ctx = await orgContext(org, 'member', null);
    const raw = (await readBody(req, 1_000_000)).toString('utf8');
    if (!verifyResendWebhook(req.headers, raw, ctx.config.RESEND_WEBHOOK_SECRET)) throw fail('Bad signature.', 401);
    let event;
    try {
      event = JSON.parse(raw);
    } catch {
      throw fail('That request was not valid JSON.');
    }
    const updated = await runWithOrg(ctx, () => applyResendEvent(event));
    sendJson(res, 200, { ok: true, updated });
    return;
  }

  const unsafe = req.method !== 'GET' && req.method !== 'HEAD';
  if (unsafe && pathname.startsWith('/api/') && !sameOrigin(req)) {
    throw fail('Cross-site request refused.', 403);
  }

  // The dashboard reads this before Clerk loads: the publishable key, and once signed in, the organisation.
  if (req.method === 'GET' && pathname === '/api/session') {
    const clerk = { publishableKey: clerkPublishableKey(), configured: clerkConfigured() };
    const ctx = await signedInContext(req).catch((err) => (err.status === 409 ? 'no-org' : null));
    if (!ctx) {
      sendJson(res, 200, { authenticated: false, clerk });
      return;
    }
    const org = ctx === 'no-org' ? null : { id: ctx.org.id, name: ctx.org.name, role: ctx.role };
    sendJson(res, 200, { authenticated: true, org, clerk });
    return;
  }

  if (!pathname.startsWith('/api/')) {
    sendJson(res, 404, { error: 'Not found.' });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/health') {
    const ctx = await signedInContext(req).catch(() => null);
    if (!ctx) {
      sendJson(res, 200, { ok: true, bootId: bootId(), authenticated: false });
      return;
    }
    await runWithOrg(ctx, async () => sendJson(res, 200, await health()));
    return;
  }

  // Signed-out visitors can look around the dashboard: Settings shows which keys exist, all empty.
  if (req.method === 'GET' && pathname === '/api/settings') {
    const ctx = await signedInContext(req).catch(() => null);
    if (!ctx) {
      sendJson(res, 200, { managed: orgSettingsView(orgDefaults()), redirectUri: redirectUri(), guest: true });
      return;
    }
    await runWithOrg(ctx, () => orgRoute(req, res, url, ctx));
    return;
  }

  const ctx = await signedInContext(req, { pathname });
  await runWithOrg(ctx, () => orgRoute(req, res, url, ctx));
}

const ADMIN_ROUTES = [
  /^\/api\/(youtube|linkedin|instagram|x|hashnode|devto|slack|reddit)\/(connect|callback|disconnect)$/,
  /^\/api\/settings$/,
  /^\/api\/instagram\/webhooks\/subscribe$/,
  /^\/api\/org\/connector/,
];

async function orgRoute(req, res, url, ctx) {
  const { pathname } = url;
  if ((req.method !== 'GET' || /\/(connect|callback)$/.test(pathname)) && ADMIN_ROUTES.some((re) => re.test(pathname))) {
    if (!roleAtLeast(ctx.role, 'admin')) {
      if (req.method === 'GET') {
        redirect(res, notice('Only an organisation owner or admin can connect or disconnect accounts.'));
        return;
      }
      requireRole(ctx, 'admin');
    }
  }
  if (req.method === 'GET' && NETWORK_CONNECT.test(pathname)) res.setHeader('Set-Cookie', connectTicketCookie(ctx));
  if (req.method === 'GET' && NETWORK_CALLBACK.test(pathname)) res.setHeader('Set-Cookie', cookieHeader(CONNECT_COOKIE, '', 0));

  if (req.method === 'GET' && pathname === '/api/settings') {
    requireRole(ctx, 'admin');
    sendJson(res, 200, { managed: orgSettingsView(ctx.config), redirectUri: redirectUri() });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/settings') {
    const body = await readJsonBody(req);
    const { values, errors } = normalizeOrgSettings(body.values || {}, ctx.config, body.clear);
    if (errors.length) throw fail(errors[0]);
    const config = await saveOrgConfig(ctx.org.id, { ...values, CONNECTOR_TOKEN: ctx.config.CONNECTOR_TOKEN });
    sendJson(res, 200, { ok: true, managed: orgSettingsView(config) });
    return;
  }

  // Members, roles, invites, and the organisation's name are managed in Clerk.
  if (req.method === 'GET' && pathname === '/api/org') {
    sendJson(res, 200, { org: ctx.org, role: ctx.role });
    return;
  }

  if (pathname.startsWith('/api/email/')) {
    await emailRoute(req, res, pathname, ctx);
    return;
  }

  if (req.method === 'GET' && pathname === '/api/extension/runs') {
    sendJson(res, 200, await loadExtensionRuns(ctx.user?.id));
    return;
  }

  if (req.method === 'PUT' && pathname === '/api/extension/runs') {
    sendJson(res, 200, await mergeExtensionRuns(ctx.user?.id, await readJsonBody(req)));
    return;
  }

  if (req.method === 'POST' && pathname === '/api/org/connector/rotate') {
    const config = await rotateConnectorToken(ctx.org.id);
    await runWithOrg({ ...ctx, config }, async () => sendJson(res, 200, { grok: connectorDetails() }));
    return;
  }

  if (req.method === 'GET' && pathname === '/api/connectors') {
    const [youtube, linkedin, instagram, x, hashnode, devto, slack, reddit] = await Promise.all([
      youtubeStatus(),
      linkedinStatus(),
      instagramStatus(),
      xStatus(),
      hashnodeStatus(),
      devtoStatus(),
      slackStatus(),
      redditStatus(),
    ]);
    // The URLs carry the organisation's connector token, so only admins see them.
    const grok = roleAtLeast(currentContext().role, 'admin') ? connectorDetails() : { ...connectorDetails(), mcpUrl: '', claudeUrl: '' };
    sendJson(res, 200, {
      youtube: {
        ...youtube,
        analytics: true,
        appReady: Boolean(cfg.YOUTUBE_CLIENT_ID && cfg.YOUTUBE_CLIENT_SECRET),
        redirectUri: redirectUri(),
      },
      linkedin: {
        ...linkedin,
        appReady: Boolean(cfg.LINKEDIN_CLIENT_ID && cfg.LINKEDIN_CLIENT_SECRET),
        redirectUri: linkedinRedirectUri(),
      },
      instagram: {
        ...instagram,
        appReady: Boolean(cfg.INSTAGRAM_APP_ID && cfg.INSTAGRAM_APP_SECRET),
        redirectUri: instagramRedirectUri(),
        needsPublicUrl: !cfg.MCP_PUBLIC_URL,
        webhook: roleAtLeast(ctx.role, 'admin')
          ? { url: instagramWebhookUrl(), verifyToken: instagramVerifyToken() }
          : null,
      },
      x: {
        ...x,
        appReady: Boolean(cfg.X_CLIENT_ID),
        redirectUri: xRedirectUri(),
      },
      hashnode: {
        ...hashnode,
        analytics: true,
        appReady: Boolean(cfg.HASHNODE_TOKEN),
        redirectUri: '',
      },
      devto: {
        ...devto,
        analytics: true,
        appReady: Boolean(cfg.DEVTO_API_KEY),
        redirectUri: '',
      },
      slack: {
        ...slack,
        analytics: true,
        appReady: Boolean(cfg.SLACK_BOT_TOKEN),
        redirectUri: '',
        defaultChannel: cfg.SLACK_DEFAULT_CHANNEL || '',
        manifest: JSON.stringify(SLACK_MANIFEST, null, 2),
      },
      reddit: {
        ...reddit,
        analytics: true,
        appReady: Boolean(cfg.REDDIT_CLIENT_ID && cfg.REDDIT_CLIENT_SECRET),
        redirectUri: redditRedirectUri(),
      },
      grok,
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/youtube/videos') {
    const videos = await listChannelVideos(15);
    const analyses = await listAnalyses();
    const latest = new Map();
    for (const item of analyses) {
      if (item.videoId && !latest.has(item.videoId)) latest.set(item.videoId, item.analysis);
    }
    sendJson(res, 200, {
      videos: videos.map((video) => ({ ...video, analysis: latest.get(video.id) || '' })),
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/youtube/analyze') {
    const body = await readJsonBody(req);
    sendJson(res, 200, { review: await analyzeVideo(body.videoId, { provider: body.provider }) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/youtube/update') {
    const body = await readJsonBody(req);
    sendJson(res, 200, {
      video: await updateVideo({
        videoId: body.videoId,
        title: body.title,
        description: body.description,
        tags: body.tags,
        privacyStatus: body.privacyStatus,
      }),
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/youtube/status') {
    const status = await youtubeStatus();
    sendJson(res, 200, { ...status, redirectUri: redirectUri(), appReady: Boolean(cfg.YOUTUBE_CLIENT_ID && cfg.YOUTUBE_CLIENT_SECRET) });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/youtube/connect') {
    try {
      redirect(res, await beginConnect());
    } catch (err) {
      redirect(res, notice(err.message));
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/youtube/callback') {
    const error = url.searchParams.get('error');
    if (error) {
      redirect(res, notice(error === 'access_denied' ? 'YouTube connection was cancelled.' : 'YouTube did not connect.'));
      return;
    }
    try {
      const channel = await finishConnect(url.searchParams.get('code') || '', url.searchParams.get('state') || '');
      redirect(res, notice(`Connected ${channel?.title || 'your YouTube channel'}.`));
    } catch (err) {
      console.error(`YouTube callback failed: ${err.message}`);
      redirect(res, notice(err.message));
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/youtube/disconnect') {
    await disconnectYoutube();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/linkedin/status') {
    const status = await linkedinStatus();
    sendJson(res, 200, {
      ...status,
      redirectUri: linkedinRedirectUri(),
      appReady: Boolean(cfg.LINKEDIN_CLIENT_ID && cfg.LINKEDIN_CLIENT_SECRET),
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/linkedin/connect') {
    try {
      redirect(res, await beginLinkedinConnect());
    } catch (err) {
      redirect(res, notice(err.message));
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/linkedin/callback') {
    const error = url.searchParams.get('error');
    if (error) {
      const detail = url.searchParams.get('error_description') || error;
      let message = `LinkedIn did not connect: ${detail}`;
      if (error === 'access_denied') message = 'LinkedIn connection was cancelled.';
      else if (error === 'unauthorized_scope_error') {
        message = 'LinkedIn app is missing products. In the LinkedIn developer portal, add "Sign In with LinkedIn using OpenID Connect" and "Share on LinkedIn" to this app, then connect again.';
      }
      console.error(`LinkedIn callback error: ${error}`);
      redirect(res, notice(message));
      return;
    }
    try {
      const profile = await finishLinkedinConnect(url.searchParams.get('code') || '', url.searchParams.get('state') || '');
      redirect(res, notice(`Connected ${profile?.title || 'LinkedIn'}.`));
    } catch (err) {
      console.error(`LinkedIn callback failed: ${err.message}`);
      redirect(res, notice(err.message));
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/linkedin/comment') {
    const body = await readJsonBody(req);
    sendJson(res, 201, { comment: await commentLinkedin({ post: body.post, text: body.text }) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/linkedin/disconnect') {
    await disconnectLinkedin();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/instagram/status') {
    const status = await instagramStatus();
    sendJson(res, 200, {
      ...status,
      redirectUri: instagramRedirectUri(),
      appReady: Boolean(cfg.INSTAGRAM_APP_ID && cfg.INSTAGRAM_APP_SECRET),
      needsPublicUrl: !cfg.MCP_PUBLIC_URL,
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/instagram/connect') {
    try {
      redirect(res, await beginInstagramConnect());
    } catch (err) {
      redirect(res, notice(err.message));
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/instagram/callback') {
    const error = url.searchParams.get('error') || url.searchParams.get('error_reason');
    if (error) {
      redirect(res, notice(error === 'access_denied' || error === 'user_denied' ? 'Instagram connection was cancelled.' : 'Instagram did not connect.'));
      return;
    }
    try {
      const account = await finishInstagramConnect(url.searchParams.get('code') || '', url.searchParams.get('state') || '');
      redirect(res, notice(`Connected ${account?.title || 'Instagram'}.`));
    } catch (err) {
      console.error(`Instagram callback failed: ${err.message}`);
      redirect(res, notice(err.message));
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/instagram/events') {
    sendJson(res, 200, { events: await listInstagramEvents() });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/instagram/webhooks/subscribe') {
    const body = await readJsonBody(req);
    const fields = await subscribeInstagramWebhooks(Array.isArray(body.fields) ? body.fields : undefined);
    sendJson(res, 200, { ok: true, fields });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/instagram/disconnect') {
    await disconnectInstagram();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/x/status') {
    const status = await xStatus();
    sendJson(res, 200, { ...status, redirectUri: xRedirectUri(), appReady: Boolean(cfg.X_CLIENT_ID) });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/x/connect') {
    try {
      redirect(res, await beginXConnect());
    } catch (err) {
      redirect(res, notice(err.message));
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/x/callback') {
    const error = url.searchParams.get('error');
    if (error) {
      const detail = url.searchParams.get('error_description') || error;
      console.error(`X callback error: ${error}`);
      redirect(res, notice(error === 'access_denied' ? 'X connection was cancelled.' : `X did not connect: ${detail}`));
      return;
    }
    try {
      const account = await finishXConnect(url.searchParams.get('code') || '', url.searchParams.get('state') || '');
      redirect(res, notice(`Connected ${account?.title || 'X'}.`));
    } catch (err) {
      console.error(`X callback failed: ${err.message}`);
      redirect(res, notice(err.message));
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/x/reply') {
    const body = await readJsonBody(req);
    sendJson(res, 201, { reply: await replyX({ post: body.post, text: body.text }) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/x/delete') {
    const body = await readJsonBody(req);
    sendJson(res, 200, await deleteX(body.post));
    return;
  }

  if (req.method === 'GET' && pathname === '/api/hashnode/status') {
    sendJson(res, 200, { ...(await hashnodeStatus()), appReady: Boolean(cfg.HASHNODE_TOKEN) });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/hashnode/connect') {
    try {
      const account = await connectHashnode();
      redirect(res, notice(`Connected ${account.publication.title || account.title || 'Hashnode'}.`));
    } catch (err) {
      console.error(`Hashnode connect failed: ${err.message}`);
      redirect(res, notice(err.message));
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/hashnode/posts') {
    sendJson(res, 200, { posts: await listHashnodePosts(Number(url.searchParams.get('limit')) || 20) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/hashnode/update') {
    const body = await readJsonBody(req);
    sendJson(res, 200, { post: await updateHashnode(body) });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/devto/status') {
    sendJson(res, 200, { ...(await devtoStatus()), appReady: Boolean(cfg.DEVTO_API_KEY) });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/devto/connect') {
    try {
      const account = await connectDevto();
      redirect(res, notice(`Connected DEV as ${account.organization ? `${account.organization.name} (@${account.username})` : `@${account.username}`}.`));
    } catch (err) {
      console.error(`DEV connect failed: ${err.message}`);
      redirect(res, notice(err.message));
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/devto/posts') {
    sendJson(res, 200, { posts: await listDevtoPosts(Number(url.searchParams.get('limit')) || 20) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/devto/update') {
    const body = await readJsonBody(req);
    sendJson(res, 200, { post: await updateDevto(body) });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/slack/status') {
    sendJson(res, 200, { ...(await slackStatus()), appReady: Boolean(cfg.SLACK_BOT_TOKEN) });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/slack/connect') {
    try {
      const account = await connectSlack();
      redirect(res, notice(`Connected ${account.title || 'Slack'}.`));
    } catch (err) {
      console.error(`Slack connect failed: ${err.message}`);
      redirect(res, notice(err.message));
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/slack/channels') {
    sendJson(res, 200, { channels: await listSlackChannels({ fresh: url.searchParams.get('fresh') === '1' }) });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/slack/stats') {
    sendJson(res, 200, { posts: await slackStats(20) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/slack/reply') {
    const body = await readJsonBody(req);
    sendJson(res, 201, { reply: await replySlack({ post: body.post, text: body.text }) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/slack/disconnect') {
    await disconnectSlack();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/reddit/status') {
    const status = await redditStatus();
    sendJson(res, 200, {
      ...status,
      redirectUri: redditRedirectUri(),
      appReady: Boolean(cfg.REDDIT_CLIENT_ID && cfg.REDDIT_CLIENT_SECRET),
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/reddit/connect') {
    try {
      redirect(res, await beginRedditConnect());
    } catch (err) {
      redirect(res, notice(err.message));
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/reddit/callback') {
    const error = url.searchParams.get('error');
    if (error) {
      console.error(`Reddit callback error: ${error}`);
      redirect(res, notice(error === 'access_denied' ? 'Reddit connection was cancelled.' : `Reddit did not connect: ${error}`));
      return;
    }
    try {
      const account = await finishRedditConnect(url.searchParams.get('code') || '', url.searchParams.get('state') || '');
      redirect(res, notice(`Connected ${account?.title || 'Reddit'}.`));
    } catch (err) {
      console.error(`Reddit callback failed: ${err.message}`);
      redirect(res, notice(err.message));
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/reddit/subreddits') {
    sendJson(res, 200, { subreddits: await listRedditSubreddits() });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/reddit/subreddit') {
    sendJson(res, 200, { subreddit: await subredditDetails(url.searchParams.get('name') || '') });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/reddit/stats') {
    sendJson(res, 200, { posts: await redditStats(25) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/reddit/comment') {
    const body = await readJsonBody(req);
    sendJson(res, 201, { comment: await commentReddit({ post: body.post, text: body.text }) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/reddit/track') {
    const body = await readJsonBody(req);
    sendJson(res, 201, { post: await trackRedditPost({ link: body.link, title: body.title, text: body.text }) });
    return;
  }

  // Reddit leads: anyone in the organisation can save and update them (the extension syncs its own
  // here); deleting is for admins, like deleting email leads.
  if (pathname === '/api/reddit/leads') {
    if (req.method === 'GET') {
      sendJson(res, 200, { leads: await listRedditLeads({ status: url.searchParams.get('status') || undefined }) });
      return;
    }
    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const source = body.source === 'extension' ? 'extension' : 'dashboard';
      sendJson(res, 200, await saveRedditLeads(Array.isArray(body.leads) ? body.leads : [body], source));
      return;
    }
  }
  const leadMatch = pathname.match(/^\/api\/reddit\/leads\/([a-f0-9]{16})$/);
  if (leadMatch && req.method === 'PATCH') {
    sendJson(res, 200, { lead: await updateRedditLead(leadMatch[1], await readJsonBody(req)) });
    return;
  }
  if (leadMatch && req.method === 'DELETE') {
    requireRole(currentContext(), 'admin');
    sendJson(res, 200, await deleteRedditLead(leadMatch[1]));
    return;
  }

  if (req.method === 'GET' && pathname === '/api/reddit/search') {
    sendJson(res, 200, await searchReddit({ query: url.searchParams.get('q') || '', subreddit: url.searchParams.get('subreddit') || '', sort: url.searchParams.get('sort') || undefined, time: url.searchParams.get('time') || undefined }));
    return;
  }

  if (req.method === 'POST' && pathname === '/api/reddit/disconnect') {
    await disconnectReddit();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/devto/disconnect') {
    await disconnectDevto();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/hashnode/disconnect') {
    await disconnectHashnode();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/x/disconnect') {
    await disconnectX();
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/media') {
    sendJson(res, 200, { media: await listMedia() });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/media') {
    const name = filenameFrom(req);
    const kind = videoKind(name, req.headers['content-type']);
    if (!kind) throw fail('Use an mp4, mov, or webm file.');
    const buffer = await readBody(req, maxVideoBytes());
    if (!buffer.length) throw fail('That video file is empty.');
    const media = await createMedia({ buffer, name, mime: kind.mime, source: 'upload' });
    sendJson(res, 201, { media });
    return;
  }

  const mediaMatch = pathname.match(/^\/api\/media\/([0-9a-f-]{36})$/i);
  if (req.method === 'GET' && mediaMatch) {
    await serveMedia(req, res, mediaMatch[1]);
    return;
  }

  // The title, the read-along script, and the posts a video is linked to. Any member can change these.
  if (req.method === 'PATCH' && mediaMatch) {
    const body = await readJsonBody(req);
    const patch = {};
    if (body.title !== undefined) patch.title = body.title;
    if (body.script !== undefined) patch.script = body.script;
    if (body.postIds !== undefined) patch.postIds = body.postIds;
    if (!(await updateMedia(mediaMatch[1], patch))) throw fail('That video is not in the library.', 404);
    sendJson(res, 200, { media: (await listMedia()).find((item) => item.id === mediaMatch[1]) });
    return;
  }

  if (req.method === 'DELETE' && mediaMatch) {
    requireRole(currentContext(), 'admin');
    if (!(await deleteMedia(mediaMatch[1]))) throw fail('That video is not in the library.', 404);
    sendJson(res, 200, { ok: true });
    return;
  }

  // A recorded take laid over the video: voice only, or voice with the camera picture as an inset.
  // The result is a new video.
  const voiceMatch = pathname.match(/^\/api\/media\/([0-9a-f-]{36})\/voice$/i);
  if (req.method === 'POST' && voiceMatch) {
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!/^(audio|video)\/(webm|mp4|ogg|wav|x-wav|mpeg)$/.test(type)) throw fail('Send the recording as audio (webm, mp4, ogg, wav, or mp3).');
    const audio = await readBody(req, MAX_VOICE_BYTES);
    const media = await addVoiceToMedia({
      id: voiceMatch[1],
      audio,
      offset: Number(url.searchParams.get('offset') || 0),
      keepOriginal: url.searchParams.get('keep') === '1',
      // Background noise is taken out of the recording unless the person switched that off.
      clean: url.searchParams.get('clean') !== '0',
      // A camera take: where the person's picture goes (see cameraBox for the units).
      camera: url.searchParams.get('cam') === '1'
        ? { x: url.searchParams.get('x'), y: url.searchParams.get('y'), size: url.searchParams.get('size'), shape: url.searchParams.get('shape'), border: url.searchParams.get('rim') !== '0' }
        : null,
    });
    sendJson(res, 201, { media: (await listMedia()).find((item) => item.id === media.id) });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/posts') {
    sendJson(res, 200, { posts: await listPosts() });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/posts') {
    const body = await readJsonBody(req);
    const network = String(body.network || 'youtube').toLowerCase();
    let post;
    if (network === 'linkedin') {
      post = await publishLinkedin({
        mediaId: body.mediaId,
        commentary: body.description || body.title,
        title: body.title,
        linkUrl: body.linkUrl,
        linkTitle: body.linkTitle,
        source: 'manual',
      });
    } else if (network === 'instagram') {
      post = await publishInstagramReel({
        mediaId: body.mediaId,
        caption: body.description || body.title,
        title: body.title,
        source: 'manual',
      });
    } else if (network === 'slack') {
      post = await postSlack({
        channel: body.channel,
        text: body.description || body.title,
        title: body.title,
        mediaId: body.mediaId || '',
        source: 'manual',
      });
    } else if (network === 'hashnode') {
      post = await publishHashnode({
        title: body.title,
        subtitle: body.subtitle,
        content: body.description,
        tags: body.tags,
        coverImageUrl: body.coverImageUrl,
        canonicalUrl: body.canonicalUrl,
        draft: Boolean(body.draft),
        source: 'manual',
      });
    } else if (network === 'devto') {
      post = await publishDevto({
        title: body.title,
        content: body.description,
        tags: body.tags,
        description: body.subtitle,
        coverImageUrl: body.coverImageUrl,
        canonicalUrl: body.canonicalUrl,
        series: body.series,
        aiDisclosure: body.aiDisclosure,
        draft: Boolean(body.draft),
        source: 'manual',
      });
    } else if (network === 'reddit') {
      post = await submitReddit({
        subreddit: body.subreddit,
        title: body.title,
        text: body.description,
        url: body.url,
        flairId: body.flairId,
        flairText: body.flairText,
        nsfw: Boolean(body.nsfw),
        spoiler: Boolean(body.spoiler),
        source: 'manual',
      });
    } else if (network === 'x') {
      post = await publishX({
        mediaId: body.mediaId || '',
        text: body.description || body.title,
        title: body.title,
        source: 'manual',
      });
    } else {
      post = await publishShort({
        mediaId: body.mediaId,
        title: body.title,
        description: body.description,
        tags: body.tags,
        privacyStatus: body.privacyStatus,
        madeForKids: Boolean(body.madeForKids),
        source: 'manual',
      });
    }
    sendJson(res, 201, { post });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/agent/history') {
    sendJson(res, 200, await loadHistory());
    return;
  }

  if (req.method === 'DELETE' && pathname === '/api/agent/history') {
    await clearHistory();
    sendJson(res, 200, { ok: true });
    return;
  }

  // Conversations: the person's Brew chats and extension runs in one list, shared with the extension.
  if (req.method === 'GET' && pathname === '/api/conversations') {
    if (!ctx.user?.id) throw fail('Sign in to see your conversations.', 401);
    sendJson(res, 200, { conversations: await listConversations(ctx.user.id) });
    return;
  }

  const conversation = pathname.match(/^\/api\/conversations\/([\w-]{1,64})$/);
  if (conversation && (req.method === 'GET' || req.method === 'DELETE')) {
    if (!ctx.user?.id) throw fail('Sign in to see your conversations.', 401);
    if (req.method === 'DELETE') {
      await deleteConversation(ctx.user.id, conversation[1]);
      sendJson(res, 200, { ok: true });
      return;
    }
    const found = await getConversation(ctx.user.id, conversation[1]);
    if (!found) throw fail('That conversation is gone.', 404);
    const { run, ...rest } = found;
    sendJson(res, 200, { conversation: rest });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/agent/message') {
    const body = await readJsonBody(req);
    // Signed-in people get their own conversations (chatId); a new one can start from another
    // conversation's transcript (resumeFrom). Without a user, Brew keeps the organisation's shared chat.
    const userId = ctx.user?.id || '';
    const chatId = userId ? String(body.chatId || randomUUID()) : '';
    if (chatId && !/^[\w-]{1,64}$/.test(chatId)) throw fail('Unknown conversation.');
    if (body.chatId) {
      // Only the person's own Brew chats continue in place; anything else starts a new chat from it.
      const existing = await getConversation(userId, chatId);
      if (existing && existing.source !== 'dashboard') throw fail('Continue that conversation as a new chat.', 409);
    }
    const busyKey = userId ? `${ctx.org.id}:${userId}` : ctx.org.id;
    if (busyOrgs.has(busyKey)) throw fail(userId ? 'Brew is already working on one of your requests.' : 'Brew is already working on a request for this organisation.', 409);
    const resumeFrom = userId && body.resumeFrom ? String(body.resumeFrom) : '';
    const resume = resumeFrom && /^[\w-]{1,64}$/.test(resumeFrom) ? await conversationTranscript(userId, resumeFrom) : '';
    // The Grok/Claude/OpenAI tab the message was written in; omitted means the organisation's default.
    const provider = body.provider == null || body.provider === '' ? undefined : String(body.provider);
    if (provider !== undefined && !AGENT_PROVIDERS.includes(provider)) throw fail('Assistant must be grok, claude, or openai.');
    const text = String(body.text || '').trim();
    if (text.length > 8000) throw fail('That message is too long.');
    const mediaId = body.mediaId ? String(body.mediaId) : '';
    if (!text && !mediaId) throw fail('Write a message or attach a video.');
    busyOrgs.add(busyKey);
    const controller = new AbortController();
    req.on('aborted', () => controller.abort());
    let started = false;
    let heartbeat = null;
    const send = (event, data) => {
      if (!started || res.writableEnded || controller.signal.aborted) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    try {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      started = true;
      if (chatId) send('chat', { id: chatId });
      // Proxies such as Cloudflare drop a response that stays silent for about 100 seconds; clip generation takes longer.
      heartbeat = setInterval(() => {
        if (!res.writableEnded) res.write(': keepalive\n\n');
      }, 20000);
      await runAgent({
        text,
        mediaId,
        privacyStatus: body.privacyStatus,
        madeForKids: Boolean(body.madeForKids),
        provider,
        send,
        signal: controller.signal,
        chat: chatId ? { userId, id: chatId, resume } : undefined,
      });
      send('done', { ok: true });
    } catch (err) {
      if (!started) throw err;
      send('error', { error: err.message || `${agentName(provider)} could not finish that.` });
    } finally {
      clearInterval(heartbeat);
      busyOrgs.delete(busyKey);
      if (started && !res.writableEnded) res.end();
    }
    return;
  }

  sendJson(res, 404, { error: 'Not found.' });
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const tryListen = (attempt) => {
      const onError = (err) => {
        server.off('listening', onListening);
        if (err.code === 'EADDRINUSE' && attempt < 25) {
          setTimeout(() => tryListen(attempt + 1), 100);
          return;
        }
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    };
    tryListen(0);
  });
}

// Leads and campaigns. Members can add leads and draft campaigns; importing a list, deleting, and
// sending are for admins, because they mail many people in the organisation's name.
async function emailRoute(req, res, pathname, ctx) {
  const admin = () => requireRole(ctx, 'admin');
  const lead = pathname.match(/^\/api\/email\/leads\/([a-f0-9]{16})$/);
  const campaign = pathname.match(/^\/api\/email\/campaigns\/([a-f0-9]{16})(?:\/(send|retry|test|banner|analytics))?$/);

  if (req.method === 'GET' && pathname === '/api/email/status') {
    const leads = await listLeads();
    const counts = { total: leads.length, subscribed: leads.filter((l) => l.status === 'subscribed').length };
    const canManage = roleAtLeast(ctx.role, 'admin');
    sendJson(res, 200, {
      ...emailStatus(),
      counts,
      webhookSet: Boolean(cfg.RESEND_WEBHOOK_SECRET),
      webhookUrl: canManage ? `${publicOrigin() || appUrl()}/webhooks/resend/${ctx.org.id}` : '',
    });
    return;
  }
  if (req.method === 'POST' && pathname === '/api/email/verify') {
    admin();
    return sendJson(res, 200, await verifyEmailConnection());
  }
  if (req.method === 'POST' && pathname === '/api/email/test') {
    admin();
    const body = await readJsonBody(req);
    return sendJson(res, 200, await sendSettingsTest(body.to));
  }
  if (req.method === 'GET' && pathname === '/api/email/leads') return sendJson(res, 200, { leads: await listLeads() });
  if (req.method === 'POST' && pathname === '/api/email/leads') return sendJson(res, 201, { lead: await addLead(await readJsonBody(req)) });
  if (req.method === 'POST' && pathname === '/api/email/leads/import') {
    admin();
    return sendJson(res, 200, await importLeads(await readJsonBody(req)));
  }
  if (req.method === 'POST' && pathname === '/api/email/leads/delete') {
    admin();
    const body = await readJsonBody(req);
    await deleteLeads((Array.isArray(body.ids) ? body.ids : []).filter(isEmailId));
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === 'PATCH' && lead) return sendJson(res, 200, { lead: await updateLead(lead[1], await readJsonBody(req)) });

  if (req.method === 'GET' && pathname === '/api/email/campaigns') return sendJson(res, 200, { campaigns: await listCampaigns() });
  if (req.method === 'POST' && pathname === '/api/email/campaigns') return sendJson(res, 201, { campaign: await saveCampaign('', await readJsonBody(req)) });
  if (campaign && !campaign[2]) {
    if (req.method === 'GET') return sendJson(res, 200, await campaignDetails(campaign[1]));
    if (req.method === 'PATCH') return sendJson(res, 200, { campaign: await saveCampaign(campaign[1], await readJsonBody(req)) });
    if (req.method === 'DELETE') {
      admin();
      await deleteCampaign(campaign[1]);
      return sendJson(res, 200, { ok: true });
    }
  }
  if (req.method === 'POST' && campaign?.[2] === 'send') {
    admin();
    return sendJson(res, 200, await sendCampaignChunk(campaign[1]));
  }
  if (req.method === 'POST' && campaign?.[2] === 'retry') {
    admin();
    return sendJson(res, 200, await retryFailed(campaign[1]));
  }
  if (req.method === 'POST' && campaign?.[2] === 'test') {
    admin();
    const body = await readJsonBody(req);
    return sendJson(res, 200, await sendTest(campaign[1], body.to));
  }
  if (req.method === 'GET' && campaign?.[2] === 'analytics') {
    return sendJson(res, 200, await campaignAnalytics(campaign[1]));
  }
  if (campaign?.[2] === 'banner') {
    if (req.method === 'GET') {
      const file = await readCampaignBanner(campaign[1]);
      if (!file) throw fail('No banner uploaded for this campaign.', 404);
      res.writeHead(200, {
        'Content-Type': file.mime,
        'Content-Length': file.buffer.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(file.buffer);
      return;
    }
    if (req.method === 'POST') {
      admin();
      const buffer = await readBody(req, BANNER_MAX_BYTES);
      const mime = req.headers['content-type'] || '';
      return sendJson(res, 200, { campaign: await uploadCampaignBanner(campaign[1], buffer, mime) });
    }
    if (req.method === 'DELETE') {
      admin();
      return sendJson(res, 200, { campaign: await clearCampaignBanner(campaign[1]) });
    }
  }

  // A first draft from Grok, Claude, or OpenAI, from a short brief.
  if (req.method === 'POST' && pathname === '/api/email/draft') {
    const body = await readJsonBody(req);
    const brief = String(body.brief || '').trim().slice(0, 4000);
    if (!brief) throw fail('Describe what the email is about.');
    const provider = agentProvider(body.provider);
    const missing = agentKeyMissing(provider);
    if (missing) throw fail(missing);
    const messages = [
      { role: 'system', content: DRAFT_SYSTEM },
      { role: 'user', content: `Organisation: ${ctx.org.name}\nBrief: ${brief}` },
    ];
    const reply = await agentChat(provider, { messages });
    return sendJson(res, 200, { ...parseDraft(reply.content), provider, by: agentName(provider) });
  }

  sendJson(res, 404, { error: 'Not found.' });
}

export async function handleRequest(req, res) {
  try {
    await route(req, res);
  } catch (err) {
    if (res.headersSent) {
      console.error(err);
      return;
    }
    const status = err.status || 500;
    if (status === 500) console.error(err);
    sendJson(res, status, { error: err.message || 'Something went wrong.' });
  }
}

async function main() {
  const values = await loadEnv();
  await ensureData();
  const { host, port, errors, warnings } = normalizeSystem(values);
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exit(1);
  }
  for (const warning of warnings) console.warn(warning);
  if (!clerkConfigured()) {
    console.warn('Sign-in is not set up. Set CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY in .env or the environment, then restart.');
  }
  const server = http.createServer(handleRequest);
  await listen(server, host, port);
  console.log(`Socialbrewery ready at ${appUrl()}`);

  // Finish queued file writes before exiting.
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    server.close();
    server.closeAllConnections?.();
    const timer = setTimeout(() => process.exit(0), 10000);
    enqueue(async () => {}).finally(() => {
      clearTimeout(timer);
      process.exit(0);
    });
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

function runDirectly() {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (runDirectly()) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
