import {readSSE, checkResponse} from '../sse.js';
import {userContent, countImages, compactHistory, MAX_IMAGES, nudgeParts, wrapLimit, limitReply, wrapTruncated, retainable, interruptedNote, strings, abortError, asAbort, ABORTED_TOOL} from '../turn-context.js';
import {ID, make as lderr} from '../lderr.js';
import {createProgress} from '../progress.js';
import {attachmentParts} from '../media.js';

// browser 版 provider: 打後端 llm proxy (原生 wire format), 自行跑 tool loop。
// 介面同後端 providers/*: createSession({system, tools, runTool}) -> {send(text, cb), reset()}
// runTool 可回傳 Promise (前端 fs / shell 皆為 async)
// 歷史 append-only, 見 anthropic.js 的同一段。openai (chat completions) 的快取是自動的
// 前綴比對, 不必標快取點 —— 只要前面的訊息不改就吃得到。
//
// 兩個上游, 一份歷史: 有些 model ( gpt-6.2-sol ) 在 chat completions 帶 tools 就 400, 只能走 /v1/responses。
// 歷史一律存成 chat completions 的格式 ( format 仍是 'openai' ), 走 responses 時每次呼叫才轉成它的 input
// items、回應再轉回 assistant message —— 所以 convert.js / compact.js / 對話保存都不必知道有兩種。
// 轉換是固定的, 前綴不變就一樣吃得到快取。
//   endpoints: {'<model>': 'responses'} 哪些 model 走 responses ( 來自 /provider, 見 api/proxy.js 的 via );
//              沒列的走 chat completions。不給就用內建的 ( gpt-6.2-sol 走 responses )
// responses 的推理 ( 加密的 reasoning item ) 要帶回去, 多步 tool 呼叫之間才接得上: 存在 assistant message 的
// reasoning 欄位 {model, items}, 只送回給同一個 model; 走 chat completions 時拿掉 ( 它不認得 )
//
// 推理的**文字** ( chat completions 的 reasoning_content / reasoning, responses 的 reasoning summary / text )
// 經 cb.onThinking(delta) 送出去給人看, 不進歷史 —— 相容 api 收到送回去的 reasoning_content 會 400
const mediaParts = function(list) { return attachmentParts(list, 'openai'); };
export function createSession({system, tools, runTool, api, model, headers, maxSteps, softSteps, maxImages, lang, history: seed, endpoints}) {
  const url = (api || '/api/agent') + '/llm/openai';
  // 沒給 endpoints ( 直接用 provider, 不經 worker ) 就用內建的那份, 同 api/proxy.js 的 via;
  // worker 一定會給 ( 後端沒列就是 {} ), 掛載點關掉的才不會被這裡蓋回去
  const routes = endpoints || {'gpt-6.2-sol': 'responses'};
  const via = function(m) { return routes[m] === 'responses' ? 'responses' : 'chat'; };
  // 沒給 model 時的值, 同 api/proxy.js 的 DEFAULT_MODEL ( worker 一定會給, 這只是直接用 provider 時的備援 )
  const fallback = 'gpt-6.2-sol';
  // 見 anthropic.js 的同一段
  const MAX_TRUNCATED = 2;   // 見 anthropic.js
  const hardMax = maxSteps > 0 ? maxSteps : 30;
  const softMax = softSteps > 0 ? Math.min(softSteps, hardMax) : Math.max(1, hardMax - 10);
  const imageMax = maxImages > 0 ? maxImages : MAX_IMAGES;
  // 只挑 provider 認得的欄位 (host tool 的 timeout 之類不能送上去)
  const toolDefs = tools.map(function(t) {
    return {type: 'function', function: {name: t.name, description: t.description, parameters: t.parameters}};
  });
  let history = [{role: 'system', content: system}].concat(Array.isArray(seed) ? seed : []);
  // responses 的 function tool 是扁平的; strict 明講 false ( 我們的 schema 不是照 strict 的規則寫的 )
  const respTools = tools.map(function(t) {
    return {type: 'function', name: t.name, description: t.description, parameters: t.parameters, strict: false};
  });

  // 送 chat completions 時拿掉 responses 才有的欄位
  function chatMessage(m) {
    if(!m.reasoning) { return m; }
    const c = Object.assign({}, m);
    delete c.reasoning;
    return c;
  }

  // chat completions 的訊息 -> responses 的 input items ( system 另外放 instructions )
  function toInput(h, m) {
    const out = [];
    h.forEach(function(x) {
      if(x.role === 'tool') {
        out.push({type: 'function_call_output', call_id: x.tool_call_id, output: String(x.content == null ? '' : x.content)});
        return;
      }
      if(x.role === 'assistant') {
        // 推理只送回給產生它的 model ( 別的 model 解不開 )
        if(x.reasoning && x.reasoning.model === m) { x.reasoning.items.forEach(function(it) { out.push(it); }); }
        if(x.content) { out.push({role: 'assistant', content: textOf(x.content)}); }
        (x.tool_calls || []).forEach(function(c) {
          out.push({type: 'function_call', call_id: c.id, name: c.function.name, arguments: c.function.arguments || '{}'});
        });
        return;
      }
      // user ( 與壓縮摘要之類的 system 以外的訊息 ): 字串照送, 陣列逐段轉
      if(typeof x.content === 'string') { out.push({role: x.role, content: x.content}); return; }
      out.push({role: x.role, content: (x.content || []).map(function(b) {
        if(b.type === 'image_url') { return {type: 'input_image', image_url: b.image_url && b.image_url.url}; }
        if(b.type === 'input_audio') { return {type: 'input_text', text: '[audio attachment: not supported by this model]'}; }
        return {type: 'input_text', text: b.text || ''};
      })});
    });
    return out;
  }
  function textOf(c) {
    if(typeof c === 'string') { return c; }
    return (c || []).map(function(b) { return b.text || ''; }).join('');
  }

  // responses 的 output items -> assistant message
  function fromOutput(items, m) {
    const msg = {role: 'assistant', content: ''};
    const calls = [];
    const reasoning = [];
    items.forEach(function(it) {
      if(it.type === 'message') {
        (it.content || []).forEach(function(b) { if(b.type === 'output_text') { msg.content += b.text || ''; } });
      } else if(it.type === 'function_call') {
        calls.push({id: it.call_id, type: 'function', function: {name: it.name, arguments: it.arguments || ''}});
      } else if(it.type === 'reasoning') {
        // 送回去時不帶 status ( input 不收 )
        const r = Object.assign({}, it);
        delete r.status;
        reasoning.push(r);
      }
    });
    if(calls.length) { msg.tool_calls = calls; }
    if(reasoning.length) { msg.reasoning = {model: m, items: reasoning}; }
    return msg;
  }
  // 截斷 ( max_output_tokens ) 對應 chat completions 的 'length', 好讓 step() 同一套處理
  function finishOf(r, msg) {
    if(r.status === 'incomplete') {
      return (r.incomplete_details && r.incomplete_details.reason) === 'max_output_tokens' ? 'length' : 'incomplete';
    }
    return msg.tool_calls ? 'tool_calls' : 'stop';
  }
  // usage 正規化, 同 normUsage。input_tokens 含快取 ( cache_write_tokens 也當作拆分項, 見 api/meter.js )
  function respUsage(u) {
    if(!u) { return null; }
    const d = u.input_tokens_details || {};
    const read = d.cached_tokens || 0;
    const write = d.cache_write_tokens || 0;
    return {
      input: u.input_tokens != null ? Math.max(0, u.input_tokens - read - write) : null,
      output: u.output_tokens != null ? u.output_tokens : null,
      cacheRead: u.input_tokens != null ? read : null,
      cacheWrite: u.input_tokens != null ? write : null
    };
  }

  // usage 正規化成 {input, output, cacheRead, cacheWrite}。prompt_tokens **含**快取,
  // 拆成 input ( 未快取 ) + cacheRead, 與 anthropic 同一個形狀; openai 沒有 cacheWrite
  function normUsage(u) {
    if(!u) { return null; }
    const cached = (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) || 0;
    return {
      input: u.prompt_tokens != null ? u.prompt_tokens - cached : null,
      output: u.completion_tokens != null ? u.completion_tokens : null,
      cacheRead: u.prompt_tokens != null ? cached : null,
      cacheWrite: null
    };
  }

  // 回傳 assistant message; cb.onDelta / cb.onProgress 時走 streaming 並累積 content / tool_calls
  // step: 這一輪的第幾次呼叫 ( 只給進度回報用 )
  function createMessage(cb, step) {
    if(via(model || fallback) === 'responses') { return createResponse(cb, step); }
    const params = {
      model: model || fallback,
      max_completion_tokens: 16000,
      tools: toolDefs,
      messages: history.map(chatMessage)
    };
    if(cb && (cb.onDelta || cb.onProgress || cb.onThinking)) { params.stream = true; }
    const body = JSON.stringify(params);
    // 送出量: chat completions 的 usage 只在串流最後一個 chunk ( proxy 補了 include_usage ),
    // 所以整個呼叫期間 inTokens 都是估計值, done 時才換成實際值
    const prog = createProgress({
      emit: cb && cb.onProgress, provider: 'openai', model: params.model, step: step, request: body
    });
    prog.begin();
    // API 原樣的 usage / timings ( 給 progress 的 raw ); 失敗時也附上拿到的部分
    const raw = {usage: null, timings: null};
    return fetch(url, {
      method: 'POST',
      // headers 是 getter: token 會過期, 每次呼叫都要拿當下的那一份
      headers: Object.assign({'Content-Type': 'application/json'},
        (typeof headers === 'function' ? headers() : headers) || {}),
      body: body,
      signal: (cb && cb.signal) || undefined
    })
      .then(checkResponse)
      .then(function(r) {
        if(!params.stream) {
          return r.json().then(function(j) {
            var c = j.choices[0];
            raw.usage = j.usage || null; raw.timings = j.timings || null;
            // 推理文字不進歷史 ( 見檔頭 ); 非串流就一次交出去
            const m = Object.assign({}, c.message, {finish_reason: c.finish_reason});
            const think = m.reasoning_content || (typeof m.reasoning === 'string' ? m.reasoning : '');
            delete m.reasoning_content;
            if(typeof m.reasoning === 'string') { delete m.reasoning; }
            if(think && cb && cb.onThinking) { cb.onThinking(think); }
            prog.done(normUsage(j.usage), c.finish_reason, raw);
            return m;
          });
        }
        const msg = {role: 'assistant', content: '', tool_calls: []};
        let finish = null;
        let usage = null;
        return readSSE(r, function(ev) {
          if(ev.data === '[DONE]') { return; }
          const chunk = JSON.parse(ev.data);
          // proxy 注入的中止事件 (見 api/proxy.js 的 errorEvent)。
          // openai 的串流本身沒有 error 事件, 所以這一則一定是我們的。
          if(chunk.type === 'error' || chunk.error) {
            const x = chunk.error || {};
            const e = new Error(x.message || 'stream error');
            if(x.name === 'lderror' && !isNaN(+x.id)) { e.id = +x.id; e.name = 'lderror'; }
            throw e;
          }
          if(chunk.usage) { usage = raw.usage = chunk.usage; }
          if(chunk.timings) { raw.timings = chunk.timings; }
          const c = (chunk.choices || [])[0] || {};
          if(c.finish_reason) { finish = c.finish_reason; }
          const d = c.delta || {};
          // 相容 api ( deepseek 之類 ) 會串 reasoning_content; openai 本身不串推理內容,
          // 那段期間只會停在 waiting
          const reasoning = d.reasoning_content || d.reasoning;
          if(typeof reasoning === 'string' && reasoning) {
            prog.out(reasoning, 'thinking');
            if(cb.onThinking) { cb.onThinking(reasoning); }
          }
          if(d.content) {
            msg.content += d.content;
            prog.out(d.content, 'text');
            if(cb.onDelta) { cb.onDelta(d.content); }
          }
          for(const tc of d.tool_calls || []) {
            const cur = msg.tool_calls[tc.index] = msg.tool_calls[tc.index] ||
              {id: '', type: 'function', function: {name: '', arguments: ''}};
            if(tc.id) { cur.id = tc.id; }
            if(tc.function && tc.function.name) { cur.function.name += tc.function.name; }
            // 新的一個 tool call ( 帶 id 的那則 ) —— 換一個 tool, target 重新找
            if(tc.id) { prog.phase('tool', cur.function.name); }
            if(tc.function && tc.function.arguments) {
              cur.function.arguments += tc.function.arguments;
              prog.out(tc.function.arguments, 'tool', cur.function.name);
            }
          }
        }).then(function() {
          if(!msg.tool_calls.length) { delete msg.tool_calls; }
          msg.finish_reason = finish;
          prog.done(normUsage(usage), finish, raw);
          return msg;
        });
      })
      // 失敗也要送一次, 前端才能結束這次呼叫的顯示 ( 例外照樣往上丟 )
      .catch(function(e) { e = asAbort(cb && cb.signal, e); prog.fail(e, raw); throw e; });
  }

  // ── /v1/responses ──────────────────────────────────────────────
  // 同 createMessage 的介面: 回傳 chat completions 形狀的 assistant message ( content / tool_calls /
  // finish_reason ), 外加 reasoning ( 要帶回去的推理 )。
  function createResponse(cb, step) {
    const m = model || fallback;
    const params = {
      model: m,
      instructions: history[0].content,
      input: toInput(history.slice(1), m),
      tools: respTools,
      max_output_tokens: 16000,
      // 不在 openai 那邊存對話 ( 歷史在我們這裡 ), 所以推理要拿加密的版本自己帶回去
      store: false,
      include: ['reasoning.encrypted_content']
    };
    if(cb && (cb.onDelta || cb.onProgress || cb.onThinking)) { params.stream = true; }
    const body = JSON.stringify(params);
    const prog = createProgress({
      emit: cb && cb.onProgress, provider: 'openai', model: m, step: step, request: body
    });
    prog.begin();
    return fetch(url + '/responses', {
      method: 'POST',
      headers: Object.assign({'Content-Type': 'application/json'},
        (typeof headers === 'function' ? headers() : headers) || {}),
      body: body,
      signal: (cb && cb.signal) || undefined
    })
      .then(checkResponse)
      .then(function(r) {
        if(!params.stream) {
          return r.json().then(function(j) {
            const msg = fromOutput(j.output || [], m);
            msg.finish_reason = finishOf(j, msg);
            prog.done(respUsage(j.usage), msg.finish_reason, {usage: j.usage, timings: j.timings});
            return msg;
          });
        }
        // 依 output_index 收: function_call 的參數 delta 只帶 index, 不帶 call_id
        const items = [];
        let text = '';
        let final = null;
        return readSSE(r, function(ev) {
          const d = JSON.parse(ev.data);
          if(d.type === 'error' || ev.event === 'error') {
            // proxy 注入的中止事件 ( lderror, 見 api/proxy.js 的 errorEvent ) 或上游的 error 事件
            const x = d.error || d;
            const e = new Error(x.message || 'stream error');
            if(x.name === 'lderror' && !isNaN(+x.id)) { e.id = +x.id; e.name = 'lderror'; }
            throw e;
          }
          if(d.type === 'response.failed') {
            const x = (d.response && d.response.error) || {};
            throw new Error(x.message || 'response failed');
          }
          if(d.type === 'response.output_item.added' && d.item) {
            items[d.output_index] = Object.assign({}, d.item);
            if(d.item.type === 'function_call') {
              items[d.output_index].arguments = '';
              prog.phase('tool', d.item.name);
            }
          } else if(d.type === 'response.function_call_arguments.delta') {
            const it = items[d.output_index];
            if(it) { it.arguments += d.delta; prog.out(d.delta, 'tool', it.name); }
          } else if(d.type === 'response.output_text.delta') {
            text += d.delta;
            prog.out(d.delta, 'text');
            if(cb.onDelta) { cb.onDelta(d.delta); }
          } else if(d.type === 'response.reasoning_summary_text.delta' || d.type === 'response.reasoning_text.delta') {
            prog.out(d.delta, 'thinking');
            if(cb.onThinking && d.delta) { cb.onThinking(d.delta); }
          } else if(d.type === 'response.output_item.done' && d.item) {
            // 完整的那一份為準 ( 參數、加密的推理都在這裡才齊 )
            items[d.output_index] = d.item;
          } else if(d.type === 'response.completed' || d.type === 'response.incomplete') {
            final = d.response || {};
          }
        }).then(function() {
          // 串流沒有收尾 ( 中途斷掉 ) 就當失敗: 不然半截的回覆會被當成完整的交出去
          if(!final) { throw new Error('stream ended without response.completed'); }
          const msg = fromOutput(items.filter(Boolean), m);
          if(!msg.content && text) { msg.content = text; }
          msg.finish_reason = finishOf(final, msg);
          prog.done(respUsage(final.usage), msg.finish_reason, {usage: final.usage, timings: final.timings});
          return msg;
        });
      })
      .catch(function(e) { e = asAbort(cb && cb.signal, e); prog.fail(e); throw e; });
  }

  function send(text, cb) {
    const startLen = history.length;
    // 本輪的狀況描述接在後面; 舊的不動 (見 wrapContext)
    // cb.attachments: 使用者附的圖 / 音訊 ( 見 media.js )
    history.push({role: 'user', content: userContent(text, cb && cb.context, lang, mediaParts(cb && cb.attachments))});
    const events = [];

    // tool 結果若帶圖: openai 的 tool message 只吃字串, 圖要另外補一則 user message
    const images = [];

    // 依序執行 tool calls (共用同一個 shell, 不併行)
    function runCalls(calls, i) {
      if(i >= calls.length) { return Promise.resolve(); }
      const call = calls[i];
      // 中止了: 不跑, 但要回一則結果 ( 少一個 tool 訊息 provider 就整包拒絕 )
      if(cb && cb.signal && cb.signal.aborted) {
        history.push({role: 'tool', tool_call_id: call.id, content: ABORTED_TOOL});
        return runCalls(calls, i + 1);
      }
      let input = {};
      return Promise.resolve()
        .then(function() {
          input = JSON.parse(call.function.arguments || '{}');
          return runTool(call.function.name, input);
        })
        .then(function(out) {
          events.push({tool: call.function.name, input: input, error: false});
          const img = (out && typeof out === 'object' && out.image) ? out.image : null;
          if(img) { images.push(img); }
          history.push({
            role: 'tool', tool_call_id: call.id,
            content: img ? ((out.text || '') + '\n(image attached in the next message)') : String(out)
          });
        })
        .catch(function(e) {
          events.push({tool: call.function.name, input: input, error: true});
          history.push({role: 'tool', tool_call_id: call.id, content: String((e && e.message) || e)});
        })
        .then(function() { return runCalls(calls, i + 1); });
    }

    // 這一輪 tool 產生的圖補成一則 user message。更早的圖不動 (append-only);
    // 累積超過上限時在下一步之前一次重建, 見 step()
    function flushImages() {
      if(!images.length) { return; }
      const content = [{type: 'text', text: 'snapshot of the rendered block:'}];
      for(const img of images) {
        content.push({
          type: 'image_url',
          image_url: {url: 'data:' + img.mediaType + ';base64,' + img.data}
        });
      }
      history.push({role: 'user', content: content});
      images.length = 0;
    }

    // 使用者執行中插的話。openai 的 tool 結果是獨立的 role:'tool' 訊息, 所以
    // 補一則 user message 即可 — 但必須等所有 tool_call 都有對應的 tool 訊息,
    // 少一個 provider 就整包拒絕。
    function flushNudges() {
      // 中止了就不收插話 ( 留在 queue, 由 worker 處理 )
      const extra = cb && cb.nudge && !(cb.signal && cb.signal.aborted) ? cb.nudge() : null;
      if(extra && extra.length) {
        history.push({role: 'user', content: nudgeParts(extra, lang, mediaParts)});
      }
    }

    let steps = 0;
    let warned = false;
    let truncated = 0;

    // soft limit: openai 的 tool 結果是獨立訊息, 所以補一則 user message
    // (同 flushNudges 的理由 — 必須等所有 tool_call 都有對應的 tool 訊息)
    function flushLimit() {
      if(steps < softMax || warned) { return; }
      warned = true;
      history.push({role: 'user', content: [{type: 'text', text: wrapLimit(steps, hardMax, lang)}]});
    }

    const step = function() {
      if(cb && cb.signal && cb.signal.aborted) { return Promise.reject(abortError()); }
      if(steps >= hardMax) { return Promise.resolve({reply: limitReply(hardMax, lang), events: events, limited: true}); }
      steps++;
      // 圖超過上限: 一次性重建 (見 turn-context.js 的〈圖的上限〉); openai 沒有 thinking 要丟
      if(countImages(history) > imageMax) { history = compactHistory(history, {keep: 1}); }
      return createMessage(cb, steps).then(function(msg) {
        // 撞到長度上限被截斷 —— 見 anthropic.js 的同一段。
        // openai 的 tool 參數本來就是 JSON.parse 在 runCalls 裡丟例外 (會變成
        // 一則 error 的 tool 訊息), 所以壞掉的參數不會被當成「沒有參數」;
        // 但截斷的**文字**回覆一樣會被當成完整的交出去, 那才是這裡要擋的。
        if(msg.finish_reason === 'length') {
          truncated++;
          if(truncated > MAX_TRUNCATED) {
            throw lderr(ID.TRUNCATED,
              strings(lang).truncatedStop(MAX_TRUNCATED));
          }
          history.push({role: 'assistant', content: msg.content || strings(lang).truncatedReply});
          history.push({role: 'user', content: [{type: 'text', text: wrapTruncated(lang)}]});
          return step();
        }
        delete msg.finish_reason;   // 不是對話的一部分, 別送回 provider
        history.push(msg);
        if(msg.tool_calls && msg.tool_calls.length) {
          return runCalls(msg.tool_calls, 0).then(flushImages).then(flushNudges).then(flushLimit).then(step);
        }
        return {reply: msg.content || '', events: events};
      });
    };
    // 失敗: 可以重試的錯誤保留到最後一個完整的步驟 ( 見 turn-context.js 的〈一輪中途失敗〉 ),
    // 其他照舊整輪退回
    return step().catch(function(e) {
      if(!retainable(e)) { history.length = startLen; throw e; }
      // 還沒配齊結果的 tool_calls ( 與它後面的部分結果 ) 拿掉, provider 不接受沒有配對的呼叫
      for(let i = history.length - 1; i >= startLen; i--) {
        const m = history[i];
        if(m.role === 'assistant' && m.tool_calls && m.tool_calls.length) {
          const got = history.slice(i + 1).filter(function(x) { return x.role === 'tool'; }).length;
          if(got < m.tool_calls.length) { history.length = i; }
          break;
        }
      }
      history.push({role: 'assistant', content: interruptedNote(e, lang)});
      e.retained = true;
      throw e;
    });
  }

  return {
    send: send,
    reset: function() { history = [history[0]]; },
    // 見 anthropic.js。getHistory 不含 system: 那是 session 自己的, 換 provider 時不跟著走
    format: 'openai',
    setModel: function(m) { model = m; },
    getModel: function() { return model; },
    getHistory: function() { return history.slice(1); },
    // 整份換掉 ( 壓縮後, 見 compact.js ); system 留著. 只在兩輪之間呼叫
    setHistory: function(h) { history = [history[0]].concat(h || []); }
  };
}
