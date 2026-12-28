import {normAttachments, transcriptAttachments} from './media.js';
import {countChars, estimate} from './progress.js';

// 對話歷史: 像 ChatGPT 那樣列出過去的對話, 點一下還原、接著聊.
//
// 分三塊:
//  - store        紀錄存哪. 介面 {list({limit}), load(id), save(id, record), remove(id)}, 全部回 Promise.
//                 選用 ( 資料夾 ): folders() -> [資料夾...] / saveFolders(list) 存「有哪些資料夾」( 空的也留著 );
//                 moveFolder(from, to) 一次把 from 裡的紀錄搬到 to ( null = 移出 ). 沒有 moveFolder 就一筆一筆 load / save,
//                 沒有 folders / saveFolders 就只記在記憶體 ( 空資料夾重新整理後不見, 有紀錄的照樣從紀錄推出來 )
//                 內建 memoryStore / indexedDBStore ( 預設 ) / httpStore ( REST 約定見下 ). 存哪是 host 的事,
//                 wagent 只定格式與介面
//  - createHistory(rt, opt)        管「現在是哪一筆」: 每輪結束後存、列表、開舊的、開新的、刪除.
//                 接在一個對話介面上 ( attach ), chat block 與 createConversation 都是
//  - createConversation(rt, opt)   不依賴 block 的對話層: 送話、事件、給人看的紀錄 ( transcript ).
//                 自己畫畫面的 host 用它; 給了 store 就一併掛上歷史
//
// ── record ( v: 1 ) ────────────────────────────────────────────────
//   {
//     v: 1,
//     id,                 [A-Za-z0-9_-]{1,64}; wagent 產生的是 c_<時間>_<亂數>
//     title,              預設取第一句發話; opt.title 可請模型取
//     created, updated,   ms
//     provider, model,    最後一輪用的
//     turns,              使用者發話數 ( 列表顯示用 )
//     session,            rt.sessions.export 的結果 ( 送給模型的那份, 會被壓縮; 圖只留 opt.images 張 )
//     transcript,         給人看的完整紀錄 ( 永不壓縮; 格式見 createConversation 的〈紀錄〉 )
//     meta,               host 自己的, wagent 不讀不寫, 原樣保存 ( history.meta(obj) 設定 )
//     pinned,             選用: 釘選 ( history.update(id, {pinned}) )
//     folder,             選用: 資料夾名稱 ( 一層, 字串; null / 沒有 = 不在資料夾 )
//     forkOf              選用: 從哪一筆分支出來的 ( history.fork )
//   }
// 列表用的摘要 = record 去掉 session / transcript ( summaryOf ).
//
// ── 資料夾 ─────────────────────────────────────────────────────────
//   {name, locked?, meta?}   一層. locked: 給 UI 看的「不讓使用者動」( history block 不給改名 / 刪除 / 搬進搬出 );
//                            API 本身不擋 —— 鎖的是使用者, 不是 host 的程式
//   有哪些資料夾 = 存下來的清單 ∪ 紀錄上出現過的 folder

// ── 小工具 ─────────────────────────────────────────────────────────
export function newId(prefix) {
  const p = prefix == null ? 'c_' : String(prefix);
  return p + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}
export const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function summaryOf(rec) {
  if(!rec) { return null; }
  const s = Object.assign({}, rec);
  delete s.session;
  delete s.transcript;
  return s;
}

// 第一句發話當預設標題: 空白收成一個, 太長截斷
export function defaultTitle(transcript, max) {
  max = max > 0 ? max : 40;
  const u = (transcript || []).find(function(e) { return e.role === 'user' && !e.auto && e.text; });
  const t = u ? String(u.text).replace(/\s+/g, ' ').trim() : '';
  return t.length > max ? t.slice(0, max) + '…' : t;
}

// 存進紀錄的 tool 參數: 太長的字串截斷 ( write_file 的 content 之類 ), 太深的不往下走
const CLIP = 2000;
export function clipInput(v, depth) {
  depth = depth || 0;
  if(typeof v === 'string') { return v.length > CLIP ? v.slice(0, CLIP) + `… (+${v.length - CLIP})` : v; }
  if(v == null || typeof v !== 'object') { return v; }
  if(depth > 4) { return Array.isArray(v) ? '[…]' : '{…}'; }
  if(Array.isArray(v)) { return v.slice(0, 100).map(function(x) { return clipInput(x, depth + 1); }); }
  const o = {};
  Object.keys(v).forEach(function(k) { o[k] = clipInput(v[k], depth + 1); });
  return o;
}

function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
function byUpdated(a, b) { return (b.updated || 0) - (a.updated || 0); }
function byName(a, b) { return a.name.localeCompare(b.name, undefined, {numeric: true}); }
function folderName(v) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); }
// 字串或物件 -> {name, locked?, meta?}, 去重
export function normFolders(list) {
  const seen = {};
  const out = [];
  (Array.isArray(list) ? list : []).forEach(function(f) {
    const o = typeof f === 'string' ? {name: f} : Object.assign({}, f || {});
    o.name = folderName(o.name);
    if(!o.name || seen[o.name]) { return; }
    seen[o.name] = 1;
    if(o.locked) { o.locked = true; } else { delete o.locked; }
    if(!o.meta) { delete o.meta; }
    out.push(o);
  });
  return out;
}
function limitOf(o) { return o && o.limit > 0 ? o.limit : 0; }

// ── stores ─────────────────────────────────────────────────────────
// 記憶體: 測試 / 不落地
export function memoryStore() {
  const m = new Map();
  let fl = [];
  return {
    list: function(o) {
      const all = Array.from(m.values()).map(summaryOf).sort(byUpdated);
      const n = limitOf(o);
      return Promise.resolve(n ? all.slice(0, n) : all);
    },
    load: function(id) { return Promise.resolve(m.has(id) ? clone(m.get(id)) : null); },
    save: function(id, rec) { m.set(id, clone(rec)); return Promise.resolve(); },
    remove: function(id) { m.delete(id); return Promise.resolve(); },
    folders: function() { return Promise.resolve(clone(fl)); },
    saveFolders: function(l) { fl = clone(l || []); return Promise.resolve(); }
  };
}

// IndexedDB: 瀏覽器本機, 預設. 摘要與整筆分兩個 object store —— 列表不必把每筆的 history 讀出來;
// 資料夾清單另放 'misc' ( key 'folders' )
export function indexedDBStore(opt) {
  const name = (opt && opt.name) || 'wagent-history';
  let dbp = null;
  function db() {
    if(dbp) { return dbp; }
    dbp = new Promise(function(resolve, reject) {
      const r = indexedDB.open(name, 2);
      r.onupgradeneeded = function() {
        const d = r.result;
        if(!d.objectStoreNames.contains('summary')) { d.createObjectStore('summary'); }
        if(!d.objectStoreNames.contains('record')) { d.createObjectStore('record'); }
        if(!d.objectStoreNames.contains('misc')) { d.createObjectStore('misc'); }
      };
      r.onsuccess = function() { resolve(r.result); };
      r.onerror = function() { dbp = null; reject(r.error); };
    });
    return dbp;
  }
  function tx(stores, mode, fn) {
    return db().then(function(d) {
      return new Promise(function(resolve, reject) {
        const t = d.transaction(stores, mode);
        let out;
        t.oncomplete = function() { resolve(out); };
        t.onerror = t.onabort = function() { reject(t.error); };
        fn(t, function(v) { out = v; });
      });
    });
  }
  return {
    list: function(o) {
      return tx(['summary'], 'readonly', function(t, set) {
        const r = t.objectStore('summary').getAll();
        r.onsuccess = function() { set(r.result || []); };
      }).then(function(all) {
        all.sort(byUpdated);
        const n = limitOf(o);
        return n ? all.slice(0, n) : all;
      });
    },
    load: function(id) {
      return tx(['record'], 'readonly', function(t, set) {
        const r = t.objectStore('record').get(id);
        r.onsuccess = function() { set(r.result || null); };
      });
    },
    save: function(id, rec) {
      // structured clone 不吃 function / undefined 以外的怪東西, 先 JSON 一輪, 跟其他 store 存的一樣
      const c = clone(rec);
      return tx(['summary', 'record'], 'readwrite', function(t) {
        t.objectStore('summary').put(summaryOf(c), id);
        t.objectStore('record').put(c, id);
      });
    },
    remove: function(id) {
      return tx(['summary', 'record'], 'readwrite', function(t) {
        t.objectStore('summary').delete(id);
        t.objectStore('record').delete(id);
      });
    },
    folders: function() {
      return tx(['misc'], 'readonly', function(t, set) {
        const r = t.objectStore('misc').get('folders');
        r.onsuccess = function() { set(r.result || []); };
      });
    },
    saveFolders: function(l) {
      const c = clone(l || []);
      return tx(['misc'], 'readwrite', function(t) { t.objectStore('misc').put(c, 'folders'); });
    }
  };
}

// HTTP: host 的後端. REST 約定 ( url 例如 /api/agent/chats ):
//   GET    {url}?limit=N  -> 200 [摘要...] ( 依 updated 新到舊; limit 不支援可忽略 )
//   GET    {url}/{id}     -> 200 record;  404 = 沒有 ( 回 null )
//   PUT    {url}/{id}     body = record -> 200 / 204
//   DELETE {url}/{id}     -> 200 / 204 / 404 ( 都算成功 )
// 資料夾 ( opt.folders: true 用 {url}/_folders, 或直接給網址; 不給就不碰, 空資料夾只記在記憶體 ):
//   GET    {folders}      -> 200 [{name, locked?, meta?}...]; 404 = 還沒有 ( 回 [] )
//   PUT    {folders}      body = 整份清單 -> 200 / 204
//   改名 / 刪除資料夾時, 裡面的紀錄由 history 一筆一筆 PUT ( folder 欄位改掉 ). 後端要一次做完的話,
//   在 store 上加 moveFolder(from, to) 自己呼叫後端 ( 見 README )
// opt.headers: 物件或回傳物件的函式 ( CSRF token 會換 ); 使用者隔離與權限是後端的事
export function httpStore(opt) {
  opt = opt || {};
  const base = String(opt.url || '').replace(/\/+$/, '');
  const f = opt.fetch || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  function headers(extra) {
    const h = typeof opt.headers === 'function' ? opt.headers() : opt.headers;
    return Object.assign({}, h || {}, extra || {});
  }
  function req(method, path, body, okStatus) {
    return f(base + path, {
      method: method,
      credentials: opt.credentials || 'same-origin',
      headers: headers(body ? {'content-type': 'application/json'} : null),
      body: body ? JSON.stringify(body) : undefined
    }).then(function(r) {
      if(okStatus && okStatus.indexOf(r.status) >= 0) { return r; }
      if(!r.ok) { throw new Error(`history store: ${method} ${base + path} -> ${r.status}`); }
      return r;
    });
  }
  const enc = encodeURIComponent;
  const fu = opt.folders === true ? base + '/_folders' : (opt.folders ? String(opt.folders) : null);
  function freq(method, body) {
    return f(fu, {
      method: method,
      credentials: opt.credentials || 'same-origin',
      headers: headers(body ? {'content-type': 'application/json'} : null),
      body: body ? JSON.stringify(body) : undefined
    }).then(function(r) {
      if(method === 'GET' && r.status === 404) { return []; }
      if(!r.ok) { throw new Error(`history store: ${method} ${fu} -> ${r.status}`); }
      return method === 'GET' ? r.json() : null;
    });
  }
  const st = {
    list: function(o) {
      const n = limitOf(o);
      return req('GET', n ? `?limit=${n}` : '').then(function(r) { return r.json(); })
        .then(function(a) { return Array.isArray(a) ? a : []; });
    },
    load: function(id) {
      return req('GET', '/' + enc(id), null, [404]).then(function(r) { return r.status === 404 ? null : r.json(); });
    },
    save: function(id, rec) { return req('PUT', '/' + enc(id), rec).then(function() {}); },
    remove: function(id) { return req('DELETE', '/' + enc(id), null, [404]).then(function() {}); }
  };
  if(fu) {
    st.folders = function() { return freq('GET').then(function(a) { return Array.isArray(a) ? a : []; }); };
    st.saveFolders = function(l) { return freq('PUT', l || []).then(function() {}); };
  }
  return st;
}

function defaultStore() {
  return typeof indexedDB !== 'undefined' ? indexedDBStore() : memoryStore();
}

// ── 請模型取標題 ───────────────────────────────────────────────────
const TITLE_PROMPT = 'Give this conversation a short title in the language the user writes in: at most 20 characters ' +
  'for Chinese / Japanese / Korean, otherwise at most 6 words. Output only the title, no quotes or punctuation at the end.';
function titleText(transcript) {
  const lines = [];
  (transcript || []).some(function(e) {
    if(e.role === 'user' && e.text) { lines.push('User: ' + String(e.text).slice(0, 1000)); }
    if(e.role === 'assistant' && e.text) { lines.push('Assistant: ' + String(e.text).slice(0, 1000)); }
    return lines.length >= 3;
  });
  return lines.join('\n');
}
// opt.title: {provider, model} 經 rt.llm 呼叫, 或 function(record) -> Promise<string>
function askTitle(rt, t, rec) {
  if(typeof t === 'function') { return Promise.resolve(t(rec)); }
  if(!(rt && rt.llm && t && t.provider && t.model)) { return Promise.resolve(null); }
  const text = titleText(rec.transcript);
  const body = t.provider === 'anthropic'
    ? {model: t.model, max_tokens: 60, system: TITLE_PROMPT, messages: [{role: 'user', content: text}]}
    : {model: t.model, messages: [{role: 'system', content: TITLE_PROMPT}, {role: 'user', content: text}]};
  return rt.llm(t.provider, body).then(function(j) {
    const out = t.provider === 'anthropic'
      ? (j.content || []).filter(function(b) { return b.type === 'text'; }).map(function(b) { return b.text; }).join('')
      : ((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '');
    return out;
  });
}

// ── createHistory ──────────────────────────────────────────────────
// opt:
//   store    見上方; 不給就是 indexedDBStore() ( 沒有 IndexedDB 時 memoryStore )
//   images   存檔的 session 只留最新幾張圖 ( 預設 1; 給 null 不裁 )
//   title    {provider, model} 或 function(record) -> Promise<string>: 第一輪結束後請它取標題 ( 失敗沿用第一句話 )
//   titleLength  預設標題的長度上限 ( 40 )
//   prefix   新 id 的前綴 ( 'c_' )
//
// h.attach(chat): 接上對話介面. chat 要有 on(ev, fn) / transcript() / restore(list) / busy() / session()
//   ( session(): 目前的 session key, rt.sessions 與 transport.reset 用 ). 每輪結束 ( busy 變 false ) 存一次
// h.list({limit}) / h.open(id) / h.new() / h.remove(id) / h.current() / h.meta(obj?) / h.save()
// h.update(id, {title, pinned, folder, meta}) / h.rename(id, title) / h.fork(id, {title, suffix}) -> 新的 record
//   ( update 搬進一個還沒有的資料夾時, 資料夾清單也一併加上 )
// 資料夾: h.folders({items}?) -> [{name, locked?, meta?, count}] ( 存下來的 ∪ 紀錄上的, 依名字排; 給 items 就不再 list 一次 )
//   h.addFolder(name, {locked, meta}?) 新增 ( 已有就改旗標 ) / h.lockFolder(name, locked = true)
//   h.renameFolder(from, to) 改名, 裡面的紀錄跟著改 ( to 已存在 = 合併 )
//   h.removeFolder(name, {records: 'keep' | 'delete'}) 刪掉; 裡面的紀錄預設移出, 'delete' 一起刪
// h.on(ev, fn) / h.off(ev, fn?): 'saved' (record) / 'list' ( 列表可能變了 ) / 'current' ({id, title}) / 'error' (Error)
//   'folder' ({op: 'add' | 'update' | 'rename' | 'remove', name, to?, records?}) 資料夾變了 ( 接後端用 )
export function createHistory(rt, opt) {
  opt = opt || {};
  const store = opt.store || defaultStore();
  const images = opt.images === undefined ? 1 : opt.images;
  const handlers = {};
  function emit(ev, v) {
    (handlers[ev] || []).forEach(function(fn) {
      try { fn(v); } catch(e) { console.error('[wagent] history ' + ev + ' listener failed', e); }
    });
  }
  let chat = null;
  // 目前這一筆. id 為 null = 新對話, 第一次存時才給 id
  let cur = {id: null, created: null, title: null, titled: false, meta: {}, pinned: false, folder: null};
  // 存檔排隊: 同一筆不能兩次 save 交錯 ( 後到的舊資料蓋掉新的 )
  let chain = Promise.resolve();
  function queue(fn) {
    const p = chain.then(fn);
    chain = p.catch(function() {});
    return p;
  }
  function fail(e) { emit('error', e); throw e; }

  // ── 資料夾清單 ( store 沒有 folders() 就記在這 ) ──
  let memFolders = [];
  function loadFolders() {
    if(store.folders) { return store.folders().then(normFolders); }
    return Promise.resolve(clone(memFolders));
  }
  function writeFolders(l) {
    l = normFolders(l).sort(byName);
    memFolders = clone(l);
    return (store.saveFolders ? store.saveFolders(clone(l)) : Promise.resolve()).then(function() { return l; });
  }
  // from 裡的紀錄搬到 to ( null = 移出 ). 在 queue 裡呼叫 ( 不能再排 queue, 會卡住 )
  function moveRecords(from, to) {
    if(cur.folder === from) { cur.folder = to || null; }
    if(store.moveFolder) { return store.moveFolder(from, to || null); }
    return store.list({}).then(function(items) {
      return items.filter(function(it) { return it.folder === from; }).reduce(function(p, it) {
        return p.then(function() {
          return store.load(it.id).then(function(r) {
            if(!r) { return; }
            if(to) { r.folder = to; } else { delete r.folder; }
            return store.save(r.id, r);
          });
        });
      }, Promise.resolve());
    });
  }
  function folderChanged(ev) {
    emit('folder', ev);
    emit('list');
  }
  function setCur(c) {
    cur = c;
    emit('current', {id: cur.id, title: cur.title});
  }
  function idle() {
    if(chat && chat.busy()) { return Promise.reject(new Error('history: the conversation is busy')); }
    return Promise.resolve();
  }

  function save() {
    if(!chat) { return Promise.resolve(null); }
    return queue(function() {
      const transcript = chat.transcript();
      // 還沒說過話就不存空紀錄
      if(!transcript.some(function(e) { return e.role === 'user'; })) { return null; }
      const c = cur;
      const exp = rt && rt.sessions ? rt.sessions.export(chat.session(), images == null ? null : {images: images}) : Promise.resolve(null);
      return exp.then(function(session) {
        const now = Date.now();
        const isNew = !c.id;
        if(isNew) { c.id = newId(opt.prefix); c.created = now; }
        if(!c.title) { c.title = defaultTitle(transcript, opt.titleLength); }
        const rec = {
          v: 1, id: c.id, title: c.title, created: c.created, updated: now,
          provider: (session && session.provider) || null, model: (session && session.model) || null,
          turns: transcript.filter(function(e) { return e.role === 'user'; }).length,
          session: session || null, transcript: transcript, meta: c.meta || {}
        };
        if(c.pinned) { rec.pinned = true; }
        if(c.folder) { rec.folder = c.folder; }
        if(c.forkOf) { rec.forkOf = c.forkOf; }
        return store.save(rec.id, rec).then(function() {
          if(cur === c && isNew) { emit('current', {id: c.id, title: c.title}); }
          emit('saved', rec);
          emit('list');
          if(opt.title && !c.titled) { c.titled = true; retitle(c, rec); }
          return rec;
        });
      }).catch(fail);
    });
  }
  // 請模型取標題, 取到了再存一次 ( 只改 title; 這段時間又存過的話以最新的那份為底 )
  function retitle(c, rec) {
    askTitle(rt, opt.title, rec).then(function(t) {
      t = String(t || '').replace(/\s+/g, ' ').trim().replace(/^["'「『]+|["'」』]+$/g, '');
      // 這段時間使用者自己改了名 ( rename ) 就不蓋掉
      if(!t || c.renamed) { return; }
      c.title = t.slice(0, 80);
      return queue(function() {
        return store.load(c.id).then(function(r) {
          if(!r || c.renamed) { return; }
          r.title = c.title;
          return store.save(c.id, r).then(function() {
            if(cur === c) { emit('current', {id: c.id, title: c.title}); }
            emit('saved', r);
            emit('list');
          });
        });
      });
    }).catch(function(e) { console.warn('[wagent] history: title failed', e); });
  }

  const h = {
    store: store,
    attach: function(c) {
      chat = c;
      c.on('busy', function(b) { if(!b) { save().catch(function() {}); } });
      return h;
    },
    on: function(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); return h; },
    off: function(ev, fn) { offH(handlers, ev, fn); return h; },
    current: function() { return cur.id; },
    title: function() { return cur.title; },
    // host 的 meta: 給了就合併進這一筆 ( 下次存時寫入 ), 不給就回目前的
    meta: function(o) {
      if(o === undefined) { return cur.meta; }
      cur.meta = Object.assign({}, cur.meta || {}, o || {});
      return cur.meta;
    },
    list: function(o) { return store.list(o || {}).catch(fail); },
    save: save,
    // 開舊的: 先 reset 再 import ( reset 會清掉還沒套用的 import ), 再換畫面的紀錄
    open: function(id) {
      return idle().then(function() { return chain; }).then(function() { return store.load(id); }).then(function(rec) {
        if(!rec) { throw new Error('history: no such conversation: ' + id); }
        const key = chat.session();
        if(rt && rt.transport) { rt.transport.reset(key); }
        const imp = rt && rt.sessions && rec.session ? rt.sessions.import(key, rec.session) : Promise.resolve();
        return imp.then(function() {
          setCur({id: rec.id, created: rec.created, title: rec.title, titled: true, meta: rec.meta || {},
            pinned: !!rec.pinned, folder: rec.folder || null, forkOf: rec.forkOf || null});
          chat.restore(rec.transcript || []);
          return rec;
        });
      }).catch(fail);
    },
    // 開新的: 清掉 agent 那邊的對話與畫面的紀錄; 下一輪結束時才產生新的一筆
    new: function() {
      return idle().then(function() { return chain; }).then(function() {
        if(rt && rt.transport) { rt.transport.reset(chat.session()); }
        setCur({id: null, created: null, title: null, titled: false, meta: {}, pinned: false, folder: null});
        chat.restore([]);
      });
    },
    // 改一筆的 title / pinned / folder / meta ( meta 合併 ). 不動 updated —— 釘選、搬資料夾不該讓它跑到列表最上面.
    // 改的是目前這一筆就一併改記憶體裡的, 下一輪存檔時才不會蓋回去
    update: function(id, patch) {
      patch = patch || {};
      return queue(function() {
        return store.load(id).then(function(r) {
          if(!r) { throw new Error('history: no such conversation: ' + id); }
          if('title' in patch) { r.title = String(patch.title || '').trim() || r.title; }
          if('pinned' in patch) { if(patch.pinned) { r.pinned = true; } else { delete r.pinned; } }
          let added = null;
          if('folder' in patch) {
            const f = folderName(patch.folder);
            if(f) { r.folder = f; added = f; } else { delete r.folder; }
          }
          if(patch.meta) { r.meta = Object.assign({}, r.meta || {}, patch.meta); }
          // 搬進新的資料夾: 清單也記上, 之後搬空了資料夾還在
          const fp = !added ? Promise.resolve(false) : loadFolders().then(function(l) {
            if(l.some(function(x) { return x.name === added; })) { return false; }
            return writeFolders(l.concat([{name: added}])).then(function() { return true; });
          });
          return fp.then(function(isNew) { return store.save(id, r).then(function() { return isNew; }); }).then(function(isNew) {
            if(isNew) { emit('folder', {op: 'add', name: added}); }
            if(cur.id === id) {
              if('title' in patch) { cur.title = r.title; cur.renamed = true; }
              cur.pinned = !!r.pinned;
              cur.folder = r.folder || null;
              cur.meta = r.meta || {};
              emit('current', {id: cur.id, title: cur.title});
            }
            emit('saved', r);
            emit('list');
            return r;
          });
        });
      }).catch(fail);
    },
    rename: function(id, title) { return h.update(id, {title: title}); },
    // 分支: 複製一筆成新的 ( 新 id, 標題由呼叫端給, 預設加 suffix ), 不自動開啟. 回傳新的 record
    fork: function(id, o) {
      o = o || {};
      return queue(function() {
        return store.load(id).then(function(r) {
          if(!r) { throw new Error('history: no such conversation: ' + id); }
          const now = Date.now();
          const c = clone(r);
          c.id = newId(opt.prefix);
          c.title = o.title || ((r.title || '') + (o.suffix == null ? ' (2)' : o.suffix));
          c.created = now;
          c.updated = now;
          c.forkOf = r.id;
          delete c.pinned;
          return store.save(c.id, c).then(function() { emit('saved', c); emit('list'); return c; });
        });
      }).catch(fail);
    },
    folders: function(o) {
      const ip = o && Array.isArray(o.items) ? Promise.resolve(o.items) : store.list({});
      return Promise.all([loadFolders(), ip]).then(function(v) {
        const map = {};
        v[0].forEach(function(f) { map[f.name] = Object.assign({}, f, {count: 0}); });
        v[1].forEach(function(it) {
          if(!it.folder) { return; }
          (map[it.folder] = map[it.folder] || {name: it.folder, count: 0}).count++;
        });
        return Object.keys(map).map(function(k) { return map[k]; }).sort(byName);
      }).catch(fail);
    },
    addFolder: function(name, o) {
      name = folderName(name);
      if(!name) { return Promise.reject(new Error('history: folder name is empty')); }
      o = o || {};
      return queue(function() {
        return loadFolders().then(function(l) {
          const f = l.find(function(x) { return x.name === name; });
          const op = f ? 'update' : 'add';
          const n = Object.assign({}, f || {name: name});
          if('locked' in o) { n.locked = !!o.locked; }
          if('meta' in o) { n.meta = o.meta; }
          return writeFolders(l.filter(function(x) { return x.name !== name; }).concat([n])).then(function() {
            folderChanged({op: op, name: name});
            return normFolders([n])[0];
          });
        });
      }).catch(fail);
    },
    lockFolder: function(name, locked) { return h.addFolder(name, {locked: locked !== false}); },
    renameFolder: function(from, to) {
      from = folderName(from);
      to = folderName(to);
      if(!from || !to) { return Promise.reject(new Error('history: folder name is empty')); }
      if(from === to) { return Promise.resolve(); }
      return queue(function() {
        return loadFolders().then(function(l) {
          const src = l.find(function(x) { return x.name === from; });
          const dst = l.find(function(x) { return x.name === to; });
          const next = l.filter(function(x) { return x.name !== from; });
          if(!dst) { next.push(Object.assign({}, src || {}, {name: to})); }
          return moveRecords(from, to).then(function() { return writeFolders(next); });
        }).then(function() {
          if(cur.id) { emit('current', {id: cur.id, title: cur.title}); }
          folderChanged({op: 'rename', name: from, to: to});
        });
      }).catch(fail);
    },
    removeFolder: function(name, o) {
      name = folderName(name);
      const del = o && o.records === 'delete';
      let hitCur = false;
      return queue(function() {
        const recs = !del ? moveRecords(name, null) : store.list({}).then(function(items) {
          return items.filter(function(it) { return it.folder === name; }).reduce(function(p, it) {
            if(it.id === cur.id) { hitCur = true; }
            return p.then(function() { return store.remove(it.id); });
          }, Promise.resolve());
        });
        return recs.then(loadFolders).then(function(l) {
          return writeFolders(l.filter(function(x) { return x.name !== name; }));
        }).then(function() {
          folderChanged({op: 'remove', name: name, records: del ? 'delete' : 'keep'});
        });
      }).then(function() {
        // 目前這一筆被刪了: 開新的 ( 要等 queue 空出來, 所以放在外面 )
        if(hitCur) { return h.new().catch(function() { setCur({id: null, created: null, title: null, titled: false, meta: {}, pinned: false, folder: null}); }); }
      }).catch(fail);
    },
    // 刪的是目前這一筆就順便開新的 ( 不然下一輪又把它存回來 )
    remove: function(id) {
      return chain.then(function() { return store.remove(id); }).then(function() {
        emit('list');
        if(id === cur.id) { return h.new().catch(function() { setCur({id: null, created: null, title: null, titled: false, meta: {}, pinned: false, folder: null}); }); }
      }).catch(fail);
    }
  };
  return h;
}

// ── createConversation ─────────────────────────────────────────────
// 不依賴 block 的對話層 ( chat block 的 base 做的同一件事, 少了 block / sandbox / 自動修正 ).
// opt:
//   session   session key ( 必要: 固定一個, 例如 'musicgen' )
//   store / images / title / titleLength / prefix   給了 store ( 或 history: true ) 就掛上 createHistory
//
// conv.send(text, {auto, attachments}) -> Promise<{reply, ...}>; 跑著的時候自動變成排隊 ( nudge ), 回 {queued: true}
//   attachments: 使用者附的圖 / 音訊, 每個是 dataURL 或 {kind?, mediaType, data, name?, preview?} ( 見 media.js );
//                preview 是給人看的縮圖, 只進紀錄, 不送給模型
// conv.abort() -> bool  中止進行中的那一輪 ( 沒在跑就回 false ): send 的 promise 以 lderror 1047 reject,
//                       發 'aborted' 而不是 'error'; 做完的步驟留在對話裡, 「繼續」接得上
// conv.busy() / conv.transcript() / conv.restore(list) / conv.session()
// conv.on(ev, fn) / conv.off(ev, fn?):
//   'user'        (entry)   使用者的發話進了紀錄 ( 排隊的另有 'queued' )
//   'delta'       (text)    模型的文字 ( 串流 )
//   'thinking'    (text)    模型推理的文字 ( 串流, 差量 )
//   'thinking-end' (entry)  這段推理結束了 ( 已進紀錄的那一筆, 另帶 ms: 經過時間, tokensEst: 估計 token 數 )
//   'tool'        (entry)   tool 開始 ( entry.ok 為 null ) 與結束 ( ok: true / false, error: 訊息 ); 同一個 entry 物件
//   'reply'       (text)    這一輪的最後回覆
//   'error'       (Error)   這一輪失敗 ( 中止不算, 見 'aborted' )
//   'aborted'     ({dropped})  這一輪被 abort() 中止了; dropped: 還沒送進去就丟掉的插話 ( 紀錄裡那幾筆標 dropped: true )
//   'info'        (text)    系統訊息 ( 對話壓縮了 )
//   'busy'        (bool)
//   'progress'    (p)       每次 LLM 呼叫的進度 ( 欄位見 progress.js, 外加本輪累計 p.turn )
//   'queued'      (text) / 'nudge-taken' (texts)
//   'restore'     (list)    紀錄整份換掉了 ( 開舊的 / 開新的 ), 照 list 重畫
// 有掛歷史時: conv.history 與捷徑 conv.list / open / new / remove / current / meta
//
// 〈紀錄〉transcript: 一則一筆, 依時間排, {role, at, ...}
//   user       {text, auto?, queued?, attachments?}  attachments: [{kind, mediaType, name?, preview | data}]
//                                             有給 preview 就只存 preview, 否則存原檔的 data ( base64 )
//   thinking   {text}                         模型推理的文字。一段一筆, 依實際順序 ( 遇到文字 / tool / 一輪結束就切 )
//   assistant  {text}                         ( tool 呼叫前的段落各自一筆 )
//   tool       {tool, path, input, ok, error}  input 已截斷 ( clipInput ); ok: null 執行中 / true / false;
//                                             error: 失敗訊息 ( 舊紀錄可能只有 error: true )
//   error      {message, id, payload}
//   info       {text: 'aborted', key: 'aborted'}  被 abort() 中止
//   info       {text, key}
// 拿掉 on 掛上的 listener ( 不給 fn 就拿掉這個事件全部的 )
function offH(handlers, ev, fn) {
  if(!handlers[ev]) { return; }
  handlers[ev] = fn ? handlers[ev].filter(function(f) { return f !== fn; }) : [];
}

export function createConversation(rt, opt) {
  opt = opt || {};
  if(!opt.session) { throw new Error('createConversation: opt.session is required'); }
  const transport = rt.transport;
  const handlers = {};
  function emit(ev, v) {
    (handlers[ev] || []).forEach(function(fn) {
      try { fn(v); } catch(e) { console.error('[wagent] conversation ' + ev + ' listener failed', e); }
    });
  }
  let log = [];
  let seg = '';
  let think = null;   // 進行中的推理 {text, startedAt}
  let busy = false;
  let turn = null;
  function record(e) { e.at = Date.now(); log.push(e); return e; }
  function flushSeg() {
    if(seg) { record({role: 'assistant', text: seg}); }
    seg = '';
  }
  function flushThink() {
    if(!think) { return; }
    const t = think;
    think = null;
    if(!t.text) { return; }
    const e = record({role: 'thinking', text: t.text});
    const c = countChars(t.text);
    emit('thinking-end', Object.assign({}, e, {ms: e.at - t.startedAt, tokensEst: estimate(c.ascii, c.other)}));
  }
  function onProgress(p) {
    const t = turn;
    if(!t || !p) { return; }
    if(p.phase === 'waiting' && t.cur !== p.startedAt) { t.cur = p.startedAt; t.calls++; }
    const out = p.outTokens != null ? p.outTokens : (p.outTokensEst || 0);
    const ended = p.phase === 'done' || p.phase === 'error';
    if(ended) { t.outDone += out; t.inDone += p.inTokens || 0; t.cur = null; }
    emit('progress', Object.assign({}, p, {turn: {
      startedAt: t.startedAt, calls: t.calls,
      outTokens: t.outDone + (ended ? 0 : out),
      inTokens: t.inDone + (ended ? 0 : (p.inTokens || 0))
    }}));
  }
  const conv = {
    on: function(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); return conv; },
    off: function(ev, fn) { offH(handlers, ev, fn); return conv; },
    session: function() { return opt.session; },
    busy: function() { return busy; },
    abort: function() {
      if(!busy || !transport.abort) { return false; }
      transport.abort();
      return true;
    },
    transcript: function() { return log.slice(); },
    restore: function(list) {
      log = Array.isArray(list) ? list.slice() : [];
      seg = '';
      think = null;
      emit('restore', log.slice());
    },
    send: function(text, o) {
      const files = normAttachments(o && o.attachments);
      // 送給模型的不帶 preview
      const wire = files.map(function(a) { return {kind: a.kind, mediaType: a.mediaType, data: a.data, name: a.name}; });
      function userEntry(e) {
        if(files.length) { e.attachments = transcriptAttachments(files); }
        return e;
      }
      if(busy) {
        transport.nudge(text, wire);
        record(userEntry({role: 'user', text: text, queued: true}));
        emit('queued', text);
        return Promise.resolve({queued: true});
      }
      busy = true;
      turn = {startedAt: Date.now(), calls: 0, cur: null, outDone: 0, inDone: 0};
      emit('user', record(userEntry({role: 'user', text: text, auto: !!(o && o.auto)})));
      seg = '';
      think = null;
      emit('busy', true);
      return transport.send(text, {
        session: opt.session,
        attachments: wire,
        onDelta: function(t) { flushThink(); seg += t; emit('delta', t); },
        onThinking: function(t) {
          if(!think) { think = {text: '', startedAt: Date.now()}; }
          think.text += t;
          emit('thinking', t);
        },
        onTool: function(ev) {
          if(ev.phase !== 'end') {
            flushThink();
            flushSeg();
            const input = ev.input || {};
            return emit('tool', record({role: 'tool', tool: ev.tool, path: input.path || null, input: clipInput(input), ok: null, error: null}));
          }
          for(let i = log.length - 1; i >= 0; i--) {
            const e = log[i];
            if(e.role === 'tool' && e.tool === ev.tool && e.ok === null) {
              e.ok = !ev.error;
              e.error = ev.error ? (ev.message || 'failed') : null;
              return emit('tool', e);
            }
          }
        },
        onCompact: function(c) {
          const m = c && c.error ? 'compact failed: ' + c.error : 'compacted';
          record({role: 'info', text: m, key: c && c.error ? 'compact-failed' : 'compacted'});
          emit('info', m);
        },
        onNudge: function(texts) { emit('nudge-taken', texts); },
        onProgress: onProgress
      }).then(function(j) {
        flushThink();
        busy = false; turn = null; seg = '';
        // 只有 tool、沒有文字的一輪不留空的 assistant
        if(j.reply) { record({role: 'assistant', text: j.reply}); }
        emit('reply', j.reply || '');
        emit('busy', false);
        return j;
      }, function(e) {
        busy = false; turn = null;
        flushThink();
        flushSeg();
        if(e && e.name === 'lderror' && +e.id === 1047) {
          const dropped = e.dropped || [];
          // 沒送進去的插話: 從最後往前標掉那幾筆排隊的
          let n = dropped.length;
          for(let i = log.length - 1; i >= 0 && n > 0; i--) {
            if(log[i].role === 'user' && log[i].queued && !log[i].dropped) { log[i].dropped = true; n--; }
          }
          record({role: 'info', text: 'aborted', key: 'aborted'});
          emit('aborted', {dropped: dropped});
          emit('busy', false);
          throw e;
        }
        record({role: 'error', message: String((e && e.message) || e), id: (e && e.id) || null, payload: (e && e.payload) || null});
        emit('error', e);
        emit('busy', false);
        throw e;
      });
    }
  };
  if(opt.store || opt.history) {
    const h = conv.history = createHistory(rt, opt).attach(conv);
    ['list', 'open', 'new', 'remove', 'current', 'meta'].forEach(function(k) { conv[k] = h[k]; });
  }
  return conv;
}
