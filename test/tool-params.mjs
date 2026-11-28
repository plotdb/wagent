/*
 * 帶 tools 時補上個別 model 要的參數 ( proxy 的 toolParams )。上游是假的 (不打真的 API)。
 *  - 內建: gpt-6.1-terra / gpt-6-luna 帶 tools 時送 reasoning_effort: 'none'
 *  - 不帶 tools 的單發呼叫、其他 model ( sol 不收 'none'; 先前的 gpt-5 / gpt-4.1 也不收 ) 原樣送
 *  - body 已經有的不蓋; 掛載點的 toolParams 逐個 model 取代內建, null 關掉
 *
 * 跑: node test/tool-params.mjs
 */
import express from 'express';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const wagent = require('../api/index.js');
const proxy = require('../api/proxy.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if(cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra === undefined ? '' : ` — ${JSON.stringify(extra)}`}`); }
};

for(const k of ['LLM_PROVIDER', 'ANTHROPIC_MODEL', 'OPENAI_MODEL']) { delete process.env[k]; }
process.env.ANTHROPIC_API_KEY = 'test-key';
process.env.OPENAI_API_KEY = 'test-key';

const seen = [];
const up = express();
up.use(express.json());
up.post('/a', (req, res) => { seen.push(req.body); res.json({content: [], stop_reason: 'end_turn'}); });
up.post('/o', (req, res) => { seen.push(req.body); res.json({choices: []}); });
const u = await new Promise((r) => { const x = up.listen(0, () => r(x)); });
proxy.providers.anthropic.url = `http://127.0.0.1:${u.address().port}/a`;
proxy.providers.openai.url = `http://127.0.0.1:${u.address().port}/o`;

const app = express();
app.use(express.json());
app.use('/plain', wagent({}));
app.use('/custom', wagent({
  models: {openai: wagent.models.openai.concat(['my-model'])},
  toolParams: {openai: {'gpt-6-luna': null, 'my-model': {reasoning_effort: 'minimal'}}}
}));
const srv = await new Promise((r) => { const x = app.listen(0, () => r(x)); });
const base = `http://127.0.0.1:${srv.address().port}`;
const TOOLS = [{type: 'function', function: {name: 'f', parameters: {type: 'object', properties: {}}}}];
const call = async (path, body) => {
  seen.length = 0;
  const r = await fetch(base + path, {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)
  });
  return {status: r.status, sent: seen[0]};
};

console.log('\n[內建]');
{
  ok('預設白名單有 terra / luna', ['gpt-6.1-terra', 'gpt-6-luna'].every((m) => wagent.models.openai.includes(m)));
  ok('預設白名單有 sol ( 0.9.0 起走 responses, 見 test/responses.mjs )', wagent.models.openai.includes('gpt-6.2-sol'));
  let r = await call('/plain/llm/openai', {model: 'gpt-6.1-terra', tools: TOOLS, messages: []});
  ok('terra + tools: 補 none', r.sent && r.sent.reasoning_effort === 'none', r.sent);
  r = await call('/plain/llm/openai', {model: 'gpt-6-luna', tools: TOOLS, messages: []});
  ok('luna + tools: 補 none', r.sent && r.sent.reasoning_effort === 'none', r.sent);
  r = await call('/plain/llm/openai', {model: 'gpt-6.1-terra', messages: []});
  ok('terra 不帶 tools: 原樣', r.sent && !('reasoning_effort' in r.sent), r.sent);
  r = await call('/plain/llm/openai', {model: 'gpt-6.1-terra', tools: [], messages: []});
  ok('tools 是空的: 原樣', r.sent && !('reasoning_effort' in r.sent), r.sent);
  r = await call('/plain/llm/openai', {model: 'gpt-6.2-sol', tools: TOOLS, messages: []});
  ok('沒列的 model + tools: 原樣 ( sol 不收 none )', r.sent && !('reasoning_effort' in r.sent), r.sent);
  ok('白名單拿掉 gpt-5 / gpt-5-mini / gpt-4.1 ( 下線 )', ['gpt-5', 'gpt-5-mini', 'gpt-4.1'].every((m) => !wagent.models.openai.includes(m)));
  ok('預設 model 是 sol', proxy.config({}).model('openai') === 'gpt-6.2-sol');
  r = await call('/plain/llm/openai', {model: 'gpt-6.1-terra', tools: TOOLS, reasoning_effort: 'low', messages: []});
  ok('body 已經有的不蓋', r.sent && r.sent.reasoning_effort === 'low', r.sent);
  r = await call('/plain/llm/openai', {model: 'gpt-6.1-terra', stream: true, messages: []});
  ok('沒設 usage 的掛載點, 串流也補 include_usage ( 前端進度要用 )', r.sent && r.sent.stream_options && r.sent.stream_options.include_usage === true, r.sent);
  r = await call('/plain/llm/openai', {model: 'gpt-6.1-terra', messages: []});
  ok('非串流不補', r.sent && !('stream_options' in r.sent), r.sent);
  r = await call('/plain/llm/anthropic', {model: 'claude-opus-5-5', tools: TOOLS, messages: []});
  ok('anthropic 不受影響', r.sent && !('reasoning_effort' in r.sent), r.sent);
}

console.log('\n[掛載點覆寫]');
{
  let r = await call('/custom/llm/openai', {model: 'gpt-6-luna', tools: TOOLS, messages: []});
  ok('null 關掉內建', r.sent && !('reasoning_effort' in r.sent), r.sent);
  r = await call('/custom/llm/openai', {model: 'my-model', tools: TOOLS, messages: []});
  ok('自己加的 model', r.sent && r.sent.reasoning_effort === 'minimal', r.sent);
  r = await call('/custom/llm/openai', {model: 'gpt-6.1-terra', tools: TOOLS, messages: []});
  ok('沒寫到的 model 照內建', r.sent && r.sent.reasoning_effort === 'none', r.sent);
  r = await call('/custom/llm/openai', {model: 'gpt-6.2-sol', messages: [], response_format: {type: 'json_schema'}});
  ok('sol 單發走 chat completions: 原樣', r.status === 200 && r.sent && !('reasoning_effort' in r.sent), r);
  let err = null;
  try { wagent({toolParams: {gemini: {}}}); } catch(x) { err = x; }
  ok('打錯 provider: 掛載時就丟錯', !!err);
}

srv.close(); u.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
