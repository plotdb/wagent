/*
 * openai 的 /v1/responses ( gpt-6.2-sol 帶 tools 只能走這條 )。上游是假的 (不打真的 API)。
 *  - 設定: 哪些 model 走 responses 由掛載點決定 ( 內建 sol ), /provider 回報 endpoints
 *  - proxy: /llm/openai/responses 轉到 responses 的上游; toolParams / include_usage 不套; 記帳認得 response.completed
 *  - provider: 歷史仍是 chat completions 的格式, 送出時轉成 input items, 回應 ( 串流 / 非串流 ) 轉回來;
 *    推理帶回給同一個 model, 換到 chat completions 的 model 時拿掉; 截斷同 'length' 的處理
 *
 * 跑: node test/responses.mjs
 */
import express from 'express';
import {createRequire} from 'node:module';
import {createSession as openai} from '../client/runtime/providers/openai.js';
import {toAnthropic} from '../client/runtime/providers/convert.js';

const require = createRequire(import.meta.url);
const wagent = require('../api/index.js');
const proxy = require('../api/proxy.js');
const {createMeter} = require('../api/meter.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if(cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra === undefined ? '' : ` — ${JSON.stringify(extra)}`}`); }
};

for(const k of ['LLM_PROVIDER', 'ANTHROPIC_MODEL', 'OPENAI_MODEL']) { delete process.env[k]; }
process.env.ANTHROPIC_API_KEY = 'test-key';
process.env.OPENAI_API_KEY = 'test-key';

const sse = (events) => events.map((d) => `event: ${d.type}\ndata: ${JSON.stringify(d)}\n\n`).join('');
const USAGE = {input_tokens: 100, input_tokens_details: {cached_tokens: 30, cache_write_tokens: 0}, output_tokens: 20};
const REASON = {type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'ENC', status: 'completed'};
const CALL = {type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'add', arguments: '{"a":2,"b":3}', status: 'completed'};
// 一次 tool call 的串流: reasoning item、function_call ( 參數分兩段 )、completed
const toolStream = () => sse([
  {type: 'response.created', response: {}},
  {type: 'response.output_item.added', output_index: 0, item: Object.assign({}, REASON, {encrypted_content: null})},
  {type: 'response.output_item.done', output_index: 0, item: REASON},
  {type: 'response.output_item.added', output_index: 1, item: Object.assign({}, CALL, {arguments: '', status: 'in_progress'})},
  {type: 'response.function_call_arguments.delta', output_index: 1, item_id: 'fc_1', delta: '{"a":2,'},
  {type: 'response.function_call_arguments.delta', output_index: 1, item_id: 'fc_1', delta: '"b":3}'},
  {type: 'response.output_item.done', output_index: 1, item: CALL},
  {type: 'response.completed', response: {status: 'completed', usage: USAGE, output: [REASON, CALL]}}
]);
const textStream = (t, status) => sse([
  {type: 'response.output_item.added', output_index: 0, item: {type: 'message', role: 'assistant', content: []}},
  {type: 'response.output_text.delta', output_index: 0, delta: t},
  {type: 'response.output_item.done', output_index: 0, item: {type: 'message', role: 'assistant', content: [{type: 'output_text', text: t}]}},
  {type: status === 'incomplete' ? 'response.incomplete' : 'response.completed', response: {
    status: status || 'completed', usage: USAGE,
    incomplete_details: status === 'incomplete' ? {reason: 'max_output_tokens'} : null
  }}
]);

console.log('\n[設定]');
{
  ok('預設白名單有 sol', wagent.models.openai.includes('gpt-6.2-sol'));
  const i = proxy.config({}).info();
  ok('/provider: sol 走 responses', JSON.stringify(i.providers.openai.endpoints) === '{"gpt-6.2-sol":"responses"}', i.providers.openai);
  ok('anthropic 沒有 endpoints', !('endpoints' in i.providers.anthropic));
  const o = proxy.config({endpoints: {openai: {'gpt-6.2-sol': null, 'gpt-6.1-terra': 'responses'}}}).info();
  ok('掛載點覆寫: null 關掉、自己加', JSON.stringify(o.providers.openai.endpoints) === '{"gpt-6.1-terra":"responses"}', o.providers.openai.endpoints);
  const n = proxy.config({models: {openai: ['gpt-6-luna']}, model: {openai: 'gpt-6-luna'}}).info();
  ok('不在白名單的不列, 全部走預設時沒有 endpoints', !('endpoints' in n.providers.openai), n.providers.openai);
  let err = null;
  try { wagent({endpoints: {openai: {'gpt-5': 'nope'}}}); } catch(x) { err = x; }
  ok('不認得的 endpoint: 掛載時就丟錯', !!err);
}

console.log('\n[proxy]');
{
  const seen = [];
  const up = express();
  up.use(express.json());
  up.post('/o', (req, res) => { seen.push({path: '/o', body: req.body}); res.json({choices: []}); });
  up.post('/r', (req, res) => {
    seen.push({path: '/r', body: req.body});
    if(req.body.stream) { res.set('content-type', 'text/event-stream'); return res.end(textStream('hi')); }
    res.json({status: 'completed', output: [], usage: USAGE});
  });
  const u = await new Promise((r) => { const x = up.listen(0, () => r(x)); });
  proxy.providers.openai.url = `http://127.0.0.1:${u.address().port}/o`;
  proxy.providers.openai.endpoints.responses.url = `http://127.0.0.1:${u.address().port}/r`;
  const records = [];
  const app = express();
  app.use(express.json());
  app.use('/m', wagent({usage: (r) => records.push(r)}));
  const srv = await new Promise((r) => { const x = app.listen(0, () => r(x)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = async (path, body) => {
    seen.length = 0;
    const r = await fetch(base + path, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
    await r.text();
    await new Promise((res) => setTimeout(res, 20));
    return {status: r.status, up: seen[0]};
  };
  const TOOLS = [{type: 'function', name: 'f', parameters: {type: 'object', properties: {}}}];
  let r = await post('/m/llm/openai/responses', {model: 'gpt-6.1-terra', tools: TOOLS, stream: true, input: []});
  ok('轉到 responses 的上游', r.status === 200 && r.up && r.up.path === '/r', r);
  ok('toolParams 不套 ( 那是 chat completions 的參數 )', r.up && !('reasoning_effort' in r.up.body), r.up && r.up.body);
  ok('不補 stream_options', r.up && !('stream_options' in r.up.body));
  const rec = records[records.length - 1];
  ok('串流記帳: 認得 response.completed', rec && rec.usage && rec.usage.input === 70 && rec.usage.cacheRead === 30 && rec.usage.output === 20, rec && rec.usage);
  ok('計價算到文字 delta', rec && rec.bytes.content === 2, rec && rec.bytes);
  r = await post('/m/llm/openai/responses', {model: 'gpt-6.2-sol', input: []});
  const rec2 = records[records.length - 1];
  ok('非串流記帳', rec2 && rec2.usage && rec2.usage.input === 70, rec2 && rec2.usage);
  ok('白名單照樣擋', (await post('/m/llm/openai/responses', {model: 'gpt-x', input: []})).status === 400);
  ok('不認得的 endpoint: 404', (await post('/m/llm/openai/nope', {model: 'gpt-5'})).status === 404);
  ok('anthropic 沒有 endpoint: 404', (await post('/m/llm/anthropic/responses', {model: 'claude-opus-5-5'})).status === 404);
  r = await post('/m/llm/openai', {model: 'gpt-6.1-terra', messages: []});
  ok('預設 url 不變', r.up && r.up.path === '/o');
  srv.close(); u.close();

  const m = createMeter('openai-responses');
  m.event(JSON.stringify({type: 'response.function_call_arguments.delta', delta: 'abc'}));
  m.event(JSON.stringify({type: 'response.created', response: {}}));
  ok('meter: 只算模型產出的 delta', m.result().bytes.content === 3, m.result().bytes);
}

// 每次呼叫回下一個罐頭回應 ( 字串 = SSE, 物件 = json ), 並記下送出去的 url 與 body
function stubFetch(responses) {
  const sent = [];
  globalThis.fetch = (url, opt) => {
    sent.push({url, body: JSON.parse(opt.body)});
    const x = responses[sent.length - 1];
    return Promise.resolve(typeof x === 'string'
      ? new Response(x, {status: 200, headers: {'content-type': 'text/event-stream'}})
      : new Response(JSON.stringify(x), {status: 200, headers: {'content-type': 'application/json'}}));
  };
  return sent;
}
const TOOLS = [{name: 'add', description: 'add', parameters: {type: 'object', properties: {a: {type: 'number'}, b: {type: 'number'}}}}];
const EP = {'gpt-6.2-sol': 'responses'};

console.log('\n[provider: 串流]');
{
  const sent = stubFetch([toolStream(), textStream('五')]);
  const ran = [];
  const progress = [];
  const s = openai({system: 'sys', tools: TOOLS, model: 'gpt-6.2-sol', endpoints: EP, api: '/x',
    runTool: (n, i) => { ran.push([n, i]); return String(i.a + i.b); }});
  const deltas = [];
  const r = await s.send('2+3', {onDelta: (d) => deltas.push(d), onProgress: (p) => progress.push(p)});
  ok('打 /llm/openai/responses', sent[0].url === '/x/llm/openai/responses', sent[0].url);
  const b = sent[0].body;
  ok('system 放 instructions', b.instructions === 'sys' && !b.input.some((x) => x.role === 'system'));
  ok('tool 定義是扁平的, strict false', b.tools[0].name === 'add' && b.tools[0].strict === false && !b.tools[0].function);
  ok('store false + 加密推理', b.store === false && b.include[0] === 'reasoning.encrypted_content');
  ok('串流的參數拼起來, tool 照跑', ran.length === 1 && ran[0][1].a === 2 && ran[0][1].b === 3, ran);
  ok('回覆', r.reply === '五' && deltas.join('') === '五', r);
  const in2 = sent[1].body.input;
  const types = in2.map((x) => x.type || x.role);
  ok('第二次: user, reasoning, function_call, function_call_output', types.join() === 'user,reasoning,function_call,function_call_output', types);
  ok('推理帶回去, 不帶 status', in2[1].encrypted_content === 'ENC' && !('status' in in2[1]), in2[1]);
  ok('call_id 配對', in2[2].call_id === 'call_1' && in2[3].call_id === 'call_1' && in2[3].output === '5');
  const h = s.getHistory();
  ok('歷史是 chat completions 的格式', h[1].role === 'assistant' && h[1].tool_calls[0].id === 'call_1' && h[2].role === 'tool', h.map((x) => x.role));
  ok('歷史裡沒有 finish_reason', !h.some((x) => 'finish_reason' in x));
  const done = progress.filter((p) => p.phase === 'done');
  ok('進度: usage 拆成 input / cacheRead', done[0] && done[0].usage.input === 70 && done[0].usage.cacheRead === 30, done[0] && done[0].usage);
  ok('進度: 有 tool phase', progress.some((p) => p.phase === 'tool' && p.tool === 'add'));

  // 換到走 chat completions 的 model: 推理拿掉
  const sent2 = stubFetch([{choices: [{message: {role: 'assistant', content: 'ok'}, finish_reason: 'stop'}]}]);
  s.setModel('gpt-5');
  await s.send('再一次');
  ok('換 model: 走 chat completions', sent2[0].url === '/x/llm/openai');
  ok('chat completions 收不到 reasoning 欄位', !JSON.stringify(sent2[0].body.messages).includes('ENC'));
  // 換回 sol, 中間有 chat 的回覆; 換到別的走 responses 的 model 時推理不送
  const sent3 = stubFetch([textStream('x')]);
  s.setModel('gpt-6.2-sol');
  await s.send('三', {onDelta: () => {}});
  const in3 = sent3[0].body.input;
  ok('換回來: 自己的推理照送', in3.some((x) => x.type === 'reasoning'));
  ok('assistant 文字', in3.some((x) => x.role === 'assistant' && x.content === 'ok'));
  const sent4 = stubFetch([textStream('y')]);
  const t = openai({system: 'sys', tools: TOOLS, model: 'gpt-5', endpoints: {'gpt-5': 'responses'}, runTool: () => '', history: s.getHistory()});
  await t.send('四', {onDelta: () => {}});
  ok('別的 model 的推理不送', !sent4[0].body.input.some((x) => x.type === 'reasoning'));
  ok('轉成 anthropic 時推理丟掉', !JSON.stringify(toAnthropic(s.getHistory())).includes('ENC'));
}

console.log('\n[provider: 預設]');
{
  let sent = stubFetch([textStream('a')]);
  await openai({system: 'sys', tools: TOOLS, runTool: () => ''}).send('x', {onDelta: () => {}});
  ok('沒給 model / endpoints: sol 走 responses ( 同後端預設 )', /\/responses$/.test(sent[0].url) && sent[0].body.model === 'gpt-6.2-sol', sent[0].url);
  sent = stubFetch([{choices: [{message: {role: 'assistant', content: 'ok'}, finish_reason: 'stop'}]}]);
  await openai({system: 'sys', tools: TOOLS, model: 'gpt-6.2-sol', endpoints: {}, runTool: () => ''}).send('x');
  ok('endpoints 明講 {} ( 掛載點關掉 ): 照它走 chat completions', !/\/responses$/.test(sent[0].url), sent[0].url);
}

console.log('\n[provider: 圖、截斷、非串流、錯誤]');
{
  const sent = stubFetch([toolStream(), textStream('好')]);
  const s = openai({system: 'sys', tools: TOOLS, model: 'gpt-6.2-sol', endpoints: EP,
    runTool: () => ({text: 'report', image: {mediaType: 'image/png', data: 'AAAA'}})});
  await s.send('畫', {onDelta: () => {}});
  const img = sent[1].body.input.find((x) => Array.isArray(x.content) && x.content.some((b) => b.type === 'input_image'));
  ok('tool 的圖轉成 input_image', img && img.content.find((b) => b.type === 'input_image').image_url === 'data:image/png;base64,AAAA', img);

  const sent2 = stubFetch([textStream('半', 'incomplete'), textStream('全')]);
  const s2 = openai({system: 'sys', tools: TOOLS, model: 'gpt-6.2-sol', endpoints: EP, runTool: () => ''});
  const r2 = await s2.send('長', {onDelta: () => {}});
  ok('max_output_tokens 截斷: 當 length 處理, 再叫一次', sent2.length === 2 && r2.reply === '全', {n: sent2.length, r2});

  const sent3 = stubFetch([{status: 'completed', usage: USAGE, output: [REASON, CALL]},
    {status: 'completed', usage: USAGE, output: [{type: 'message', content: [{type: 'output_text', text: '完'}]}]}]);
  const ran = [];
  const s3 = openai({system: 'sys', tools: TOOLS, model: 'gpt-6.2-sol', endpoints: EP, runTool: (n, i) => { ran.push(i); return '5'; }});
  const r3 = await s3.send('非串流');
  ok('非串流: tool 照跑、回覆', ran.length === 1 && r3.reply === '完' && !sent3[0].body.stream, r3);

  stubFetch([sse([{type: 'error', error: {name: 'lderror', id: 1012, message: 'quota'}}])]);
  const s4 = openai({system: 'sys', tools: TOOLS, model: 'gpt-6.2-sol', endpoints: EP, runTool: () => ''});
  let e4 = null;
  try { await s4.send('x', {onDelta: () => {}}); } catch(x) { e4 = x; }
  ok('proxy 注入的 lderror 帶 id', e4 && e4.id === 1012 && e4.name === 'lderror', e4 && {id: e4.id, m: e4.message});

  stubFetch([sse([{type: 'response.output_text.delta', output_index: 0, delta: '半'}])]);
  const s5 = openai({system: 'sys', tools: TOOLS, model: 'gpt-6.2-sol', endpoints: EP, runTool: () => ''});
  let e5 = null;
  try { await s5.send('x', {onDelta: () => {}}); } catch(x) { e5 = x; }
  ok('串流沒收尾: 當失敗, 不交半截', !!e5, e5 && e5.message);
  ok('半截的回覆沒進歷史', !s5.getHistory().some((x) => x.role === 'assistant' && x.content === '半'), s5.getHistory());
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
