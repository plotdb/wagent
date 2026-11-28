/*
 * chat / sandbox 預設外觀的主題變數 ( --wagent-* ) 與 data.ui: 在真的瀏覽器裡用真的 block 驗。
 *
 *  - 沒設變數: 每個元素的計算樣式與改之前 ( master 上的 chat/index.html ) 完全相同
 *  - host 在祖先元素設 --wagent-accent: 穿過 csscope 的 scope 繼承下來, 送出鈕的底色跟著換
 *  - data.ui 關掉的控制項不顯示, 但行為不變 ( autoFix 仍照 data.autoFix )
 *
 * 需要 playwright-core 與裝好的 chromium; 開不起來就略過 ( exit 0 )。
 * 跑: node test/theme.mjs
 */
import http from 'node:http';
import path from 'node:path';
import {execSync} from 'node:child_process';
import express from 'express';
import {fileURLToPath} from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(dir, '..');

let chromium;
try { ({chromium} = await import('playwright-core')); }
catch(e) { console.log(`skip: playwright-core not available (${e.message})`); process.exit(0); }

// 對照組: 加主題變數之前的 chat 視覺層 ( v0.8.0 ), 同樣 extend 目前的 base
let OLD = null;
try { OLD = execSync('git show v0.8.0:client/block/chat/index.html', {cwd: repo, stdio: ['ignore', 'pipe', 'ignore']}).toString(); }
catch(e) { console.log('note: v0.8.0 not found in git, skipping the computed-style comparison'); }

const app = express();
app.use('/assets/lib/@plotdb/wagent/main', express.static(path.join(repo, 'client')));
for(const m of ['@plotdb/block', '@plotdb/csscope', '@plotdb/rescope', '@plotdb/semver', 'proxise']) {
  app.use(`/assets/lib/${m}/main`, express.static(path.join(repo, 'node_modules', m)));
}
if(OLD) {
  app.get('/assets/lib/old-chat/main/index.html', (req, res) => {
    res.type('html').send(OLD.replace("name: 'chat',", "name: 'old-chat',"));
  });
}
app.get('/api/agent/provider', (req, res) => { res.json({provider: 'anthropic', model: 'm'}); });
app.get('/', (req, res) => {
  res.type('html').send(`<!doctype html><html><body>
<script src="/assets/lib/proxise/main/index.min.js"></script>
<script src="/assets/lib/@plotdb/semver/main/index.min.js"></script>
<script src="/assets/lib/@plotdb/csscope/main/index.min.js"></script>
<script src="/assets/lib/@plotdb/rescope/main/index.min.js"></script>
<script src="/assets/lib/@plotdb/block/main/index.min.js"></script>
<script>
var mgr = new block.manager({registry: function(o) {
  return '/assets/lib/' + o.name + '/' + (o.version || 'main') + '/' + (o.path || 'index.html');
}});
var transport = {send: function() { return Promise.resolve({reply: ''}); }, nudge: function() {}, reset: function() {}};
var models = {
  listModels: function() { return Promise.resolve({current: {provider: 'anthropic', model: 'a'}, providers: {anthropic: {model: 'a', models: ['a', 'b']}}}); },
  getModel: function() { return Promise.resolve({provider: 'anthropic', model: 'a'}); },
  setModel: function(m) { return Promise.resolve(m); },
  onModelChange: function() {}
};
window.n = 0;
// wrapStyle: 外層 ( host 的祖先元素 ) 的 style
window.make = function(bid, data, wrapStyle) {
  var wrap = document.createElement('div');
  wrap.setAttribute('style', 'width: 400px; height: 500px;' + (wrapStyle || ''));
  var root = document.createElement('div');
  root.style.height = '100%';
  wrap.appendChild(root);
  document.body.appendChild(wrap);
  var id = ++window.n;
  return mgr.get(bid).then(function(cls) {
    return cls.create({root: root, data: Object.assign({transport: transport, lang: 'en'}, data || {})});
  }).then(function(inst) {
    window['inst' + id] = inst;
    window['root' + id] = root;
    // 等 listModels 之類的非同步畫完
    return new Promise(function(r) { setTimeout(r, 50); });
  }).then(function() { return id; });
};
var PROPS = ['color', 'background-color', 'border-top-color', 'border-bottom-color', 'border-top-width', 'border-bottom-width',
  'border-top-left-radius', 'font-size', 'font-family', 'padding-top', 'padding-left', 'display', 'gap'];
var SEL = ['.rc-chat-header', '.rc-chat-title', '.rc-chat-meta', '.rc-chat-autofix', '.rc-chat-provider', '.rc-chat-model',
  '.rc-chat-log', '.rc-msg.assistant', '.rc-chat-input', '.rc-chat-input textarea', '.rc-chat-input button'];
window.styles = function(id) {
  var root = window['root' + id], out = {};
  SEL.forEach(function(s) {
    var el = root.querySelector(s);
    if(!el) { out[s] = null; return; }
    var cs = getComputedStyle(el);
    out[s] = PROPS.map(function(p) { return p + ':' + cs.getPropertyValue(p); }).join(';');
  });
  // 動態的訊息種類 ( user / event / error ) 與狀態列
  ['user', 'event', 'error'].forEach(function(c) {
    var el = document.createElement('div');
    el.className = 'rc-msg ' + c;
    root.querySelector('.rc-chat-log').appendChild(el);
    var cs = getComputedStyle(el);
    out['.rc-msg.' + c] = PROPS.map(function(p) { return p + ':' + cs.getPropertyValue(p); }).join(';');
    el.remove();
  });
  return out;
};
window.q = function(id, sel, prop) {
  var el = window['root' + id].querySelector(sel);
  if(!el) { return null; }
  return prop ? getComputedStyle(el).getPropertyValue(prop) : el;
};
window.shown = function(id, sel) {
  var el = window['root' + id].querySelector(sel);
  return !!el && getComputedStyle(el).display !== 'none' && !el.closest('[hidden]');
};
window.autoFix = function(id) { return window['inst' + id].interface().autoFix(); };
window.makeSandbox = function(wrapStyle) {
  var wrap = document.createElement('div');
  wrap.setAttribute('style', wrapStyle || '');
  var root = document.createElement('div');
  wrap.appendChild(root);
  document.body.appendChild(wrap);
  return mgr.get({name: '@plotdb/wagent', path: 'block/sandbox/index.html'}).then(function(cls) {
    return cls.create({root: root, data: {className: 'my-sb'}});
  }).then(function() {
    var b = root.querySelector('.rc-sandbox-bar button');
    return {radius: getComputedStyle(b).borderTopLeftRadius, cls: !!root.querySelector('.my-sb')};
  });
};
</script></body></html>`);
});

const srv = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });
const url = `http://127.0.0.1:${srv.address().port}/`;

let browser;
try { browser = await chromium.launch(); }
catch(e) { console.log(`skip: chromium not available (${e.message.split('\n')[0]})`); srv.close(); process.exit(0); }

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if(cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra === undefined ? '' : ` — ${JSON.stringify(extra)}`}`); }
};
const CHAT = {name: '@plotdb/wagent', path: 'block/chat/index.html'};

try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  const ev = (fn, ...a) => page.evaluate(fn, ...a);

  // ── 沒設變數: 與改之前相同 ──
  const now = await ev((b) => window.make(b, {models: models}), CHAT);
  const lit = {
    bg: await ev(([i]) => window.q(i, '.rc-chat-input button', 'background-color'), [now]),
    fg: await ev(([i]) => window.q(i, '.rc-chat-input button', 'color'), [now]),
    radius: await ev(([i]) => window.q(i, '.rc-chat-input button', 'border-top-left-radius'), [now]),
    taRadius: await ev(([i]) => window.q(i, '.rc-chat-input textarea', 'border-top-left-radius'), [now]),
    taSize: await ev(([i]) => window.q(i, '.rc-chat-input textarea', 'font-size'), [now])
  };
  ok('沒設變數: 送出鈕仍是原本的 #2b6cb0 / #fff / 6px', lit.bg === 'rgb(43, 108, 176)' && lit.fg === 'rgb(255, 255, 255)' && lit.radius === '6px', lit);
  ok('沒設變數: textarea 仍是 6px / 13.5px', lit.taRadius === '6px' && lit.taSize === '13.5px', lit);
  if(OLD) {
    const old = await ev(() => window.make({name: 'old-chat'}, {models: models}));
    const a = await ev((i) => window.styles(i), now);
    const b = await ev((i) => window.styles(i), old);
    const diff = Object.keys(b).filter((k) => a[k] !== b[k]).map((k) => ({sel: k, now: a[k], old: b[k]}));
    ok(`沒設變數: ${Object.keys(b).length} 種元素的計算樣式與 v0.8.0 完全相同`, !diff.length && Object.keys(b).length > 10 && Object.values(b).every(Boolean), diff);
  }

  // ── 祖先元素設變數: 穿過 csscope 繼承下來 ──
  const themed = await ev((b) => window.make(b, {}, '--wagent-accent: rgb(255, 0, 0); --wagent-accent-text: rgb(0, 0, 255); --wagent-radius: 2px; --wagent-font-size: 16px; --wagent-bg-assistant: rgb(1, 2, 3);'), CHAT);
  const th = {
    bg: await ev(([i]) => window.q(i, '.rc-chat-input button', 'background-color'), [themed]),
    fg: await ev(([i]) => window.q(i, '.rc-chat-input button', 'color'), [themed]),
    radius: await ev(([i]) => window.q(i, '.rc-chat-input textarea', 'border-top-left-radius'), [themed]),
    size: await ev(([i]) => window.q(i, '.rc-chat-input textarea', 'font-size'), [themed]),
    bubble: await ev(([i]) => window.q(i, '.rc-msg.assistant', 'background-color'), [themed])
  };
  ok('--wagent-accent 設在祖先上: 送出鈕底色跟著換', th.bg === 'rgb(255, 0, 0)', th);
  ok('--wagent-accent-text / --wagent-radius / --wagent-font-size / --wagent-bg-assistant 生效',
    th.fg === 'rgb(0, 0, 255)' && th.radius === '2px' && th.size === '16px' && th.bubble === 'rgb(1, 2, 3)', th);
  const sb = await ev(() => window.makeSandbox('--wagent-radius: 3px;'));
  ok('sandbox: --wagent-radius 生效, data.className 加在根上', sb.radius === '3px' && sb.cls, sb);

  // ── data.ui ──
  const all = await ev((b) => window.make(b, {models: models}), CHAT);
  ok('預設: title / autoFix / model / provider 都顯示',
    await ev(([i]) => ['.rc-chat-title', '.rc-chat-autofix', '.rc-chat-model', '.rc-chat-provider'].every((s) => window.shown(i, s)), [all]));
  const off = await ev((b) => window.make(b, {models: models, ui: {model: false, autoFix: false, provider: false}, className: 'host-x'}), CHAT);
  const vis = await ev(([i]) => ({
    model: window.shown(i, '.rc-chat-model'), autoFix: window.shown(i, '.rc-chat-autofix'),
    provider: window.shown(i, '.rc-chat-provider'), title: window.shown(i, '.rc-chat-title'), header: window.shown(i, '.rc-chat-header'),
    cls: window['root' + i].querySelector('.host-x') != null
  }), [off]);
  ok('ui.model / autoFix / provider = false: 不顯示; title 與 header 還在', !vis.model && !vis.autoFix && !vis.provider && vis.title && vis.header, vis);
  ok('data.className 加在根上', vis.cls, vis);
  ok('ui.autoFix = false 不改行為: 自動修正仍是開的 ( data.autoFix 預設 )', await ev((i) => window.autoFix(i), off) === true);
  const offFix = await ev((b) => window.make(b, {ui: {autoFix: false}, autoFix: false}), CHAT);
  ok('ui.autoFix = false + data.autoFix = false: 關的', await ev((i) => window.autoFix(i), offFix) === false);
  const none = await ev((b) => window.make(b, {models: models, ui: {title: false, model: false, autoFix: false, provider: false}}), CHAT);
  ok('全部關掉: header 也藏起來', !(await ev(([i]) => window.shown(i, '.rc-chat-header'), [none])));

  ok('頁面沒有錯誤', !errors.length, errors);
} finally {
  await browser.close();
  srv.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
