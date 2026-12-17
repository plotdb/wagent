// 讀取 SSE 回應, 逐事件呼叫 onEvent({event, data}); data 為未解析的字串
export function readSSE(response, onEvent) {
  const reader = response.body.getReader();
  const dec = new TextDecoder();
  let buf = '';

  function flush(chunk) {
    const lines = chunk.split('\n');
    let event = null;
    const data = [];
    for(const line of lines) {
      if(line.slice(0, 6) === 'event:') { event = line.slice(6).trim(); }
      else if(line.slice(0, 5) === 'data:') { data.push(line.slice(5).trim()); }
    }
    if(data.length) { onEvent({event: event, data: data.join('\n')}); }
  }

  function pump() {
    return reader.read().then(function(r) {
      if(r.done) {
        if(buf.trim()) { flush(buf); }
        return;
      }
      buf += dec.decode(r.value, {stream: true});
      const parts = buf.split('\n\n');
      buf = parts.pop();
      for(const part of parts) {
        if(part.trim()) { flush(part); }
      }
      return pump();
    });
  }
  return pump();
}

// 檢查回應是否為錯誤, 是則丟出帶訊息的 Error。
//
// body 若是 lderror 的形狀 ({id, name: 'lderror', payload}) 就把 id 與 payload 帶到 Error 上 ——
// 呼叫端要能靠 id 分辨「額度用完」和「上游壞了」, 而不是比對訊息字串
// (字串會改, 也會因為 provider 不同而不同)。
function htmlMessage(t) {
  const m = t.match(/<pre[^>]*>([\s\S]*?)(<br|<\/pre>)/i) || t.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if(!m) { return ''; }
  return m[1].replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim().slice(0, 200);
}

export function checkResponse(r) {
  if(r.ok) { return Promise.resolve(r); }
  return r.text().then(function(t) {
    let msg = t;
    let ld = null;
    try {
      const j = JSON.parse(t);
      if(j && j.name === 'lderror' && !isNaN(+j.id)) { ld = j; }
      msg = (ld && ld.message) || (j.error && (j.error.message || j.error)) || t;
    } catch(e) {
      // 非 json: html 錯誤頁 ( express 預設的錯誤處理、上游的 502 頁 ... ) 不原樣丟給畫面,
      // 取 <pre> 的第一行 ( express ) 或 <title>, 都沒有就用狀態碼的說明
      if(/^\s*</.test(t)) { msg = htmlMessage(t) || r.statusText || 'server error'; }
    }
    const e = new Error(ld ? msg : `${r.status}: ${msg}`);
    // payload: 給畫面組訊息用的資料 ( 例如點數不足的 need / balance ); message 通常是給開發者的英文
    if(ld) { e.id = +ld.id; e.name = 'lderror'; if(ld.payload) { e.payload = ld.payload; } }
    e.status = r.status;
    throw e;
  });
}
