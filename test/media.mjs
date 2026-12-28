/*
 * 使用者訊息的附件、推理文字、呼叫的原始統計。
 *
 *  - media.js: dataURL / 物件正規化, 各 provider 的 content parts, transcript 的存法 ( preview 優先 )
 *  - provider: 附件進 user 訊息 ( openai image_url / input_audio, anthropic image / 音訊佔位 ),
 *              帶附件的插話, onThinking 差量, 推理文字不進歷史, progress done 的 raw {usage, timings}
 *  - convert: input_audio 往 anthropic 轉成佔位
 *  - createConversation: 'thinking' / 'thinking-end' 事件, role:'thinking' 的紀錄與順序,
 *                        user 紀錄的 attachments, 送出去的不帶 preview, 排隊的插話也帶附件
 *
 * 跑: node test/media.mjs
 */
import {createSession as anthropic} from '../client/runtime/providers/anthropic.js';
import {createSession as openai} from '../client/runtime/providers/openai.js';
import {toAnthropic} from '../client/runtime/providers/convert.js';
import {normAttachments, attachmentParts, transcriptAttachments, audioFormat} from '../client/runtime/media.js';
import {createConversation} from '../client/runtime/history.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if(cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra === undefined ? '' : ` — ${extra}`}`); }
};

const sse = (events) => events.map((e) =>
  (e.event ? `event: ${e.event}\n` : '') + `data: ${typeof e === 'string' ? e : JSON.stringify(e.data)}\n\n`).join('');
// 記下每次請求的 body
let bodies = [];
function stubFetch(responses) {
  let n = 0;
  bodies = [];
  globalThis.fetch = (url, opt) => {
    bodies.push(JSON.parse(opt.body));
    const r = responses[n++];
    if(r == null) { return Promise.reject(new Error(`no canned response for call ${n}`)); }
    if(typeof r === 'object') { return Promise.resolve(new Response(r.body, {status: r.status, headers: r.headers})); }
    return Promise.resolve(new Response(r, {status: 200, headers: {'Content-Type': 'text/event-stream'}}));
  };
}

const PNG = 'iVBORw0KGgo=';
const WAV = 'UklGRg==';
const TOOLS = [{name: 'write_file', description: 'w', parameters: {type: 'object', properties: {}}}];
const runTool = () => Promise.resolve('ok');

console.log('\n[media.js]');
{
  const n = normAttachments([
    'data:image/png;base64,' + PNG,
    {mediaType: 'audio/wav', data: WAV, name: 'a.wav', preview: 'data:image/png;base64,xx'},
    {data: 'data:audio/mpeg;base64,' + WAV},
    'not a data url',
    {mediaType: 'application/pdf', data: 'AAAA'},
    null
  ]);
  ok('dataURL 字串、物件、物件裡的 dataURL 都收; 認不得的丟掉', n.length === 3, JSON.stringify(n));
  ok('kind 由 mediaType 推', n.map((a) => a.kind).join() === 'image,audio,audio');
  ok('dataURL 拆成 mediaType + base64', n[0].mediaType === 'image/png' && n[0].data === PNG && n[2].mediaType === 'audio/mpeg');
  ok('audioFormat: wav / mp3, 其他 null', audioFormat('audio/wav') === 'wav' && audioFormat('audio/mpeg') === 'mp3' && audioFormat('audio/ogg') === null);
  const o = attachmentParts(n, 'openai');
  ok('openai: image_url + input_audio', o[0].type === 'image_url' && o[0].image_url.url === 'data:image/png;base64,' + PNG &&
    o[1].type === 'input_audio' && o[1].input_audio.format === 'wav' && o[2].input_audio.format === 'mp3', JSON.stringify(o));
  const ogg = attachmentParts([{mediaType: 'audio/ogg', data: WAV}], 'openai');
  ok('openai: 不認得的音訊格式換成文字佔位', ogg[0].type === 'text' && /audio attachment/.test(ogg[0].text));
  const a = attachmentParts(n, 'anthropic');
  ok('anthropic: image block, 音訊換成文字佔位', a[0].type === 'image' && a[0].source.media_type === 'image/png' &&
    a[1].type === 'text' && /a\.wav/.test(a[1].text), JSON.stringify(a));
  const t = transcriptAttachments(n);
  ok('transcript: 有 preview 只存 preview, 沒有就存 data', t[1].preview && !t[1].data && t[0].data === PNG && !t[0].preview);
}

console.log('\n[openai]');
{
  const C = (d) => ({data: d});
  stubFetch([sse([
    C({choices: [{index: 0, delta: {role: 'assistant', reasoning_content: '先想'}}]}),
    C({choices: [{index: 0, delta: {reasoning: '一下'}}]}),
    C({choices: [{index: 0, delta: {content: '好'}}]}),
    C({choices: [{index: 0, delta: {}, finish_reason: 'stop'}], usage: {prompt_tokens: 40, completion_tokens: 5, prompt_tokens_details: {cached_tokens: 10}},
      timings: {prompt_n: 40, prompt_ms: 12.5, prompt_per_second: 3200, predicted_n: 5, predicted_per_second: 55}}),
    '[DONE]'
  ])]);
  const s = openai({system: 'sys', tools: TOOLS, runTool, model: 'qwen3'});
  const think = [], prog = [];
  const r = await s.send('看圖', {
    attachments: [{kind: 'image', mediaType: 'image/png', data: PNG}, {mediaType: 'audio/wav', data: WAV}],
    onThinking: (t) => think.push(t), onProgress: (p) => prog.push(p)
  });
  const user = bodies[0].messages[1];
  ok('user 訊息: 附件在文字前', user.content.map((b) => b.type).join() === 'image_url,input_audio,text', JSON.stringify(user.content.map((b) => b.type)));
  ok('onThinking 收到 reasoning_content 與 reasoning 的差量', think.join('') === '先想一下', think.join('|'));
  ok('回覆照常', r.reply === '好');
  const h = s.getHistory();
  const last = h[h.length - 1];
  ok('推理文字不進歷史', last.role === 'assistant' && !('reasoning_content' in last) && !('reasoning' in last), JSON.stringify(last));
  const done = prog.find((p) => p.phase === 'done');
  ok('done 帶 raw.usage ( 原樣 )', done && done.raw && done.raw.usage.prompt_tokens === 40 && done.raw.usage.prompt_tokens_details.cached_tokens === 10);
  ok('done 帶 raw.timings ( 原樣 )', done && done.raw.timings && done.raw.timings.predicted_per_second === 55);
  ok('非 done 的 progress 沒有 raw', prog.filter((p) => p.phase !== 'done').every((p) => !('raw' in p)));
}
{
  // 非串流: message 上的 reasoning_content 不進歷史, 一次交給 onThinking
  stubFetch([{status: 200, headers: {'Content-Type': 'application/json'}, body: JSON.stringify({
    choices: [{message: {role: 'assistant', content: 'hi', reasoning_content: '想'}, finish_reason: 'stop'}],
    usage: {prompt_tokens: 3, completion_tokens: 1}
  })}]);
  const s = openai({system: 'sys', tools: TOOLS, runTool, model: 'qwen3'});
  const r = await s.send('x');
  const last = s.getHistory().slice(-1)[0];
  ok('非串流: reasoning_content 從歷史拿掉', r.reply === 'hi' && !('reasoning_content' in last));
}
{
  // 帶附件的插話: tool 結果之後的 user 訊息含包好的文字與圖
  const C = (d) => ({data: d});
  stubFetch([
    sse([
      C({choices: [{index: 0, delta: {tool_calls: [{index: 0, id: 'c1', function: {name: 'write_file', arguments: '{}'}}]}}]}),
      C({choices: [{index: 0, delta: {}, finish_reason: 'tool_calls'}]}), '[DONE]'
    ]),
    sse([C({choices: [{index: 0, delta: {content: 'ok'}, finish_reason: 'stop'}]}), '[DONE]'])
  ]);
  let served = false;
  const s = openai({system: 'sys', tools: TOOLS, runTool, model: 'qwen3'});
  await s.send('go', {onDelta: () => {}, nudge: () => {
    if(served) { return null; } served = true;
    return ['純文字', {text: '看這張', attachments: [{mediaType: 'image/png', data: PNG}]}];
  }});
  const m = bodies[1].messages;
  const nudge = m[m.length - 1];
  ok('插話: 文字包成一則, 附件接在後面', nudge.role === 'user' && nudge.content[0].type === 'text' &&
    /純文字[\s\S]*看這張/.test(nudge.content[0].text) && nudge.content[1].type === 'image_url', JSON.stringify(nudge.content.map((b) => b.type)));
}

console.log('\n[anthropic]');
{
  const A = (type, data) => ({event: type, data: Object.assign({type}, data)});
  stubFetch([sse([
    A('message_start', {message: {usage: {input_tokens: 10, cache_read_input_tokens: 100, output_tokens: 1}}}),
    A('content_block_start', {index: 0, content_block: {type: 'thinking', thinking: ''}}),
    A('content_block_delta', {index: 0, delta: {type: 'thinking_delta', thinking: '嗯'}}),
    A('content_block_delta', {index: 0, delta: {type: 'thinking_delta', thinking: '嗯嗯'}}),
    A('content_block_delta', {index: 0, delta: {type: 'signature_delta', signature: 'sig'}}),
    A('content_block_stop', {index: 0}),
    A('content_block_start', {index: 1, content_block: {type: 'text', text: ''}}),
    A('content_block_delta', {index: 1, delta: {type: 'text_delta', text: '好'}}),
    A('content_block_stop', {index: 1}),
    A('message_delta', {delta: {stop_reason: 'end_turn'}, usage: {output_tokens: 42}}),
    A('message_stop', {})
  ])]);
  const s = anthropic({system: 'sys', tools: TOOLS, runTool, model: 'claude-opus-4-8'});
  const think = [], prog = [];
  await s.send('看', {
    attachments: ['data:image/png;base64,' + PNG, {mediaType: 'audio/wav', data: WAV}],
    onThinking: (t) => think.push(t), onProgress: (p) => prog.push(p)
  });
  const user = bodies[0].messages[0];
  ok('user 訊息: image block + 音訊佔位 + 文字', user.content.map((b) => b.type).join() === 'image,text,text' &&
    /audio attachment/.test(user.content[1].text), JSON.stringify(user.content));
  ok('onThinking 收到 thinking_delta', think.join('') === '嗯嗯嗯');
  const done = prog.find((p) => p.phase === 'done');
  ok('raw.usage: message_start 疊上 message_delta', done.raw && done.raw.usage.input_tokens === 10 &&
    done.raw.usage.cache_read_input_tokens === 100 && done.raw.usage.output_tokens === 42 && done.raw.timings === null, JSON.stringify(done.raw));
  ok('thinking block 照舊留在歷史 ( provider 要的 )', s.getHistory()[1].content[0].type === 'thinking');
}

console.log('\n[convert]');
{
  const out = toAnthropic([{role: 'user', content: [{type: 'input_audio', input_audio: {data: WAV, format: 'wav'}}, {type: 'text', text: 'hi'}]}]);
  ok('input_audio 往 anthropic 轉成文字佔位', out[0].content[0].type === 'text' && /audio attachment/.test(out[0].content[0].text));
}

console.log('\n[createConversation]');
{
  const calls = [];
  let cb = null, done = null;
  const rt = {transport: {
    send: (text, c) => { calls.push(['send', text, c.attachments]); cb = c; return new Promise((r) => { done = r; }); },
    nudge: (t, a) => calls.push(['nudge', t, a]),
    reset: () => {}
  }};
  const conv = createConversation(rt, {session: 's'});
  const ev = [];
  ['user', 'thinking', 'thinking-end', 'delta'].forEach((k) => conv.on(k, (v) => ev.push([k, v])));
  const p = conv.send('看圖', {attachments: [{mediaType: 'image/png', data: PNG, preview: 'data:image/png;base64,small'}, 'data:audio/wav;base64,' + WAV]});
  const sent = calls[0][2];
  ok('送出去的附件不帶 preview', sent.length === 2 && sent.every((a) => !('preview' in a)) && sent[0].data === PNG);
  const u = ev.find((e) => e[0] === 'user')[1];
  ok('user 紀錄帶 attachments ( preview 優先 )', u.attachments[0].preview === 'data:image/png;base64,small' && !u.attachments[0].data &&
    u.attachments[1].data === WAV && u.attachments[1].kind === 'audio', JSON.stringify(u.attachments));
  cb.onThinking('想');
  cb.onThinking('一下');
  cb.onDelta('先寫');
  cb.onTool({phase: 'start', tool: 'write_file', input: {path: 'a'}});
  cb.onThinking('再想');
  cb.onTool({phase: 'end', tool: 'write_file', input: {}});
  await conv.send('順便', {attachments: ['data:image/png;base64,' + PNG]});
  ok('排隊的插話也帶附件', calls[1][0] === 'nudge' && calls[1][2].length === 1 && calls[1][2][0].kind === 'image');
  cb.onDelta('完成');
  done({reply: '完成', events: []});
  await p;
  const roles = conv.transcript().map((e) => e.role + (e.text ? ':' + e.text : '')).join(' | ');
  ok('紀錄順序與實際一致', roles === 'user:看圖 | thinking:想一下 | assistant:先寫 | tool | user:順便 | thinking:再想 | assistant:完成', roles);
  ok("'thinking' 事件是差量", ev.filter((e) => e[0] === 'thinking').map((e) => e[1]).join('|') === '想|一下|再想');
  const ends = ev.filter((e) => e[0] === 'thinking-end').map((e) => e[1]);
  ok("'thinking-end' 每段一次, 帶 ms 與 tokensEst", ends.length === 2 && ends[0].text === '想一下' && ends[0].ms >= 0 && ends[0].tokensEst === 3, JSON.stringify(ends));
  // 沒有附件時紀錄不多欄位 ( 舊的形狀 )
  const p2 = conv.send('純文字');
  ok('沒附件: 不送 attachments 欄位內容、紀錄沒有 attachments', calls[2][2].length === 0 && !('attachments' in conv.transcript().slice(-1)[0]));
  done({reply: '', events: []});
  await p2;
}

console.log(`\n${fail ? 'FAILED' : 'PASSED'} — ${pass} ok, ${fail} failed`);
if(fail) { process.exit(1); }
