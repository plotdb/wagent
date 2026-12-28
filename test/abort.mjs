/*
 * 中止進行中的一輪 ( cb.signal / transport.abort / conv.abort )。
 *
 *  - 模型呼叫中途中止: fetch 取消, send 以 lderror 1047 reject, 已送出的 user 訊息留著、補中斷說明 ( retained )
 *  - tool 之間中止: 正在跑的跑完, 後面的不跑但有「已中止」的結果 ( 配對完整 ), 不再呼叫模型, 插話不收
 *  - anthropic 同上
 *  - createConversation: abort() 走 transport.abort, 'aborted' 事件 ( 不發 'error' ), 紀錄 info aborted,
 *    沒送進去的排隊發話標 dropped
 *
 * 跑: node test/abort.mjs
 */
import {createSession as anthropic} from '../client/runtime/providers/anthropic.js';
import {createSession as openai} from '../client/runtime/providers/openai.js';
import {createConversation} from '../client/runtime/history.js';
import {ABORTED_TOOL} from '../client/runtime/turn-context.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if(cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra === undefined ? '' : ` — ${extra}`}`); }
};
const sse = (events) => events.map((e) =>
  (e.event ? `event: ${e.event}\n` : '') + `data: ${typeof e === 'string' ? e : JSON.stringify(e.data)}\n\n`).join('');

// canned: SSE 字串, 或 'hang' ( 不回應, 直到 signal 中止 —— 跟真的 fetch 一樣丟 AbortError )
let calls = 0;
function stubFetch(responses) {
  calls = 0;
  globalThis.fetch = (url, opt) => {
    const r = responses[calls++];
    if(r === 'hang') {
      return new Promise((res, rej) => {
        opt.signal.addEventListener('abort', () => rej(new DOMException('The operation was aborted.', 'AbortError')));
      });
    }
    if(r == null) { return Promise.reject(new Error(`no canned response for call ${calls}`)); }
    return Promise.resolve(new Response(r, {status: 200, headers: {'Content-Type': 'text/event-stream'}}));
  };
}
const TOOLS = [{name: 'write_file', description: 'w', parameters: {type: 'object', properties: {}}}];
const C = (d) => ({data: d});

console.log('\n[openai]');
{
  stubFetch(['hang']);
  const ac = new AbortController();
  const s = openai({system: 'sys', tools: TOOLS, runTool: () => 'ok', model: 'm'});
  const prog = [];
  const p = s.send('寫一頁', {signal: ac.signal, onDelta: () => {}, onProgress: (x) => prog.push(x)});
  setTimeout(() => ac.abort(), 5);
  const e = await p.then(() => null, (x) => x);
  ok('呼叫中途中止: lderror 1047', e && e.name === 'lderror' && e.id === 1047, e && e.message);
  ok('retained', e && e.retained === true);
  const h = s.getHistory();
  ok('user 訊息留著, 最後是中斷說明', h.length === 2 && h[0].role === 'user' && h[1].role === 'assistant' && /interrupted/.test(h[1].content), JSON.stringify(h));
  ok('progress 以 error 收尾', prog.some((x) => x.phase === 'error'));
}
{
  stubFetch([sse([
    C({choices: [{index: 0, delta: {tool_calls: [
      {index: 0, id: 'c1', function: {name: 'write_file', arguments: '{}'}},
      {index: 1, id: 'c2', function: {name: 'write_file', arguments: '{}'}}
    ]}}]}),
    C({choices: [{index: 0, delta: {}, finish_reason: 'tool_calls'}]}), '[DONE]'
  ])]);
  const ac = new AbortController();
  let ran = 0, taken = 0;
  // 第一個 tool 跑的時候按了停止
  const s = openai({system: 'sys', tools: TOOLS, runTool: () => { ran++; ac.abort(); return 'ok'; }, model: 'm'});
  const e = await s.send('go', {signal: ac.signal, onDelta: () => {}, nudge: () => { taken++; return ['插話']; }})
    .then(() => null, (x) => x);
  const h = s.getHistory();
  const tools = h.filter((m) => m.role === 'tool');
  ok('tool 之間中止: 1047', e && e.id === 1047);
  ok('正在跑的跑完, 後面的不跑', ran === 1, ran);
  ok('沒跑的有「已中止」的結果 ( 配對完整 )', tools.length === 2 && tools[0].content === 'ok' && tools[1].content === ABORTED_TOOL, JSON.stringify(tools));
  ok('不再呼叫模型', calls === 1, calls);
  ok('插話不收', taken === 0);
  ok('最後是中斷說明', h[h.length - 1].role === 'assistant' && /interrupted/.test(h[h.length - 1].content));
}

console.log('\n[anthropic]');
{
  const A = (type, data) => ({event: type, data: Object.assign({type}, data)});
  const tu = (i, id) => [
    A('content_block_start', {index: i, content_block: {type: 'tool_use', id, name: 'write_file', input: {}}}),
    A('content_block_delta', {index: i, delta: {type: 'input_json_delta', partial_json: '{}'}}),
    A('content_block_stop', {index: i})
  ];
  stubFetch([sse([
    A('message_start', {message: {usage: {input_tokens: 1}}}),
    ...tu(0, 'tu_1'), ...tu(1, 'tu_2'),
    A('message_delta', {delta: {stop_reason: 'tool_use'}, usage: {output_tokens: 3}}),
    A('message_stop', {})
  ])]);
  const ac = new AbortController();
  let ran = 0;
  const s = anthropic({system: 'sys', tools: TOOLS, runTool: () => { ran++; ac.abort(); return 'ok'; }, model: 'claude-opus-4-8'});
  const e = await s.send('go', {signal: ac.signal, onDelta: () => {}}).then(() => null, (x) => x);
  const h = s.getHistory();
  const res = h[2] && h[2].content;
  ok('1047 且 retained', e && e.id === 1047 && e.retained);
  ok('後面的 tool 不跑, 有 is_error 的「已中止」結果', ran === 1 && res.length === 2 && res[1].is_error && res[1].content === ABORTED_TOOL, JSON.stringify(res));
  ok('紀錄一來一往: user / assistant / user(results) / assistant(說明)', h.map((m) => m.role).join() === 'user,assistant,user,assistant', h.map((m) => m.role).join());
}
{
  // 呼叫中途中止 ( anthropic )
  stubFetch(['hang']);
  const ac = new AbortController();
  const s = anthropic({system: 'sys', tools: TOOLS, runTool: () => 'ok', model: 'claude-opus-4-8'});
  const p = s.send('x', {signal: ac.signal, onDelta: () => {}});
  setTimeout(() => ac.abort(), 5);
  const e = await p.then(() => null, (x) => x);
  ok('anthropic 呼叫中途中止: 1047', e && e.id === 1047 && s.getHistory().length === 2);
}

console.log('\n[createConversation]');
{
  const log = [];
  let rej = null;
  const rt = {transport: {
    send: () => new Promise((res, r) => { rej = r; }),
    nudge: (t) => log.push(['nudge', t]),
    abort: () => log.push(['abort']),
    reset: () => {}
  }};
  const conv = createConversation(rt, {session: 's'});
  const ev = [];
  ['aborted', 'error', 'busy'].forEach((k) => conv.on(k, (v) => ev.push([k, v])));
  ok('沒在跑: abort() 回 false', conv.abort() === false && !log.length);
  const p = conv.send('寫');
  await conv.send('順便 A');
  await conv.send('順便 B');
  ok('在跑: abort() 回 true, 走 transport.abort', conv.abort() === true && log.some((x) => x[0] === 'abort'));
  const e = Object.assign(new Error('aborted by user'), {name: 'lderror', id: 1047, dropped: ['順便 B']});
  rej(e);
  const got = await p.then(() => null, (x) => x);
  ok('send 以同一個錯誤 reject', got === e);
  ok("發 'aborted' ( 帶 dropped ), 不發 'error'", ev.some((x) => x[0] === 'aborted' && x[1].dropped[0] === '順便 B') && !ev.some((x) => x[0] === 'error'));
  ok('busy 回到 false', conv.busy() === false && ev.some((x) => x[0] === 'busy' && x[1] === false));
  const t = conv.transcript();
  const qs = t.filter((x) => x.queued);
  ok('沒送進去的那則標 dropped, 其他不動', qs[0].text === '順便 A' && !qs[0].dropped && qs[1].dropped === true, JSON.stringify(qs));
  ok('紀錄最後一筆 info aborted', t[t.length - 1].role === 'info' && t[t.length - 1].key === 'aborted');
}

console.log(`\n${fail ? 'FAILED' : 'PASSED'} — ${pass} ok, ${fail} failed`);
if(fail) { process.exit(1); }
