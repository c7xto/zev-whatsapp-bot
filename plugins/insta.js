'use strict';

const axios = require('axios');
const fs    = require('fs');
const path  = require('path');

const API       = 'https://api.sayan-nexuswork.workers.dev/insta?url=';
const DB_FILE   = path.join(process.cwd(), 'database', 'insta.json');
const MAX_ITEMS = 20;
const MAX_BYTES = 64 * 1024 * 1024;
const UA        = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36';

const IG_REGEX = /https?:\/\/(?:www\.)?(?:instagram\.com|instagr\.am)\/(?:p|reels?|tv|stories|share)\/[^\s]+/i;

const VIDEO_EXT = new Set(['mp4', 'mov', 'webm', 'mkv']);
const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic']);

const busy = new Set();

function loadDb() {
  try {
    if (fs.existsSync(DB_FILE)) return { auto: true, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) };
  } catch (_) {}
  return { auto: true };
}

function saveDb(data) {
  try {
    fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
  } catch (_) {}
}

const react = (sock, m, emoji) =>
  sock.sendMessage(m.chat, { react: { text: emoji, key: m.key } }).catch(() => {});

function extractUrl(text) {
  const match = (text || '').match(IG_REGEX);
  return match ? match[0].replace(/[)\]}>.,!?]+$/, '') : null;
}

function errText(e) {
  const code = e?.response?.status || e?.code || 'ERR';
  const body = e?.response?.data;
  const apiMsg = body && typeof body === 'object' ? (body.message || body.error || '') : '';
  const msg = String(apiMsg || e?.message || e || 'unknown error').replace(/https?:\/\/\S+/g, '').trim();
  return `${code}: ${msg}`.slice(0, 300);
}

function asItem(v) {
  if (!v) return null;
  if (typeof v === 'string') return /^https?:\/\//i.test(v) ? { url: v, type: '' } : null;
  if (typeof v === 'object') {
    const u = v.url || v.download || v.downloadUrl || v.download_url || v.link || v.src || v.video || v.image || v.href;
    if (typeof u === 'string' && /^https?:\/\//i.test(u)) {
      return { url: u, type: String(v.type || v.mime || v.mimetype || v.kind || '').toLowerCase() };
    }
  }
  return null;
}

function collectItems(data) {
  const sources = [data?.urls, data?.media, data?.medias, data?.items, data?.result, data?.data, data?.links];
  let items = [];
  for (const src of sources) {
    if (Array.isArray(src)) {
      items = src.map(asItem).filter(Boolean);
      if (items.length) break;
    }
  }
  if (!items.length) {
    const single = Array.isArray(data?.url) ? data.url.map(asItem) : [asItem(data?.url)];
    items = single.filter(Boolean);
  }
  const seen = new Set();
  return items.filter(i => (seen.has(i.url) ? false : seen.add(i.url))).slice(0, MAX_ITEMS);
}

function extOf(link) {
  try {
    const u = new URL(link);
    const token = u.searchParams.get('token');
    if (token) {
      const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
      const e = path.extname(payload.filename || '').slice(1).toLowerCase();
      if (e) return e;
    }
    return path.extname(u.pathname).slice(1).toLowerCase();
  } catch (_) {
    return '';
  }
}

async function getType(item) {
  if (item.type.includes('video')) return 'video';
  if (item.type.includes('image') || item.type.includes('photo')) return 'image';
  const ext = extOf(item.url);
  if (VIDEO_EXT.has(ext)) return 'video';
  if (IMAGE_EXT.has(ext)) return 'image';
  try {
    const head = await axios.head(item.url, { timeout: 10000, headers: { 'User-Agent': UA } });
    if (String(head.headers['content-type'] || '').startsWith('image/')) return 'image';
  } catch (_) {}
  return 'video';
}

async function sendItem(sock, m, item) {
  const type = await getType(item);
  const key = type === 'image' ? 'image' : 'video';
  const res = await axios.get(item.url, {
    responseType: 'arraybuffer',
    timeout: 60000,
    maxContentLength: MAX_BYTES,
    headers: { 'User-Agent': UA }
  });
  await sock.sendMessage(m.chat, { [key]: Buffer.from(res.data) }, { quoted: m });
}

async function download(sock, m, url) {
  const lock = `${m.chat}::${url}`;
  if (busy.has(lock)) return;
  busy.add(lock);

  await react(sock, m, '⏳');
  try {
    const { data } = await axios.get(API + encodeURIComponent(url), {
      timeout: 30000,
      headers: { 'User-Agent': UA }
    });

    if (data?.status !== 'success' && data?.success !== true) {
      throw new Error(data?.message || data?.error || 'api returned no media');
    }

    const items = collectItems(data);
    if (!items.length) {
      throw new Error(`no media in api response (keys: ${Object.keys(data || {}).join(', ')})`);
    }

    const failed = [];
    for (let i = 0; i < items.length; i++) {
      try {
        await sendItem(sock, m, items[i]);
      } catch (e) {
        console.error(`Insta item ${i + 1} error:`, e.message);
        failed.push(`${i + 1}/${items.length} ${errText(e)}`);
      }
    }

    if (failed.length) {
      await react(sock, m, '❌');
      await sock.sendMessage(m.chat, { text: `_instagram error — ${failed.length} of ${items.length} failed_\n_${failed.join('\n')}_` }, { quoted: m }).catch(() => {});
    } else {
      await react(sock, m, '✅');
    }
  } catch (e) {
    console.error('Insta error:', e.message);
    await react(sock, m, '❌');
    await sock.sendMessage(m.chat, { text: `_instagram error ${errText(e)}_` }, { quoted: m }).catch(() => {});
  } finally {
    busy.delete(lock);
  }
}

module.exports = {
  name: 'insta',
  command: ['i', 'insta'],
  category: 'downloader',
  desc: 'Download Instagram posts, reels and stories (auto-detects links)',
  usage: '.i <instagram url>  |  reply to a link with .i  |  .i auto on/off',

  async execute(sock, m, ctx) {
    const { args, reply, isOwner } = ctx;

    if (args[0]?.toLowerCase() === 'auto') {
      const db  = loadDb();
      const opt = args[1]?.toLowerCase();
      if (!opt) return reply(`_instagram auto-detect: ${db.auto ? 'on' : 'off'}_`);
      if (!isOwner) return reply('_owner only_');
      if (opt !== 'on' && opt !== 'off') return reply('_usage: .i auto on | off_');
      db.auto = opt === 'on';
      saveDb(db);
      return reply(`_instagram auto-detect ${db.auto ? 'enabled' : 'disabled'}_`);
    }

    const url = extractUrl(args.join(' ')) || extractUrl(m.quoted?.text) ||
      extractUrl(m.message?.extendedTextMessage?.contextInfo?.quotedMessage?.conversation) ||
      extractUrl(m.message?.extendedTextMessage?.contextInfo?.quotedMessage?.extendedTextMessage?.text);

    if (!url) return reply('_usage: .i <instagram url>  or reply to a link with .i_');

    await download(sock, m, url);
  },

  async handleText(sock, m) {
    try {
      const body = (m.body || '').trim();
      if (!body || body.trimStart().startsWith('>')) return;
      if (!loadDb().auto) return;

      const url = extractUrl(body);
      if (!url) return;

      await download(sock, m, url);
    } catch (_) {}
  }
};