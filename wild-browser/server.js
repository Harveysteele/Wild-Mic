#!/usr/bin/env node
/*
 * Wild Browser — a self-hosted HTML5 browser app with AI tools, extensions,
 * and device pairing. Zero npm dependencies: just `node server.js`.
 *
 * - Serves the browser shell (PWA) from ./public
 * - /proxy?url=...    loads http/https pages so they can render inside the app
 * - /api/extract      returns readable text of a page (for the AI tools)
 * - /api/ai           forwards chat to Anthropic/OpenAI, or uses the built-in
 *                     offline summariser when no API key is set
 * - Pairing: other devices on your network open http://<mac-ip>:8080 and
 *   enter the 6-digit code shown in this terminal (and in the app on the Mac).
 */

'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');
const { URL } = require('url');

const PORT = Number(process.env.PORT || 8080);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const CERT_DIR = path.join(ROOT, 'certs');

fs.mkdirSync(DATA_DIR, { recursive: true });

/* ------------------------------------------------------------------ */
/* Pairing + sessions                                                  */
/* ------------------------------------------------------------------ */

const TOKENS_FILE = path.join(DATA_DIR, 'tokens.json');

function loadTokens() {
  try { return new Map(Object.entries(JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8')))); }
  catch { return new Map(); }
}
function saveTokens() {
  fs.writeFileSync(TOKENS_FILE, JSON.stringify(Object.fromEntries(tokens), null, 2));
}

const tokens = loadTokens(); // token -> { created, ua }
let pairingCode = newPairingCode();
const pairAttempts = new Map(); // ip -> { count, resetAt }

function newPairingCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

function isLoopback(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

function getCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

function isAuthed(req) {
  if (isLoopback(req)) return true;
  const t = getCookie(req, 'wb_token');
  return !!(t && tokens.has(t));
}

function lanUrls() {
  const urls = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal) urls.push(`${SCHEME}://${i.address}:${PORT}`);
    }
  }
  return urls;
}

/* ------------------------------------------------------------------ */
/* Tiny PNG icon generator (so the PWA has real installable icons)     */
/* ------------------------------------------------------------------ */

function crc32(buf) {
  let c, table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  c = -1;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function makeIconPng(size) {
  // RGBA canvas
  const px = Buffer.alloc(size * size * 4);
  const set = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a;
  };
  const s = size / 512; // design on a 512 grid
  // Background: vertical indigo -> violet gradient
  for (let y = 0; y < size; y++) {
    const t = y / size;
    const r = Math.round(49 + t * (124 - 49));
    const g = Math.round(46 + t * (58 - 46));
    const b = Math.round(129 + t * (237 - 129));
    for (let x = 0; x < size; x++) set(x, y, r, g, b);
  }
  // White microphone: capsule body, U ring, stem, base
  const cx = 256, dist = (x, y, px2, py2) => Math.hypot(x - px2, y - py2);
  for (let Y = 0; Y < size; Y++) {
    for (let X = 0; X < size; X++) {
      const x = X / s, y = Y / s;
      let on = false;
      // capsule body: rect 210..302 wide, 130..280 tall, rounded ends
      if (x >= 210 && x <= 302) {
        if (y >= 176 && y <= 234) on = true;
        if (dist(x, y, cx, 176) <= 46) on = true;
        if (dist(x, y, cx, 234) <= 46) on = true;
      }
      // U ring around the capsule
      const d = dist(x, y, cx, 234);
      if (y >= 234 && d >= 82 && d <= 106) on = true;
      // stem
      if (x >= 244 && x <= 268 && y >= 340 && y <= 402) on = true;
      // base
      if (x >= 178 && x <= 334 && y >= 402 && y <= 426) on = true;
      if (on) set(X, Y, 255, 255, 255);
    }
  }
  // Encode PNG (8-bit RGBA, no interlace, filter 0 per scanline)
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function ensureIcons() {
  const dir = path.join(PUBLIC_DIR, 'icons');
  fs.mkdirSync(dir, { recursive: true });
  for (const size of [180, 192, 512]) {
    const file = path.join(dir, `icon-${size}.png`);
    if (!fs.existsSync(file)) fs.writeFileSync(file, makeIconPng(size));
  }
}

/* ------------------------------------------------------------------ */
/* Page fetching (shared by /proxy and /api/extract)                   */
/* ------------------------------------------------------------------ */

const cookieJar = new Map(); // host -> Map(name -> value)

function jarHeader(host) {
  const jar = cookieJar.get(host);
  if (!jar || !jar.size) return null;
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function jarStore(host, setCookies) {
  if (!setCookies) return;
  let jar = cookieJar.get(host);
  if (!jar) cookieJar.set(host, (jar = new Map()));
  for (const line of setCookies) {
    const first = line.split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0) jar.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
  }
}

async function fetchPage(rawUrl, clientHeaders = {}) {
  let url = new URL(rawUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only http and https URLs are supported');
  }
  for (let hop = 0; hop < 6; hop++) {
    const headers = {
      'user-agent': clientHeaders['user-agent'] ||
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
      'accept': clientHeaders['accept'] || 'text/html,application/xhtml+xml,*/*;q=0.8',
      'accept-language': clientHeaders['accept-language'] || 'en-AU,en;q=0.9',
    };
    const cookie = jarHeader(url.host);
    if (cookie) headers.cookie = cookie;

    const res = await fetch(url, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(20000),
    });
    jarStore(url.host, res.headers.getSetCookie ? res.headers.getSetCookie() : null);

    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location'), url);
      await res.arrayBuffer().catch(() => {});
      continue;
    }
    const contentType = res.headers.get('content-type') || 'application/octet-stream';
    const body = Buffer.from(await res.arrayBuffer());
    return { url: url.href, status: res.status, contentType, body };
  }
  throw new Error('Too many redirects');
}

/* Script injected into every proxied HTML page. The page is served from our
 * origin, so the shell can also reach into it directly (same-origin). */
function bridgeScript(pageUrl) {
  return `<script>(function(){
var WB_URL=${JSON.stringify(pageUrl)};
function tell(m){try{parent.postMessage(m,'*')}catch(e){}}
document.addEventListener('click',function(e){
  var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;
  if(!a)return;
  var h=a.getAttribute('href')||'';
  if(h.slice(0,1)==='#'||h.slice(0,11)==='javascript:')return;
  e.preventDefault();
  tell({wb:'navigate',url:a.href});
},true);
document.addEventListener('submit',function(e){
  var f=e.target;
  if(!f||String(f.method).toLowerCase()==='post')return;
  e.preventDefault();
  var u=new URL(f.action||WB_URL,WB_URL);
  var fd=new FormData(f);
  fd.forEach(function(v,k){if(typeof v==='string')u.searchParams.set(k,v)});
  tell({wb:'navigate',url:u.href});
},true);
function announce(){tell({wb:'loaded',url:WB_URL,title:document.title||WB_URL})}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',announce);else announce();
window.addEventListener('load',announce);
})();</script>`;
}

function injectIntoHtml(html, pageUrl) {
  const inject = `<base href="${pageUrl.replace(/"/g, '&quot;')}">` + bridgeScript(pageUrl);
  const headMatch = html.match(/<head[^>]*>/i);
  if (headMatch) {
    const i = headMatch.index + headMatch[0].length;
    return html.slice(0, i) + inject + html.slice(i);
  }
  return inject + html;
}

function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*/g, '\n')
    .trim();
}

/* ------------------------------------------------------------------ */
/* Offline summariser (used when no AI API key is configured)          */
/* ------------------------------------------------------------------ */

function summarizeText(text, maxSentences = 6) {
  const sentences = text.replace(/\s+/g, ' ').match(/[^.!?]+[.!?]+/g) || [text.slice(0, 400)];
  if (sentences.length <= maxSentences) return sentences.join(' ').trim();
  const freq = Object.create(null);
  const words = text.toLowerCase().match(/[a-z']{4,}/g) || [];
  for (const w of words) freq[w] = (freq[w] || 0) + 1;
  const scored = sentences.map((s, i) => {
    const ws = s.toLowerCase().match(/[a-z']{4,}/g) || [];
    const score = ws.reduce((sum, w) => sum + (freq[w] || 0), 0) / (ws.length || 1);
    return { s: s.trim(), i, score };
  });
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, maxSentences)
    .sort((a, b) => a.i - b.i)
    .map((x) => x.s)
    .join(' ');
}

/* ------------------------------------------------------------------ */
/* AI providers                                                        */
/* ------------------------------------------------------------------ */

/* Providers that speak the OpenAI chat-completions format. */
const OPENAI_COMPAT = {
  openai: {
    url: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-4o-mini', keyName: 'OpenAI', keyFrom: 'platform.openai.com',
  },
  groq: {
    url: 'https://api.groq.com/openai/v1/chat/completions',
    model: 'llama-3.3-70b-versatile', keyName: 'Groq', keyFrom: 'console.groq.com (free tier)',
  },
  openrouter: {
    url: 'https://openrouter.ai/api/v1/chat/completions',
    model: 'meta-llama/llama-3.3-70b-instruct:free', keyName: 'OpenRouter', keyFrom: 'openrouter.ai (has free models)',
  },
  pollinations: {
    url: 'https://text.pollinations.ai/openai',
    model: 'openai', noKey: true,
  },
  ollama: {
    url: 'http://localhost:11434/v1/chat/completions',
    model: 'llama3.2', noKey: true,
  },
};

async function callAI({ provider, apiKey, model, system, messages }) {
  if (provider === 'anthropic') {
    if (!apiKey) throw new Error('Add your Anthropic API key in Settings (console.anthropic.com)');
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: model || 'claude-sonnet-5',
        max_tokens: 1024,
        system: system || undefined,
        messages,
      }),
      signal: AbortSignal.timeout(60000),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || `Anthropic error ${res.status}`);
    return data.content?.map((c) => c.text || '').join('') || '';
  }

  if (provider === 'gemini') {
    if (!apiKey) throw new Error('Add your Google Gemini API key in Settings (free at aistudio.google.com)');
    const m = model || 'gemini-2.0-flash';
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          ...(system ? { system_instruction: { parts: [{ text: system }] } } : {}),
          contents: messages.map((x) => ({
            role: x.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: x.content }],
          })),
        }),
        signal: AbortSignal.timeout(60000),
      }
    );
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || `Gemini error ${res.status}`);
    return data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  }

  const compat = OPENAI_COMPAT[provider];
  if (compat) {
    if (!compat.noKey && !apiKey) {
      throw new Error(`Add your ${compat.keyName} API key in Settings (${compat.keyFrom})`);
    }
    const headers = { 'content-type': 'application/json' };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    let res;
    try {
      res = await fetch(compat.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: model || compat.model,
          messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages],
        }),
        signal: AbortSignal.timeout(60000),
      });
    } catch (e) {
      if (provider === 'ollama') {
        throw new Error('Couldn\'t reach Ollama at localhost:11434 — is the Ollama app running on the Mac Mini?');
      }
      throw e;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error?.message || `${provider} error ${res.status}`);
    return data.choices?.[0]?.message?.content || '';
  }

  // Offline fallback: extractive summary of the last user message.
  const last = messages[messages.length - 1]?.content || '';
  return (
    'Offline AI (no API key set — pick a provider in Settings for full answers):\n\n' +
    summarizeText(last)
  );
}

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                        */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'cache-control': 'no-store', ...headers });
  res.end(body);
}
function sendJson(res, status, obj) {
  send(res, status, JSON.stringify(obj), { 'content-type': 'application/json' });
}

function serveStatic(res, urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  const file = path.join(PUBLIC_DIR, path.normalize(rel));
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, 'Forbidden');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found');
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    send(res, 200, data, { 'content-type': type });
  });
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/* ------------------------------------------------------------------ */
/* Request handler                                                     */
/* ------------------------------------------------------------------ */

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;

  /* ---- endpoints that never need pairing ---- */

  if (p === '/api/pair' && req.method === 'POST') {
    const ip = req.socket.remoteAddress || '?';
    const now = Date.now();
    let att = pairAttempts.get(ip);
    if (!att || att.resetAt < now) att = { count: 0, resetAt: now + 60000 };
    att.count++;
    pairAttempts.set(ip, att);
    if (att.count > 5) return sendJson(res, 429, { error: 'Too many attempts — wait a minute.' });

    let body;
    try { body = JSON.parse(await readBody(req)); } catch { body = {}; }
    if (String(body.code || '') !== pairingCode) {
      return sendJson(res, 403, { error: 'Wrong code. Check the code shown on the Mac Mini.' });
    }
    const token = crypto.randomBytes(24).toString('hex');
    tokens.set(token, { created: new Date().toISOString(), ua: req.headers['user-agent'] || '' });
    saveTokens();
    res.setHeader(
      'set-cookie',
      `wb_token=${token}; Path=/; Max-Age=${180 * 24 * 3600}; SameSite=Lax; HttpOnly`
    );
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/pair' || p === '/pair.html') return serveStatic(res, '/pair.html');
  if (p.startsWith('/icons/') || p === '/manifest.webmanifest') return serveStatic(res, p);

  /* ---- everything else requires localhost or a paired device ---- */

  if (!isAuthed(req)) {
    if (p.startsWith('/api/')) return sendJson(res, 401, { error: 'Not paired' });
    res.writeHead(302, { location: '/pair' });
    return res.end();
  }

  if (p === '/api/pairing-info') {
    if (!isLoopback(req)) return sendJson(res, 403, { error: 'Only visible on the Mac Mini itself' });
    return sendJson(res, 200, {
      code: pairingCode,
      urls: lanUrls(),
      pairedDevices: tokens.size,
      scheme: SCHEME,
    });
  }

  if (p === '/api/pairing/regenerate' && req.method === 'POST') {
    if (!isLoopback(req)) return sendJson(res, 403, { error: 'Only allowed on the Mac Mini itself' });
    pairingCode = newPairingCode();
    console.log(`\n  New pairing code: ${pairingCode}\n`);
    return sendJson(res, 200, { code: pairingCode });
  }

  if (p === '/api/pairing/reset-devices' && req.method === 'POST') {
    if (!isLoopback(req)) return sendJson(res, 403, { error: 'Only allowed on the Mac Mini itself' });
    tokens.clear();
    saveTokens();
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/proxy') {
    const target = url.searchParams.get('url');
    if (!target) return send(res, 400, 'Missing url');
    try {
      const page = await fetchPage(target, req.headers);
      if (/text\/html/i.test(page.contentType)) {
        const html = injectIntoHtml(page.body.toString('utf8'), page.url);
        return send(res, page.status, html, {
          'content-type': 'text/html; charset=utf-8',
          'x-wb-final-url': encodeURI(page.url),
        });
      }
      return send(res, page.status, page.body, { 'content-type': page.contentType });
    } catch (e) {
      return send(
        res, 502,
        `<!doctype html><meta charset="utf-8"><body style="font-family:system-ui;padding:2rem;background:#16161f;color:#eee">
         <h2>Couldn't load that page</h2><p>${String(e.message).replace(/</g, '&lt;')}</p>
         <p style="opacity:.6">${String(target).replace(/</g, '&lt;')}</p></body>`,
        { 'content-type': 'text/html; charset=utf-8' }
      );
    }
  }

  if (p === '/api/extract') {
    const target = url.searchParams.get('url');
    if (!target) return sendJson(res, 400, { error: 'Missing url' });
    try {
      const page = await fetchPage(target, req.headers);
      const html = page.body.toString('utf8');
      const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || page.url;
      return sendJson(res, 200, {
        url: page.url,
        title: htmlToText(title),
        text: htmlToText(html).slice(0, 24000),
      });
    } catch (e) {
      return sendJson(res, 502, { error: String(e.message) });
    }
  }

  if (p === '/api/ai' && req.method === 'POST') {
    try {
      const body = JSON.parse(await readBody(req, 4 * 1024 * 1024));
      const text = await callAI({
        provider: body.provider || 'none',
        apiKey: body.apiKey || '',
        model: body.model || '',
        system: body.system || '',
        messages: Array.isArray(body.messages) ? body.messages : [],
      });
      return sendJson(res, 200, { text });
    } catch (e) {
      return sendJson(res, 502, { error: String(e.message) });
    }
  }

  return serveStatic(res, p);
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

ensureIcons();

let SCHEME = 'http';
let server;
const keyFile = path.join(CERT_DIR, 'key.pem');
const certFile = path.join(CERT_DIR, 'cert.pem');
if (fs.existsSync(keyFile) && fs.existsSync(certFile)) {
  SCHEME = 'https';
  server = https.createServer(
    { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) },
    wrap
  );
} else {
  server = http.createServer(wrap);
}

function wrap(req, res) {
  handle(req, res).catch((e) => {
    console.error(e);
    try { sendJson(res, 500, { error: 'Server error' }); } catch {}
  });
}

server.listen(PORT, '0.0.0.0', () => {
  const urls = lanUrls();
  console.log('');
  console.log('  ██  Wild Browser is running');
  console.log('  ─────────────────────────────────────────────');
  console.log(`  On this Mac:      ${SCHEME}://localhost:${PORT}`);
  for (const u of urls) console.log(`  From iPad/other:  ${u}`);
  console.log('');
  console.log(`  Pairing code:     ${pairingCode}`);
  console.log('  ─────────────────────────────────────────────');
  console.log('  Open the URL on your iPad, enter the code, then');
  console.log('  Share → "Add to Home Screen" to install it.');
  console.log('');
});
