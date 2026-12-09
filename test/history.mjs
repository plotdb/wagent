// 對話歷史 ( client/runtime/history.js ): store 介面、record 格式、每輪結束存檔、開舊的 / 開新的 / 刪除、
// http store 的 REST 約定、不依賴 block 的 createConversation.
import express from 'express';
import assert from 'node:assert';
import {
  createHistory, createConversation, memoryStore, httpStore, newId, ID_RE, summaryOf, defaultTitle, clipInput, normFolders
} from '../client/runtime/history.js';

const ok = (m) => console.log(`  ✓ ${m}`);
const tick = () => new Promise((r) => setTimeout(r, 0));
const wait = async (fn, n = 200) => { for(let i = 0; i < n; i++) { if(fn()) { return; } await tick(); } throw new Error('timeout'); };

// ── 小工具 ──
for(let i = 0; i < 50; i++) { assert.ok(ID_RE.test(newId()), 'id 範圍'); }
assert.ok(newId().startsWith('c_'));
ok('newId 落在 [A-Za-z0-9_-]{1,64}');
assert.strictEqual(defaultTitle([{role: 'user', text: 'fix', auto: true}, {role: 'user', text: '  幫我\n把副歌   改成小調 '}]), '幫我 把副歌 改成小調');
assert.strictEqual(defaultTitle([{role: 'user', text: 'x'.repeat(50)}]).length, 41);
ok('預設標題: 第一句非自動的發話, 空白收合, 截斷');
const c = clipInput({path: 'a', content: 'y'.repeat(3000), deep: {a: {b: {c: {d: {e: 1}}}}}});
assert.ok(c.content.length < 2100 && c.content.endsWith('(+1000)'));
assert.strictEqual(c.deep.a.b.c.d, '{…}');
ok('clipInput 截斷長字串與太深的結構');
assert.deepStrictEqual(summaryOf({id: 'a', session: 1, transcript: 2, meta: {x: 1}}), {id: 'a', meta: {x: 1}});
ok('summaryOf 去掉 session / transcript');

// ── 假的 runtime 與對話介面 ──
function fakeRt() {
  const calls = [];
  const rt = {
    calls,
    sessions: {
      export: (key, o) => { calls.push(['export', key, o]); return Promise.resolve({v: 1, provider: 'openai', model: 'gpt-6-luna', format: 'openai', history: [{role: 'user', content: 'hi'}]}); },
      import: (key, d) => { calls.push(['import', key, d]); return Promise.resolve(); }
    },
    transport: {
      reset: (key) => calls.push(['reset', key]),
      nudge: (t) => calls.push(['nudge', t]),
      send: null
    },
    llm: (provider, body) => { calls.push(['llm', provider, body]); return Promise.resolve({choices: [{message: {content: '「小調副歌」'}}]}); }
  };
  return rt;
}
function fakeChat() {
  const h = {};
  let log = [];
  let busy = false;
  const chat = {
    on: (ev, fn) => { (h[ev] = h[ev] || []).push(fn); },
    transcript: () => log.slice(),
    restore: (l) => { log = l.slice(); },
    busy: () => busy,
    session: () => 'sess',
    // 模擬一輪
    turn: (text, reply) => {
      busy = true; (h.busy || []).forEach((f) => f(true));
      log.push({role: 'user', text, at: 1}, {role: 'assistant', text: reply, at: 2});
      busy = false; (h.busy || []).forEach((f) => f(false));
    },
    setBusy: (b) => { busy = b; }
  };
  return chat;
}

{
  const rt = fakeRt();
  const store = memoryStore();
  const chat = fakeChat();
  const h = createHistory(rt, {store}).attach(chat);
  const saved = [];
  h.on('saved', (r) => saved.push(r));
  assert.strictEqual(h.current(), null);
  // 空的不存
  await h.save();
  assert.strictEqual((await store.list()).length, 0);
  ok('還沒說話不存空紀錄');

  chat.turn('第一句', '好');
  await wait(() => saved.length === 1);
  const id1 = h.current();
  assert.ok(ID_RE.test(id1));
  const r1 = await store.load(id1);
  assert.deepStrictEqual(Object.keys(r1).sort(), ['created', 'id', 'meta', 'model', 'provider', 'session', 'title', 'transcript', 'turns', 'updated', 'v'].sort());
  assert.strictEqual(r1.v, 1);
  assert.strictEqual(r1.title, '第一句');
  assert.strictEqual(r1.provider, 'openai');
  assert.strictEqual(r1.model, 'gpt-6-luna');
  assert.strictEqual(r1.turns, 1);
  assert.strictEqual(r1.transcript.length, 2);
  assert.deepStrictEqual(rt.calls.find((c) => c[0] === 'export'), ['export', 'sess', {images: 1}]);
  ok('每輪結束存一筆: record 欄位齊全, session 以 images:1 匯出');

  h.meta({song: 'A'});
  chat.turn('第二句', '好');
  await wait(() => saved.length === 2);
  const r1b = await store.load(id1);
  assert.strictEqual(h.current(), id1);
  assert.strictEqual(r1b.turns, 2);
  assert.strictEqual(r1b.created, r1.created);
  assert.ok(r1b.updated >= r1.updated);
  assert.deepStrictEqual(r1b.meta, {song: 'A'});
  ok('同一段對話再存是同一筆 ( created 不變, turns 累加, meta 寫入 )');

  await h.new();
  assert.strictEqual(h.current(), null);
  assert.deepStrictEqual(chat.transcript(), []);
  assert.deepStrictEqual(rt.calls[rt.calls.length - 1], ['reset', 'sess']);
  await new Promise((r) => setTimeout(r, 5));
  chat.turn('另一件事', 'ok');
  await wait(() => saved.length === 3);
  const id2 = h.current();
  assert.notStrictEqual(id2, id1);
  const list = await h.list();
  assert.deepStrictEqual(list.map((x) => x.id), [id2, id1]);
  assert.ok(!('session' in list[0]) && !('transcript' in list[0]));
  assert.strictEqual((await h.list({limit: 1})).length, 1);
  ok('開新對話: reset + 清紀錄, 下一輪成新的一筆; list 依 updated 新到舊, 只有摘要, 支援 limit');

  rt.calls.length = 0;
  const rec = await h.open(id1);
  assert.strictEqual(h.current(), id1);
  assert.strictEqual(chat.transcript().length, 4);
  assert.deepStrictEqual(rt.calls.map((c) => c[0]), ['reset', 'import']);
  assert.strictEqual(rt.calls[1][2].model, 'gpt-6-luna');
  assert.deepStrictEqual(h.meta(), {song: 'A'});
  assert.strictEqual(rec.id, id1);
  ok('開舊的: 先 reset 再 import session, 換回 transcript 與 meta');

  chat.setBusy(true);
  await assert.rejects(h.open(id2), /busy/);
  await assert.rejects(h.new(), /busy/);
  chat.setBusy(false);
  ok('跑著的時候不能切換');

  await assert.rejects(h.open('nope'), /no such/);
  await h.remove(id2);
  assert.deepStrictEqual((await h.list()).map((x) => x.id), [id1]);
  assert.strictEqual(h.current(), id1);
  await h.remove(id1);
  assert.strictEqual(h.current(), null);
  assert.deepStrictEqual(chat.transcript(), []);
  ok('刪除; 刪的是目前這筆就開新的');
}

// ── 取標題 ──
{
  const rt = fakeRt();
  const store = memoryStore();
  const chat = fakeChat();
  const h = createHistory(rt, {store, title: {provider: 'openai', model: 'gpt-6-luna'}}).attach(chat);
  const cur = [];
  h.on('current', (c) => cur.push(c));
  chat.turn('請幫我把副歌改成小調, 然後節奏放慢一點', '好的');
  await wait(() => cur.some((c) => c.title === '小調副歌'));
  const id = h.current();
  assert.strictEqual((await store.load(id)).title, '小調副歌');
  const llm = rt.calls.filter((c) => c[0] === 'llm');
  assert.strictEqual(llm.length, 1);
  assert.strictEqual(llm[0][2].model, 'gpt-6-luna');
  chat.turn('再一句', 'ok');
  await tick(); await tick(); await tick();
  assert.strictEqual(rt.calls.filter((c) => c[0] === 'llm').length, 1);
  assert.strictEqual((await store.load(id)).title, '小調副歌');
  ok('title:{provider, model}: 第一輪後請模型取一次, 去掉引號, 之後存檔沿用');
}

// ── http store ( REST 約定 ) ──
{
  const db = new Map();
  const app = express();
  app.use(express.json({limit: '10mb'}));
  const seen = [];
  app.use((req, res, next) => { seen.push([req.method, req.url, req.get('x-csrf') || null]); next(); });
  app.get('/chats', (req, res) => {
    const all = [...db.values()].map(summaryOf).sort((a, b) => b.updated - a.updated);
    res.json(req.query.limit ? all.slice(0, +req.query.limit) : all);
  });
  app.get('/chats/:id', (req, res) => db.has(req.params.id) ? res.json(db.get(req.params.id)) : res.status(404).end());
  app.put('/chats/:id', (req, res) => { db.set(req.params.id, req.body); res.status(204).end(); });
  app.delete('/chats/:id', (req, res) => { db.delete(req.params.id); res.status(204).end(); });
  const srv = app.listen(0);
  const base = `http://localhost:${srv.address().port}`;
  let token = 't1';
  const s = httpStore({url: base + '/chats/', headers: () => ({'x-csrf': token})});
  assert.strictEqual(await s.load('none'), null);
  await s.save('a', {v: 1, id: 'a', title: 'A', updated: 1, session: {x: 1}, transcript: []});
  token = 't2';
  await s.save('b', {v: 1, id: 'b', title: 'B', updated: 2, session: {x: 2}, transcript: []});
  assert.deepStrictEqual((await s.list()).map((x) => x.id), ['b', 'a']);
  assert.deepStrictEqual((await s.list({limit: 1})).map((x) => x.id), ['b']);
  assert.deepStrictEqual((await s.load('a')).session, {x: 1});
  await s.remove('a');
  await s.remove('a');   // 404 也算成功
  assert.deepStrictEqual((await s.list()).map((x) => x.id), ['b']);
  assert.ok(seen.some((x) => x[0] === 'PUT' && x[1] === '/chats/a' && x[2] === 't1'));
  assert.ok(seen.some((x) => x[0] === 'PUT' && x[1] === '/chats/b' && x[2] === 't2'));
  assert.ok(seen.some((x) => x[0] === 'GET' && x[1] === '/chats?limit=1'));
  const bad = httpStore({url: base + '/nowhere'});
  await assert.rejects(bad.save('x', {}), /404/);
  ok('httpStore: GET ?limit / GET :id ( 404 -> null ) / PUT / DELETE ( 404 ok ), headers 可為函式, 其他錯誤 reject');
  srv.close();
}

// ── createConversation ──
{
  const rt = fakeRt();
  let turnCb = null, resolveTurn = null, rejectTurn = null;
  rt.transport.send = (text, cb) => { turnCb = cb; return new Promise((res, rej) => { resolveTurn = res; rejectTurn = rej; }); };
  const store = memoryStore();
  const conv = createConversation(rt, {session: 'musicgen', store});
  const ev = [];
  ['user', 'delta', 'tool', 'reply', 'busy', 'queued', 'restore', 'error'].forEach((k) => conv.on(k, (v) => ev.push([k, v])));
  const p = conv.send('寫一首歌');
  assert.strictEqual(conv.busy(), true);
  assert.strictEqual(turnCb.session, 'musicgen');
  turnCb.onDelta('先設定');
  turnCb.onTool({phase: 'start', tool: 'set_settings', input: {title: 'A', lyrics: 'z'.repeat(5000)}});
  const q = await conv.send('順便慢一點');
  assert.deepStrictEqual(q, {queued: true});
  assert.deepStrictEqual(rt.calls.find((c) => c[0] === 'nudge'), ['nudge', '順便慢一點']);
  turnCb.onTool({phase: 'end', tool: 'set_settings', input: {}, error: false});
  turnCb.onTool({phase: 'start', tool: 'generate', input: {}});
  turnCb.onTool({phase: 'end', tool: 'generate', input: {}, error: true, message: 'GPU busy'});
  turnCb.onDelta('生成失敗了');
  resolveTurn({reply: '生成失敗了'});
  await p;
  assert.strictEqual(conv.busy(), false);
  const tr = conv.transcript();
  assert.deepStrictEqual(tr.map((e) => e.role), ['user', 'assistant', 'tool', 'user', 'tool', 'assistant']);
  assert.strictEqual(tr[1].text, '先設定');
  assert.strictEqual(tr[2].ok, true);
  assert.strictEqual(tr[2].error, null);
  assert.ok(tr[2].input.lyrics.length < 2100);
  assert.strictEqual(tr[3].queued, true);
  assert.deepStrictEqual([tr[4].ok, tr[4].error], [false, 'GPU busy']);
  const toolEv = ev.filter((e) => e[0] === 'tool');
  assert.strictEqual(toolEv.length, 4);
  assert.strictEqual(toolEv[0][1], toolEv[1][1]);   // 開始與結束是同一個 entry 物件
  ok('createConversation: 紀錄 user / assistant 段落 / tool ( input 截斷, ok, error 訊息 ) / 排隊的發話');

  await wait(() => conv.current());
  const rec = await store.load(conv.current());
  assert.strictEqual(rec.transcript.length, 6);
  assert.strictEqual(rec.title, '寫一首歌');
  ok('createConversation + store: 每輪結束存檔');

  const p2 = conv.send('再來');
  turnCb.onDelta('半');
  rejectTurn(new Error('boom'));
  await assert.rejects(p2, /boom/);
  const tr2 = conv.transcript();
  assert.deepStrictEqual(tr2.slice(-3).map((e) => e.role), ['user', 'assistant', 'error']);
  assert.strictEqual(conv.busy(), false);
  ok('失敗的一輪: 已收到的文字與錯誤進紀錄, busy 收掉');

  const id = conv.current();
  await conv.new();
  assert.deepStrictEqual(conv.transcript(), []);
  await conv.open(id);
  assert.strictEqual(conv.transcript().length, 9);
  assert.ok(ev.filter((e) => e[0] === 'restore').length >= 2);
  ok('createConversation: new / open 發 restore');

  assert.throws(() => createConversation(rt, {}), /session/);
  ok('session 必填');
}

// ── off() 與只有 tool 的一輪 ──
{
  const rt = fakeRt();
  let turnCb = null, resolveTurn = null;
  rt.transport.send = (text, cb) => { turnCb = cb; return new Promise((res) => { resolveTurn = res; }); };
  const conv = createConversation(rt, {session: 's', store: memoryStore()});
  const got = [];
  const fn = (b) => got.push(b);
  conv.on('busy', fn);
  conv.off('busy', fn);
  conv.on('busy', (b) => got.push('kept:' + b));
  const p = conv.send('只跑 tool');
  turnCb.onTool({phase: 'start', tool: 'generate', input: {}});
  turnCb.onTool({phase: 'end', tool: 'generate', input: {}, error: false});
  resolveTurn({reply: ''});
  await p;
  assert.deepStrictEqual(got, ['kept:true', 'kept:false']);
  ok('conv.off(ev, fn): 拿掉的 listener 不再收到, 其他的照舊');
  assert.deepStrictEqual(conv.transcript().map((e) => e.role), ['user', 'tool']);
  ok('只有 tool、沒有文字的一輪: 不留空的 assistant');
  const h = conv.history;
  let n = 0;
  const lf = () => n++;
  h.on('list', lf);
  h.off('list', lf);
  await h.addFolder('x');
  assert.strictEqual(n, 0);
  ok('history.off(ev, fn)');
}

// ── update / rename / fork ──
{
  const rt = fakeRt();
  const store = memoryStore();
  const chat = fakeChat();
  const h = createHistory(rt, {store, title: {provider: 'openai', model: 'gpt-6-luna'}}).attach(chat);
  const saved = [];
  h.on('saved', (r) => saved.push(r));
  chat.turn('第一句', '好');
  await wait(() => saved.length >= 1);
  const id = h.current();
  const before = await store.load(id);
  await h.update(id, {pinned: true, folder: ' 作品 '});
  await h.rename(id, '我的歌');
  let r = await store.load(id);
  assert.deepStrictEqual([r.pinned, r.folder, r.title, r.updated], [true, '作品', '我的歌', before.updated]);
  assert.strictEqual(h.title(), '我的歌');
  ok('update: pinned / folder ( trim ) / title, 不動 updated');

  // 模型取的標題晚到: 不蓋掉使用者改的名
  await new Promise((res) => setTimeout(res, 20));
  chat.turn('第二句', '好');
  await wait(() => saved.some((x) => x.turns === 2));
  r = await store.load(id);
  assert.deepStrictEqual([r.pinned, r.folder, r.title, r.turns], [true, '作品', '我的歌', 2]);
  ok('之後每輪存檔保留 pinned / folder / 改過的名');

  await h.update(id, {pinned: false, folder: ''});
  r = await store.load(id);
  assert.ok(!('pinned' in r) && !('folder' in r));
  ok('取消釘選 / 移出資料夾 = 拿掉欄位');

  const f = await h.fork(id, {suffix: ' (分支)'});
  assert.notStrictEqual(f.id, id);
  assert.strictEqual(f.title, '我的歌 (分支)');
  assert.strictEqual(f.forkOf, id);
  assert.strictEqual(f.transcript.length, r.transcript.length);
  assert.deepStrictEqual(f.session, r.session);
  assert.strictEqual(h.current(), id);
  await h.open(f.id);
  chat.turn('分支後', '好');
  await wait(() => saved.some((x) => x.id === f.id && x.turns === 3));
  assert.strictEqual((await store.load(f.id)).forkOf, id);
  assert.strictEqual((await store.load(id)).turns, 2);
  ok('fork: 新 id、複製 session 與 transcript、記 forkOf, 不自動開; 開了接著聊只動分支那筆');
  await assert.rejects(h.update('nope', {pinned: true}), /no such/);
}

// ── 資料夾 ──
{
  assert.deepStrictEqual(normFolders(['a', {name: ' a '}, {name: 'b', locked: 1}, '', null]), [{name: 'a'}, {name: 'b', locked: true}]);
  ok('normFolders: 字串 / 物件, 去重, 去空白');

  const rt = fakeRt();
  const store = memoryStore();
  const chat = fakeChat();
  const h = createHistory(rt, {store}).attach(chat);
  const saved = [];
  const fev = [];
  h.on('saved', (r) => saved.push(r));
  h.on('folder', (e) => fev.push(e));
  await h.addFolder('空的');
  await h.addFolder('鎖住', {locked: true});
  assert.deepStrictEqual(await h.folders(), [{name: '空的', count: 0}, {name: '鎖住', locked: true, count: 0}]);
  assert.deepStrictEqual(await store.folders(), [{name: '空的'}, {name: '鎖住', locked: true}]);
  ok('addFolder: 空資料夾存進 store.saveFolders, folders() 列出 ( count 0 )');

  chat.turn('一', '好');
  await wait(() => saved.length >= 1);
  const a = h.current();
  await h.update(a, {folder: '新的'});
  assert.ok((await store.folders()).some((f) => f.name === '新的'));
  assert.deepStrictEqual(fev.map((e) => e.op + ':' + e.name), ['add:空的', 'add:鎖住', 'add:新的']);
  ok('update 搬進還沒有的資料夾: 清單一併加上, 發 folder 事件');

  await h.update(a, {folder: ''});
  assert.ok((await h.folders()).some((f) => f.name === '新的' && f.count === 0));
  ok('搬空了資料夾還在');

  await h.update(a, {folder: '空的'});
  await h.renameFolder('空的', '作品');
  assert.strictEqual((await store.load(a)).folder, '作品');
  assert.deepStrictEqual((await h.folders()).map((f) => f.name + f.count), ['作品1', '新的0', '鎖住0']);
  chat.turn('二', '好');
  await wait(() => saved.some((x) => x.turns === 2));
  assert.strictEqual((await store.load(a)).folder, '作品');
  ok('renameFolder: 裡面的紀錄跟著改; 目前這筆之後存檔也是新名字');

  await h.renameFolder('作品', '新的');
  assert.deepStrictEqual((await h.folders()).map((f) => f.name + f.count), ['新的1', '鎖住0']);
  ok('renameFolder 到已有的 = 合併');

  await h.lockFolder('新的');
  assert.ok((await h.folders()).find((f) => f.name === '新的').locked);
  await h.lockFolder('新的', false);
  assert.ok(!(await h.folders()).find((f) => f.name === '新的').locked);
  ok('lockFolder 上鎖 / 解鎖');

  await h.removeFolder('新的');
  assert.ok(!('folder' in await store.load(a)));
  assert.deepStrictEqual((await h.folders()).map((f) => f.name), ['鎖住']);
  ok('removeFolder: 預設紀錄移出、資料夾拿掉');

  await h.update(a, {folder: '鎖住'});
  await h.removeFolder('鎖住', {records: 'delete'});
  assert.strictEqual(await store.load(a), null);
  assert.strictEqual(h.current(), null);
  assert.deepStrictEqual(await h.folders(), []);
  ok("removeFolder {records: 'delete'}: 紀錄一起刪; 刪到目前這筆就開新的");

  // store 沒有 folders(): 只記在記憶體, 照樣能用
  const bare = memoryStore();
  delete bare.folders; delete bare.saveFolders;
  const h2 = createHistory(rt, {store: bare});
  await h2.addFolder('x');
  assert.deepStrictEqual(await h2.folders(), [{name: 'x', count: 0}]);
  ok('store 沒有 folders / saveFolders: 記在記憶體');

  // moveFolder: store 自己一次搬完 ( 接後端 )
  const moves = [];
  const ms = memoryStore();
  ms.moveFolder = (from, to) => { moves.push([from, to]); return Promise.resolve(); };
  const h3 = createHistory(rt, {store: ms});
  await h3.addFolder('p');
  await h3.renameFolder('p', 'q');
  await h3.removeFolder('q');
  assert.deepStrictEqual(moves, [['p', 'q'], ['q', null]]);
  ok('store.moveFolder 有給就交給它 ( 不一筆一筆搬 )');
}

// ── httpStore 的資料夾 ──
{
  let list = null;
  const app = express();
  app.use(express.json());
  app.get('/c/_folders', (req, res) => list ? res.json(list) : res.status(404).end());
  app.put('/c/_folders', (req, res) => { list = req.body; res.status(204).end(); });
  const srv = app.listen(0);
  const url = `http://127.0.0.1:${srv.address().port}/c`;
  const s = httpStore({url, folders: true});
  assert.deepStrictEqual(await s.folders(), []);
  await s.saveFolders([{name: 'a', locked: true}]);
  assert.deepStrictEqual(await s.folders(), [{name: 'a', locked: true}]);
  assert.ok(!httpStore({url}).folders);
  srv.close();
  ok('httpStore({folders: true}): GET / PUT {url}/_folders ( 404 = [] ); 不給就沒有 folders()');
}

console.log('history ok');
