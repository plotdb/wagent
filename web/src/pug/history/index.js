// 對話歷史 sample: chat block + createHistory. 右邊直接讀 store, 看存了什麼 ( record 格式見 runtime/history.js ).
// ?store=http ( 預設, server.js 的 /api/chats ) | idb | memory
const api = '/api/agent';
const which = new URLSearchParams(location.search).get('store') || 'http';
document.querySelectorAll('.store a').forEach((a) => { if(a.getAttribute('href') === '?store=' + which) { a.classList.add('on'); } });

const mgr = new block.manager({
  registry: (o) => {
    const bust = o.type === 'css' || o.type === 'js' ? '' : `?t=${Date.now()}`;
    const p = o.path || ({js: 'index.min.js', css: 'index.min.css'}[o.type] || 'index.html');
    return `/assets/lib/${o.name}/${o.version || 'main'}/${p}${bust}`;
  }
});

const W = await window.wagentRuntime;
const rt = await W.createRuntime({api, mounts: {'/home': {backend: 'opfs', path: 'history'}}});
window.rt = rt;

const store = which === 'idb' ? W.indexedDBStore({name: 'wagent-history-sample'})
  : which === 'memory' ? W.memoryStore()
  : W.httpStore({url: '/api/chats', folders: true});   // 資料夾清單: GET / PUT /api/chats/_folders
// 第一輪結束後請便宜的模型取標題 ( 失敗就沿用第一句話 )
const history = W.createHistory(rt, {store, images: 1, title: {provider: 'openai', model: 'gpt-6-luna'}});
window.history_ = history;
// 示範鎖住的資料夾: host 的程式放的, 使用者在列表裡不能改名 / 刪除 / 搬進搬出
await history.addFolder('範例 ( 鎖住 )', {locked: true});

// chat 與 history block 拿同一個 history 物件, 靠它的事件同步
const cls = await mgr.get({name: '@plotdb/wagent', path: 'block/chat/index.html'});
const inst = await cls.create({
  root: document.getElementById('chat-root'),
  data: {
    api, transport: rt.transport, models: rt, history, session: 'history-sample', lang: 'zh',
    // 送出的那則釘在上方; 模型依家族分組, 選過的記在 localStorage
    ui: {autoFix: false, history: false, scroll: 'pin'}, modelGroup: 'family', rememberModel: true
  }
});
window.chat = inst.interface();

const hcls = await mgr.get({name: '@plotdb/wagent', path: 'block/history/index.html'});
const hinst = await hcls.create({
  root: document.getElementById('hist-root'),
  data: {
    history, lang: 'zh',
    // 內建的操作 + 一個自訂的
    actions: ['rename', 'fork', 'pin', 'folder', {
      name: 'copy-id', label: '複製 id',
      run: (it, ctx) => navigator.clipboard.writeText(it.id).then(() => ctx.note('已複製 ' + it.id))
    }, 'delete']
  }
});
window.histPanel = hinst.interface();

// ── 測試頁的外殼: 左邊 icon 列, 一次只開 list 或 chat ──
function show(which) {
  document.body.classList.toggle('show-list', which === 'list');
  document.body.classList.toggle('show-chat', which === 'chat');
}
const about = document.getElementById('about');
const acts = {
  list: () => show('list'),
  chat: () => show('chat'),
  // 「新對話」不一定要在哪個 block 裡: 任何按鈕呼叫 history.new() 就好
  new: () => history.new().then(() => show('chat')).catch((e) => console.warn(e)),
  settings: () => { about.hidden = false; }
};
document.querySelectorAll('#rail button').forEach((b) => { b.onclick = () => acts[b.dataset.act](); });
document.getElementById('about-close').onclick = () => { about.hidden = true; };
about.onclick = (e) => { if(e.target === about) { about.hidden = true; } };
document.addEventListener('keydown', (e) => { if(e.key === 'Escape') { about.hidden = true; } });
// 從列表開了一筆 ( 或在列表按新對話 ) 就切到對話
histPanel.on('open', () => show('chat'));
histPanel.on('new', () => show('chat'));

// ── 右邊: store 的內容 ──
const listEl = document.getElementById('list');
const recEl = document.getElementById('record');
const fmt = (ms) => ms ? new Date(ms).toLocaleString() : '';
function drawList() {
  history.list().then((items) => {
    listEl.innerHTML = '';
    if(!items.length) { listEl.textContent = '( 空的 )'; return; }
    items.forEach((it) => {
      const d = document.createElement('div');
      d.className = 'row' + (it.id === history.current() ? ' cur' : '');
      const t = document.createElement('div'); t.className = 't'; t.textContent = it.title;
      const m = document.createElement('div'); m.className = 'm';
      m.textContent = `${it.pinned ? '📌 ' : ''}${it.folder ? '[' + it.folder + '] ' : ''}${it.id} · ${it.turns} 輪 · ${it.provider || '-'}/${it.model || '-'} · ${fmt(it.updated)}`;
      d.appendChild(t); d.appendChild(m);
      listEl.appendChild(d);
    });
  });
}
function drawRecord() {
  const id = history.current();
  if(!id) { recEl.textContent = '( 新對話, 還沒存 — 第一輪結束後才會有 )'; return; }
  store.load(id).then((r) => {
    if(!r) { recEl.textContent = '( 找不到 )'; return; }
    const show = Object.assign({}, r);
    if(r.session) {
      show.session = Object.assign({}, r.session, {history: `[${(r.session.history || []).length} messages]`});
    }
    recEl.textContent = JSON.stringify(show, null, 2);
  });
}
history.on('list', drawList);
history.on('saved', () => { drawList(); drawRecord(); });
history.on('current', () => { drawList(); drawRecord(); });
drawList();
drawRecord();
