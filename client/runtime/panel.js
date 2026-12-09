// createChatPanel(root, opt): 不用 @plotdb/block 的頁面也能放一個 chat panel。
// 這裡只是薄薄一層: 載入 block 需要的函式庫、建 block manager、建 chat block ( 需要的話再加一個 history block ),
// 外觀與行為都是 chat block 本身 ( 選項見 README 的 chat block ), 已經在用 @plotdb/block 的頁面直接建 block 即可。
//
//   const panel = await createChatPanel(document.getElementById('chat'), {
//     rt,                          // createRuntime 的結果 ( 必要 ): transport 與模型選單都從它來
//     session: 'studio', history,  // 其餘選項原樣交給 chat block 的 data ( lang / ui / strings / modelGroup ... )
//     lib: '/assets/lib',          // 函式庫的根目錄 ( 預設同 createRuntime 的 DEFAULTS ), 底下是 <name>/main/...
//     historyPanel: {root, ...}    // 選用: 另外放一個 history block ( root 以外的欄位交給它的 data )
//   });
//   panel.send(text)  panel.busy()  panel.on(ev, fn)  panel.off(ev, fn)  panel.chat ( chat block 的 interface )
//   panel.history ( history block 的 interface, 有給 historyPanel 才有 )  panel.destroy()
//
// 載入: proxise / @plotdb/semver / @plotdb/csscope / @plotdb/rescope / @plotdb/block 從 {lib}/<name>/main/index.min.js,
// chat / history block 從 {lib}/@plotdb/wagent/main/block/... ; 頁面上已經有 ( window.block 等 ) 就不重載。
// markdown: marked + DOMPurify 頁面沒有就從 opt.markdown 的網址載 ( 預設 cdnjs ); markdown: false 只顯示純文字。
// 版面: panel 會撐滿 root ( height: 100% ), 只有對話紀錄那塊捲動。root 放在 flex / grid 裡時記得給它 min-height: 0
const MARKDOWN = {
  marked: 'https://cdnjs.cloudflare.com/ajax/libs/marked/12.0.2/marked.min.js',
  purify: 'https://cdnjs.cloudflare.com/ajax/libs/dompurify/3.1.6/purify.min.js'
};
// [全域名稱, 套件名稱], 順序就是載入順序 ( block 依賴前面幾個 )
const LIBS = [['proxise', 'proxise'], ['semver', '@plotdb/semver'], ['csscope', '@plotdb/csscope'],
  ['rescope', '@plotdb/rescope'], ['block', '@plotdb/block']];

const loading = {};
function script(url) {
  if(loading[url]) { return loading[url]; }
  return loading[url] = new Promise(function(res, rej) {
    const s = document.createElement('script');
    s.src = url;
    s.onload = function() { res(); };
    s.onerror = function() { delete loading[url]; rej(new Error('createChatPanel: failed to load ' + url)); };
    document.head.appendChild(s);
  });
}

async function deps(o) {
  for(const [g, name] of LIBS) {
    if(!window[g]) { await script(`${o.lib}/${name}/main/index.min.js`); }
  }
  if(o.markdown === false) { return; }
  const md = Object.assign({}, MARKDOWN, typeof o.markdown === 'object' ? o.markdown : {});
  // 載不到不擋: chat block 沒有 marked / DOMPurify 就顯示純文字
  await Promise.all([
    window.marked ? null : script(md.marked).catch(function(e) { console.warn('[wagent]', e.message); }),
    window.DOMPurify ? null : script(md.purify).catch(function(e) { console.warn('[wagent]', e.message); })
  ]);
}

// 同一個 lib 共用一個 manager ( block 的 class 只載一次 )
const managers = {};
function manager(lib) {
  return managers[lib] = managers[lib] || new window.block.manager({
    registry: function(o) {
      const p = o.path || ({js: 'index.min.js', css: 'index.min.css'}[o.type] || 'index.html');
      return `${lib}/${o.name}/${o.version || 'main'}/${p}`;
    }
  });
}

export async function createChatPanel(root, opt) {
  opt = opt || {};
  if(!root) { throw new Error('createChatPanel: root is required'); }
  if(!opt.rt) { throw new Error('createChatPanel: opt.rt is required'); }
  const o = {lib: (opt.lib || '/assets/lib').replace(/\/+$/, ''), markdown: opt.markdown};
  await deps(o);
  const mgr = manager(o.lib);
  const data = Object.assign({transport: opt.rt.transport, models: opt.rt}, opt);
  ['rt', 'lib', 'historyPanel'].forEach(function(k) { delete data[k]; });
  if(opt.markdown === false) { data.markdown = false; } else { delete data.markdown; }
  if(opt.models === false) { delete data.models; }

  const cls = await mgr.get({name: '@plotdb/wagent', path: 'block/chat/index.html'});
  const inst = await cls.create({root, data});
  const chat = inst.interface();
  const insts = [inst];

  let hist = null;
  if(opt.historyPanel) {
    if(!opt.history) { throw new Error('createChatPanel: historyPanel needs opt.history'); }
    const hp = Object.assign({}, opt.historyPanel);
    const hroot = hp.root;
    delete hp.root;
    if(!hroot) { throw new Error('createChatPanel: historyPanel.root is required'); }
    const hcls = await mgr.get({name: '@plotdb/wagent', path: 'block/history/index.html'});
    const hinst = await hcls.create({root: hroot, data: Object.assign({history: opt.history, lang: opt.lang}, hp)});
    hist = hinst.interface();
    insts.push(hinst);
  }

  return {
    chat: chat,
    history: hist,
    el: root,
    send: function(text, o) { return chat.send(text, o); },
    busy: function() { return chat.busy(); },
    on: function(ev, fn) { chat.on(ev, fn); return this; },
    off: function(ev, fn) { if(chat.off) { chat.off(ev, fn); } return this; },
    destroy: function() {
      return Promise.all(insts.map(function(i) { return i.detach(); }));
    }
  };
}
