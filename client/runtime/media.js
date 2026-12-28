// 使用者訊息的附件 ( 圖、音訊 )。conversation.send(text, {attachments}) 一路帶到 provider,
// 在這裡轉成各家 wire format 的 content parts。
//
// 輸入的每一個可以是:
//   dataURL 字串 ( 'data:image/png;base64,...' )
//   {kind?, mediaType, data ( base64 ), name?, preview?}
//     kind      'image' | 'audio'; 不給就由 mediaType 推
//     preview   給人看的縮圖 ( dataURL ), 只進 transcript, 不送給模型
// 正規化後一律是 {kind, mediaType, data, name?, preview?}; 解不開的丟掉 ( 不擋整輪 )。
//
// 認不得的組合 ( anthropic 的音訊、responses 的音訊 ) 換成一段文字佔位 —— 模型至少知道使用者附了東西。

const DATA_URL = /^data:([^;,]+)(?:;[^,]*)?;base64,(.*)$/s;

function kindOf(mediaType) {
  const t = String(mediaType || '').toLowerCase();
  if(t.indexOf('image/') === 0) { return 'image'; }
  if(t.indexOf('audio/') === 0) { return 'audio'; }
  return null;
}

export function normAttachments(list) {
  if(!Array.isArray(list)) { return []; }
  const out = [];
  list.forEach(function(a) {
    let x = null;
    if(typeof a === 'string') {
      const m = DATA_URL.exec(a);
      if(m) { x = {mediaType: m[1], data: m[2]}; }
    } else if(a && typeof a === 'object' && a.data) {
      x = {mediaType: a.mediaType, data: String(a.data)};
      // 給的是 dataURL 也收
      const m = DATA_URL.exec(x.data);
      if(m) { x.mediaType = x.mediaType || m[1]; x.data = m[2]; }
      if(a.name) { x.name = String(a.name); }
      if(a.preview) { x.preview = String(a.preview); }
      if(a.kind) { x.kind = a.kind; }
    }
    if(!x || !x.mediaType) { return; }
    x.kind = x.kind || kindOf(x.mediaType);
    if(x.kind !== 'image' && x.kind !== 'audio') { return; }
    out.push(x);
  });
  return out;
}

// openai input_audio 的 format: 只認 wav / mp3
export function audioFormat(mediaType) {
  const t = String(mediaType || '').toLowerCase();
  if(/mpeg|mp3/.test(t)) { return 'mp3'; }
  if(/wav/.test(t)) { return 'wav'; }
  return null;
}

function placeholder(a) {
  return {type: 'text', text: `[${a.kind} attachment${a.name ? ' ' + a.name : ''}: not supported by this model]`};
}

// format: 'openai' ( chat completions ) | 'anthropic'
export function attachmentParts(list, format) {
  return normAttachments(list).map(function(a) {
    if(format === 'anthropic') {
      if(a.kind === 'image') { return {type: 'image', source: {type: 'base64', media_type: a.mediaType, data: a.data}}; }
      return placeholder(a);
    }
    if(a.kind === 'image') { return {type: 'image_url', image_url: {url: `data:${a.mediaType};base64,${a.data}`}}; }
    const f = audioFormat(a.mediaType);
    return f ? {type: 'input_audio', input_audio: {data: a.data, format: f}} : placeholder(a);
  });
}

// transcript 裡存的那一份: 有 preview 就只存 preview ( 省空間, 原檔已經在 provider 歷史裡 )
export function transcriptAttachments(list) {
  return normAttachments(list).map(function(a) {
    const e = {kind: a.kind, mediaType: a.mediaType};
    if(a.name) { e.name = a.name; }
    if(a.preview) { e.preview = a.preview; } else { e.data = a.data; }
    return e;
  });
}
