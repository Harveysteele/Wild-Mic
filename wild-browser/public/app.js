/* Wild Browser shell — tabs, navigation, AI tools, extensions, pairing UI. */
'use strict';

const $ = (s) => document.querySelector(s);

/* ------------------------------------------------------------------ */
/* Settings (stored locally on each device)                            */
/* ------------------------------------------------------------------ */

/* What each AI provider needs; keys/models are stored per provider so you can
 * keep your Anthropic AND OpenAI keys saved and switch freely. */
const AI_PROVIDERS = {
  anthropic:    { name: 'Anthropic (Claude)', needsKey: true,  model: 'claude-sonnet-5',    keyFrom: 'console.anthropic.com' },
  openai:       { name: 'OpenAI',             needsKey: true,  model: 'gpt-4o-mini',        keyFrom: 'platform.openai.com' },
  gemini:       { name: 'Google Gemini',      needsKey: true,  model: 'gemini-2.0-flash',   keyFrom: 'aistudio.google.com (free tier)' },
  groq:         { name: 'Groq',               needsKey: true,  model: 'llama-3.3-70b-versatile', keyFrom: 'console.groq.com (free tier)' },
  openrouter:   { name: 'OpenRouter',         needsKey: true,  model: 'meta-llama/llama-3.3-70b-instruct:free', keyFrom: 'openrouter.ai (free models)' },
  pollinations: { name: 'Pollinations (free)',needsKey: false, model: 'openai' },
  ollama:       { name: 'Ollama (local)',     needsKey: false, model: 'llama3.2' },
  none:         { name: 'Offline summariser', needsKey: false, model: '' },
};

const DEFAULT_SETTINGS = {
  provider: 'none',
  keys: {},    // provider -> API key
  models: {},  // provider -> model override
  search: 'https://html.duckduckgo.com/html/?q=%s',
};

function loadSettings() {
  let s;
  try { s = { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem('wb_settings') || '{}') }; }
  catch { s = { ...DEFAULT_SETTINGS }; }
  s.keys = s.keys || {};
  s.models = s.models || {};
  // migrate from the old single-key format
  if (s.apiKey && !s.keys[s.provider]) s.keys[s.provider] = s.apiKey;
  if (s.model && !s.models[s.provider]) s.models[s.provider] = s.model;
  delete s.apiKey; delete s.model;
  if (!AI_PROVIDERS[s.provider]) s.provider = 'none';
  return s;
}
let settings = loadSettings();

/* ------------------------------------------------------------------ */
/* Tabs                                                                */
/* ------------------------------------------------------------------ */

let tabs = [];        // { id, url, title, back: [], fwd: [], iframe }
let activeId = null;
let nextId = 1;

const framesEl = $('#frames');
const tabsEl = $('#tabs');
const urlbox = $('#urlbox');
const startpage = $('#startpage');

function activeTab() { return tabs.find((t) => t.id === activeId) || null; }

function newTab(url) {
  const iframe = document.createElement('iframe');
  iframe.className = 'hidden';
  iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups');
  framesEl.appendChild(iframe);
  const tab = { id: nextId++, url: '', title: 'New tab', back: [], fwd: [], iframe };
  tabs.push(tab);
  selectTab(tab.id);
  if (url) navigate(url);
  renderTabs();
  return tab;
}

function closeTab(id) {
  const i = tabs.findIndex((t) => t.id === id);
  if (i === -1) return;
  tabs[i].iframe.remove();
  tabs.splice(i, 1);
  if (activeId === id) {
    const next = tabs[i] || tabs[i - 1];
    if (next) selectTab(next.id);
    else { activeId = null; newTab(); return; }
  }
  renderTabs();
}

function selectTab(id) {
  activeId = id;
  for (const t of tabs) t.iframe.classList.toggle('hidden', t.id !== id);
  const t = activeTab();
  urlbox.value = t && t.url ? t.url : '';
  startpage.classList.toggle('hidden', !!(t && t.url));
  updateNavButtons();
  renderTabs();
}

function renderTabs() {
  tabsEl.innerHTML = '';
  for (const t of tabs) {
    const el = document.createElement('div');
    el.className = 'tab' + (t.id === activeId ? ' active' : '');
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = t.title || 'New tab';
    const close = document.createElement('button');
    close.className = 'close';
    close.textContent = '✕';
    close.onclick = (e) => { e.stopPropagation(); closeTab(t.id); };
    el.append(title, close);
    el.onclick = () => selectTab(t.id);
    tabsEl.appendChild(el);
  }
}

function updateNavButtons() {
  const t = activeTab();
  $('#btn-back').disabled = !t || t.back.length === 0;
  $('#btn-fwd').disabled = !t || t.fwd.length === 0;
}

/* ------------------------------------------------------------------ */
/* Navigation                                                          */
/* ------------------------------------------------------------------ */

function toUrl(input) {
  input = input.trim();
  if (!input) return null;
  if (/^https?:\/\//i.test(input)) return input;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/|$)/i.test(input)) return 'https://' + input;
  if (input.startsWith('localhost')) return 'http://' + input;
  return settings.search.replace('%s', encodeURIComponent(input));
}

function navigate(input, { push = true } = {}) {
  const url = toUrl(input);
  if (!url) return;
  let t = activeTab();
  if (!t) t = newTab();
  if (push && t.url && t.url !== url) { t.back.push(t.url); t.fwd = []; }
  t.url = url;
  t.title = url.replace(/^https?:\/\//, '').slice(0, 40);
  t.iframe.src = '/proxy?url=' + encodeURIComponent(url);
  urlbox.value = url;
  startpage.classList.add('hidden');
  updateNavButtons();
  renderTabs();
  runAutoExtensionsSoon(t);
}

function goBack() {
  const t = activeTab();
  if (!t || !t.back.length) return;
  t.fwd.push(t.url);
  navigate(t.back.pop(), { push: false });
}
function goForward() {
  const t = activeTab();
  if (!t || !t.fwd.length) return;
  t.back.push(t.url);
  navigate(t.fwd.pop(), { push: false });
}

/* messages from the bridge script inside proxied pages */
window.addEventListener('message', (e) => {
  const m = e.data;
  if (!m || !m.wb) return;
  const t = tabs.find((x) => x.iframe.contentWindow === e.source);
  if (!t) return;
  if (m.wb === 'navigate' && m.url) {
    if (t.id !== activeId) selectTab(t.id);
    navigate(m.url);
  }
  if (m.wb === 'loaded') {
    if (m.title) t.title = m.title;
    if (m.url && m.url !== t.url) t.url = m.url; // server followed redirects
    if (t.id === activeId) urlbox.value = t.url;
    renderTabs();
    runAutoExtensions(t);
  }
});

$('#urlform').addEventListener('submit', (e) => { e.preventDefault(); navigate(urlbox.value); urlbox.blur(); });
$('#startsearch').addEventListener('submit', (e) => {
  e.preventDefault();
  navigate(e.target.querySelector('input').value);
});
document.querySelectorAll('.quicklinks button').forEach((b) =>
  b.addEventListener('click', () => navigate(b.dataset.url)));
$('#btn-back').onclick = goBack;
$('#btn-fwd').onclick = goForward;
$('#btn-reload').onclick = () => { const t = activeTab(); if (t && t.url) navigate(t.url, { push: false }); };
$('#btn-newtab').onclick = () => newTab();

/* ------------------------------------------------------------------ */
/* Sidebar panels                                                      */
/* ------------------------------------------------------------------ */

const sidebar = $('#sidebar');
const panels = {
  ai: { el: $('#panel-ai'), btn: $('#btn-ai'), title: 'AI Tools' },
  ext: { el: $('#panel-ext'), btn: $('#btn-ext'), title: 'Extensions' },
  settings: { el: $('#panel-settings'), btn: $('#btn-settings'), title: 'Settings' },
  pair: { el: $('#panel-pair'), btn: $('#btn-pair'), title: 'Pair a device' },
};
let openPanel = null;

function showPanel(name) {
  if (openPanel === name) return hidePanels();
  openPanel = name;
  sidebar.classList.remove('hidden');
  $('#sidebar-title').textContent = panels[name].title;
  for (const [k, p] of Object.entries(panels)) {
    p.el.classList.toggle('hidden', k !== name);
    p.btn.classList.toggle('active', k === name);
  }
  if (name === 'pair') loadPairingInfo();
  if (name === 'settings') fillSettingsForm();
}
function hidePanels() {
  openPanel = null;
  sidebar.classList.add('hidden');
  for (const p of Object.values(panels)) p.btn.classList.remove('active');
}
for (const [name, p] of Object.entries(panels)) p.btn.onclick = () => showPanel(name);
$('#sidebar-close').onclick = hidePanels;

/* ------------------------------------------------------------------ */
/* Toast                                                               */
/* ------------------------------------------------------------------ */

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

/* ------------------------------------------------------------------ */
/* AI tools                                                            */
/* ------------------------------------------------------------------ */

const chatEl = $('#ai-chat');
let chatHistory = []; // {role, content}

function addMsg(role, text, cls = '') {
  const el = document.createElement('div');
  el.className = `msg ${role} ${cls}`.trim();
  el.textContent = text;
  chatEl.appendChild(el);
  chatEl.scrollTop = chatEl.scrollHeight;
  return el;
}

async function pageContext() {
  const t = activeTab();
  if (!t || !t.url) return null;
  const res = await fetch('/api/extract?url=' + encodeURIComponent(t.url));
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Could not read the page');
  return data;
}

async function askAI(userText, { includePage = true } = {}) {
  addMsg('user', userText);
  const thinking = addMsg('ai', 'Thinking…', 'thinking');
  try {
    let system = 'You are the AI assistant built into Wild Browser. Be concise and helpful.';
    let content = userText;
    if (includePage) {
      try {
        const page = await pageContext();
        if (page) {
          system += ` The user is viewing: "${page.title}" (${page.url}).`;
          content = `PAGE CONTENT:\n${page.text}\n\nQUESTION/TASK:\n${userText}`;
        }
      } catch { /* page context is best-effort */ }
    }
    chatHistory.push({ role: 'user', content });
    const res = await fetch('/api/ai', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: settings.provider,
        apiKey: settings.keys[settings.provider] || '',
        model: settings.models[settings.provider] || '',
        system,
        messages: chatHistory.slice(-8),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'AI request failed');
    chatHistory.push({ role: 'assistant', content: data.text });
    thinking.classList.remove('thinking');
    thinking.textContent = data.text;
  } catch (e) {
    thinking.classList.remove('thinking');
    thinking.classList.add('err');
    thinking.textContent = '⚠️ ' + e.message;
    chatHistory = [];
  }
  chatEl.scrollTop = chatEl.scrollHeight;
}

$('#ai-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('#ai-input');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  askAI(text);
});
$('#ai-summarize').onclick = () => requirePage(() => askAI('Summarise this page in a short paragraph plus 3 bullet points.'));
$('#ai-explain').onclick = () => requirePage(() => askAI('Explain what this page is about in simple terms.'));
$('#ai-keypoints').onclick = () => requirePage(() => askAI('List the key points of this page as short bullets.'));

function requirePage(fn) {
  const t = activeTab();
  if (!t || !t.url) return toast('Open a web page first, then use the AI tools.');
  fn();
}

/* ------------------------------------------------------------------ */
/* Extensions                                                          */
/* ------------------------------------------------------------------ */

const BUILTIN_EXTENSIONS = [
  {
    id: 'dark', name: '🌙 Dark Mode', type: 'css', builtin: true, auto: false,
    code: 'html{filter:invert(1) hue-rotate(180deg)!important;background:#111!important}img,video,picture,canvas,iframe{filter:invert(1) hue-rotate(180deg)!important}',
  },
  {
    id: 'noimg', name: '🚫 Hide Images', type: 'css', builtin: true, auto: false,
    code: 'img,picture,video,svg{display:none!important}',
  },
  {
    id: 'reader', name: '📖 Reader Mode', type: 'js', builtin: true, auto: false,
    code: `var text = api.text();
api.doc.body.innerHTML = '<div style="max-width:680px;margin:0 auto;padding:40px 24px;font:18px/1.7 Georgia,serif;color:#222;background:#faf7f0;white-space:pre-wrap">' + text.replace(/&/g,'&amp;').replace(/</g,'&lt;') + '</div>';
api.doc.body.style.background = '#faf7f0';
api.toast('Reader mode on — reload the page to go back');`,
  },
  {
    id: 'count', name: '🔢 Word Count', type: 'js', builtin: true, auto: false,
    code: `var n = api.text().split(/\\s+/).filter(Boolean).length;
api.toast('This page has about ' + n + ' words.');`,
  },
];

function loadUserExtensions() {
  try { return JSON.parse(localStorage.getItem('wb_extensions') || '[]'); }
  catch { return []; }
}
let userExtensions = loadUserExtensions();
function saveUserExtensions() { localStorage.setItem('wb_extensions', JSON.stringify(userExtensions)); }

function loadAutoIds() {
  try { return new Set(JSON.parse(localStorage.getItem('wb_ext_auto') || '[]')); }
  catch { return new Set(); }
}
let autoIds = loadAutoIds();
function saveAutoIds() { localStorage.setItem('wb_ext_auto', JSON.stringify([...autoIds])); }

function allExtensions() { return [...BUILTIN_EXTENSIONS, ...userExtensions]; }

function extensionApi(tab) {
  const doc = tab.iframe.contentDocument;
  return {
    doc,
    css(str) {
      const style = doc.createElement('style');
      style.textContent = str;
      doc.head ? doc.head.appendChild(style) : doc.documentElement.appendChild(style);
    },
    text() { return (doc.body && doc.body.innerText) || ''; },
    toast,
    navigate,
  };
}

function runExtension(ext, tab = activeTab()) {
  if (!tab || !tab.url) return toast('Open a web page first.');
  let api;
  try { api = extensionApi(tab); }
  catch { return toast('Page not ready yet — try again in a second.'); }
  if (!api.doc) return toast('Page not ready yet — try again in a second.');
  try {
    if (ext.type === 'css') api.css(ext.code);
    else new Function('api', ext.code)(api);
  } catch (e) {
    toast(`Extension "${ext.name}" error: ${e.message}`);
  }
}

function runAutoExtensions(tab) {
  for (const ext of allExtensions()) {
    if (autoIds.has(ext.id)) runExtension(ext, tab);
  }
}
/* fallback for pages whose bridge never fires (e.g. error pages) */
function runAutoExtensionsSoon(tab) {
  if (autoIds.size === 0) return;
  setTimeout(() => { if (tab.iframe.contentDocument?.readyState === 'complete') runAutoExtensions(tab); }, 2500);
}

function renderExtensions() {
  const list = $('#ext-list');
  list.innerHTML = '';
  for (const ext of allExtensions()) {
    const row = document.createElement('div');
    row.className = 'ext';
    const name = document.createElement('div');
    name.className = 'name';
    name.innerHTML = `${ext.name}<small>${ext.type.toUpperCase()}${ext.builtin ? ' · built-in' : ''}</small>`;
    const run = document.createElement('button');
    run.className = 'run';
    run.textContent = '▶ Run';
    run.onclick = () => runExtension(ext);
    const auto = document.createElement('button');
    auto.className = 'auto' + (autoIds.has(ext.id) ? ' on' : '');
    auto.textContent = 'Auto';
    auto.title = 'Run automatically on every page';
    auto.onclick = () => {
      autoIds.has(ext.id) ? autoIds.delete(ext.id) : autoIds.add(ext.id);
      saveAutoIds();
      renderExtensions();
    };
    row.append(name, run, auto);
    if (!ext.builtin) {
      const del = document.createElement('button');
      del.className = 'del';
      del.textContent = '🗑';
      del.onclick = () => {
        userExtensions = userExtensions.filter((x) => x.id !== ext.id);
        autoIds.delete(ext.id);
        saveUserExtensions(); saveAutoIds(); renderExtensions();
      };
      row.append(del);
    }
    list.appendChild(row);
  }
}

$('#ext-save').onclick = () => {
  const name = $('#ext-name').value.trim();
  const code = $('#ext-code').value.trim();
  if (!name || !code) return toast('Give your extension a name and some code.');
  userExtensions.push({
    id: 'u' + Date.now(),
    name: '🧩 ' + name,
    type: $('#ext-type').value,
    code,
  });
  saveUserExtensions();
  $('#ext-name').value = ''; $('#ext-code').value = '';
  $('#ext-new').open = false;
  renderExtensions();
  toast(`Extension "${name}" saved`);
};

renderExtensions();

/* ------------------------------------------------------------------ */
/* Settings panel                                                      */
/* ------------------------------------------------------------------ */

let formProvider = settings.provider; // provider currently shown in the form

function fillSettingsForm() {
  formProvider = settings.provider;
  $('#set-provider').value = settings.provider;
  $('#set-search').value = settings.search;
  syncProviderFields();
}

function syncProviderFields() {
  const meta = AI_PROVIDERS[formProvider];
  $('#key-row').style.display = meta.needsKey ? '' : 'none';
  $('#model-row').style.display = formProvider === 'none' ? 'none' : '';
  $('#key-hint').textContent = meta.keyFrom ? `— get one at ${meta.keyFrom}` : '';
  $('#set-key').value = settings.keys[formProvider] || '';
  $('#set-model').value = settings.models[formProvider] || '';
  $('#set-model').placeholder = meta.model ? `default: ${meta.model}` : '';
}

/* remember what was typed for the provider we're switching away from */
function stashProviderFields() {
  settings.keys[formProvider] = $('#set-key').value.trim();
  settings.models[formProvider] = $('#set-model').value.trim();
}

$('#set-provider').onchange = () => {
  stashProviderFields();
  formProvider = $('#set-provider').value;
  syncProviderFields();
};

function updateProviderNote() {
  const meta = AI_PROVIDERS[settings.provider];
  const model = settings.models[settings.provider] || meta.model;
  $('#ai-provider-note').textContent =
    'Using: ' + meta.name + (model && settings.provider !== 'none' ? ` · ${model}` : '') +
    ' — change in ⚙️ Settings';
}

$('#set-save').onclick = () => {
  stashProviderFields();
  settings.provider = $('#set-provider').value;
  settings.search = $('#set-search').value;
  localStorage.setItem('wb_settings', JSON.stringify(settings));
  chatHistory = [];
  updateProviderNote();
  toast('Settings saved ✓');
};

updateProviderNote();

/* ------------------------------------------------------------------ */
/* Pairing panel                                                       */
/* ------------------------------------------------------------------ */

async function loadPairingInfo() {
  const el = $('#pair-info');
  el.textContent = 'Loading…';
  try {
    const res = await fetch('/api/pairing-info');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Unavailable');
    el.innerHTML = '';

    const steps = document.createElement('ol');
    steps.className = 'pair-steps';
    steps.innerHTML =
      '<li>On your iPad, open Safari and go to one of these addresses:</li>';
    el.appendChild(steps);
    for (const u of data.urls) {
      const div = document.createElement('div');
      div.className = 'pair-url';
      div.textContent = u;
      el.appendChild(div);
    }
    const steps2 = document.createElement('ol');
    steps2.className = 'pair-steps';
    steps2.start = 2;
    steps2.innerHTML =
      '<li>Enter this pairing code:</li>';
    el.appendChild(steps2);
    const code = document.createElement('div');
    code.className = 'pair-code';
    code.textContent = data.code;
    el.appendChild(code);
    const steps3 = document.createElement('ol');
    steps3.className = 'pair-steps';
    steps3.start = 3;
    steps3.innerHTML =
      '<li>Then tap Share <b>⬆</b> → <b>Add to Home Screen</b> to install Wild Browser as an app.</li>';
    el.appendChild(steps3);

    const info = document.createElement('p');
    info.className = 'mini';
    info.textContent = `${data.pairedDevices} device(s) paired so far. Both devices must be on the same Wi-Fi network.`;
    el.appendChild(info);

    const regen = document.createElement('button');
    regen.textContent = '🔄 New pairing code';
    regen.onclick = async () => {
      await fetch('/api/pairing/regenerate', { method: 'POST' });
      loadPairingInfo();
    };
    el.appendChild(regen);

    const reset = document.createElement('button');
    reset.textContent = '🚫 Un-pair all devices';
    reset.onclick = async () => {
      if (!confirm('Remove access for all paired devices?')) return;
      await fetch('/api/pairing/reset-devices', { method: 'POST' });
      loadPairingInfo();
    };
    el.appendChild(reset);
  } catch (e) {
    el.innerHTML = `<p>${e.message}.</p><p class="mini">Pairing codes are only shown when you open Wild Browser on the Mac Mini itself (localhost), so guests can't see them.</p>`;
  }
}

/* ------------------------------------------------------------------ */
/* PWA service worker + boot                                           */
/* ------------------------------------------------------------------ */

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

newTab();

// deep-link a sidebar panel, e.g. http://localhost:8080/#settings
const hashPanel = location.hash.slice(1);
if (panels[hashPanel]) showPanel(hashPanel);
