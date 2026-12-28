# Change Logs

## (unreleased)

 - features:
   - 中止進行中的一輪: `conv.abort()` / chat block 的 `abort()` / `rt.transport.abort()` ( worker `chat-abort` )。
     進行中的 fetch 取消 ( provider 的 `cb.signal` ), 還沒跑的 tool 不跑 ( 回「已中止」的結果, 配對完整 ), 以 lderror 1047 收尾 ——
     retainable, 做完的步驟留著並補中斷說明。沒送進去的插話丟掉 ( `dropped`, transcript 標 `dropped: true` )。
     conversation 發 `aborted` 而不是 `error`, 紀錄 `{role: 'info', key: 'aborted'}`。chat block 執行中顯示「停止」鍵 ( `ui.stop`, 預設開 )

## v0.13.0

 - features:
   - chat block: `ui.toolGroup` ( 預設關 ): 連續的 tool 收成一則可展開的訊息 —— 執行中「呼叫工具中 ··· 目前那一個」, 跑完「✓ 用了 n 個工具」( 有失敗標紅 ); 文字回覆、使用者發話、這一輪結束都會收尾
   - 使用者訊息的附件: `send(text, {attachments})` ( createConversation / chat block / transport; 排隊的插話也收 ), 圖與音訊,
     dataURL 或 `{kind?, mediaType, data, name?, preview?}` ( `runtime/media.js` )。openai `image_url` / `input_audio` ( wav / mp3 ),
     anthropic `image`; 收不了的音訊換成文字佔位。transcript 的 user entry 帶 `attachments` ( 有 preview 只存 preview )。chat block 畫縮圖 / 播放器
   - 推理文字: provider 的 `onThinking(delta)` ( openai 相容的 `reasoning_content` / `reasoning`、responses 的 reasoning summary、anthropic thinking ),
     worker `chat-thinking`, conversation 與 chat base 的 `thinking` / `thinking-end` 事件, transcript `{role: 'thinking', text}` ( 依實際順序 )。
     不送回模型。chat block `ui.thinking: 'collapsed'` ( 預設 false ) 折疊顯示
   - progress: `done` ( 與拿得到時的 `error` ) 帶 `raw: {usage, timings}` —— API 原樣的 usage 與 llama.cpp 之類的 chunk timings, 不正規化
 - fixes:
   - openai 非串流: message 上的 `reasoning_content` / 字串的 `reasoning` 不再進歷史 ( 送回相容 api 會 400 )

## v0.12.0

 - features:
   - `createChatPanel(root, {rt, ...})` ( `runtime/panel.js`, 由 `runtime/client.js` 匯出 ): 不用 `@plotdb/block` 的頁面一行放一個 chat panel。
     自己載 block 相依 ( `opt.lib`, 預設 `/assets/lib` ) 與 marked / DOMPurify; `historyPanel` 可再放一個 history block;
     回 `{send, busy, on, off, chat, history, destroy}`. sample `/panel/`
   - chat block: tool 一個一行 ( 轉圈 → ✓ / ✗ ), 點開看參數 JSON 與錯誤訊息; base 多 `tool-entry` 事件 ( transcript 的那筆, 開始與結束各一次 )
   - chat block: `ui.scroll: 'pin'` 送出的那則釘在上方, 回覆往下長; 使用者自己捲了就放開
   - chat block: 模型選單 `data.modelGroup` ( `'provider'` / `'family'` / function ) 分組、`data.modelList` 篩選排序、
     `data.rememberModel` 記在 localStorage
   - chat block: interface 的 `send(text)` 會畫出使用者那則 ( 跟打字一樣 ); base 與 interface 多 `off(ev, fn)`
   - `createConversation` / `createHistory` 多 `off(ev, fn)`
   - CSS 變數 `--wagent-bg-panel`、`--wagent-tool`、`--wagent-ok`
 - fixes:
   - 輸入法選字中按 Enter 不再送出 ( `isComposing`, 舊版 Safari 的 keyCode 229 )
   - 只有 tool、沒有文字的一輪不再寫入空的 assistant 紀錄, 畫面也不補「無回覆」; 還原時略過舊紀錄裡空的
   - chat panel 放在 flex / grid 裡不會被內容撐高 ( `min-height: 0` )
 - tweaks:
   - proxise / `@plotdb/semver` / `@plotdb/csscope` / `@plotdb/rescope` 列為 optional peerDependencies

## v0.11.1

 - tweaks:
   - 相依套件安全更新 ( dependabot ): body-parser 2.4.0; i18next 以 overrides 升到 ^26.3.4 ( srcbuild 帶進來的, 本 repo 沒用到它的 i18n ); `npm audit fix`

## v0.11.0

 - features:
   - 對話歷史 ( `client/runtime/history.js`, 由 `runtime/client.js` 匯出 ): 列出過去的對話、開舊的接著聊、開新的、刪除
     - record 格式 v1: `{v, id, title, created, updated, provider, model, turns, session, transcript, meta}`,
       每輪結束存一筆; id 為 `[A-Za-z0-9_-]{1,64}` ( `c_<時間>_<亂數>` )
     - store 介面 `{list({limit}), load(id), save(id, record), remove(id)}`; 內建 `indexedDBStore` ( 預設 )、
       `memoryStore`、`httpStore` ( REST: `GET ?limit` / `GET :id` / `PUT :id` / `DELETE :id` )
     - `createHistory(rt, {store, images, title})`: 標題預設取第一句, `title: {provider, model}` 請模型取一次
     - `createConversation(rt, {session, store})`: 不依賴 block 的對話層 ( 事件 + 給人看的紀錄 ), 給自己畫畫面的 host
     - `update(id, {title, pinned, folder, meta})` / `rename` / `fork` ( 分支: 複製成新的一筆, 記 `forkOf` );
       record 多選填的 `pinned`、`folder` ( 一層 )、`forkOf`
     - 資料夾: `folders()` / `addFolder(name, {locked, meta})` / `lockFolder` / `renameFolder` ( 紀錄跟著改, 同名合併 ) /
       `removeFolder(name, {records: 'keep' | 'delete'})`; 空資料夾也留著. store 選用 `folders()` / `saveFolders(list)` /
       `moveFolder(from, to)` ( 接後端一次搬完 ), `httpStore({folders: true})` 走 `GET / PUT {url}/_folders`; `folder` 事件
   - history block ( `block/history/index.html` ): 獨立的歷史 panel —— 新對話、搜尋、釘選 / 資料夾分組、點了開啟、
     ⋯ 選單 ( 重新命名、分支、釘選、移到資料夾、刪除; 可自訂與擴充 `data.actions` );
     「＋ 資料夾」新增、資料夾 ⋯ 選單改名 / 刪除 ( `data.folderActions` 可擴充 ); 鎖住的資料夾 ( 🔒 ) 使用者不能改名、刪除、搬進搬出,
     `ui.folderEdit: false` 全部鎖住
   - chat block: `data.history` 給了, 預設 view 的 header 多「歷史 ▾」「＋ 新對話」 ( 可用 `ui.history` / `ui.newChat`
     分別關掉 ); base 多 `history()`
   - chat block: 沒接 sandbox 的純對話用新的問候語 `greetChat` ( 「您好!有什麼我能幫您的嗎?」 ), 不再提 block
   - transcript 的 tool 紀錄多 `input` ( 長字串截斷 )、`ok`、`error` ( 失敗訊息; 舊紀錄的 `error: true` 照樣能還原 )
   - `rt.llm(provider, body)`: 從主執行緒經 proxy 呼叫一次模型; `rt.api`
 - tweaks:
   - sample `/history/` ( server.js 的 `/api/chats` 存在 `logs/chats/`, 資料夾清單 `logs/chat-folders.json` ); `test/history.mjs`
   - samples 首頁改成大卡片: 截圖 ( `web/static/assets/img/` ) 與較完整的說明, history 卡片附最簡用法

## v0.10.0

 - features:
   - openai 預設 model 改成 `gpt-6.2-sol` ( 原本 `gpt-5`;OpenAI 2026-12-11 下線 gpt-5 / gpt-5-mini, 給的替代是 sol 這一級 )。
     sol 走 responses ( 見 0.9.0 )。runtime 的 openai provider 沒給 model 時的備援值同步改,
     沒給 `endpoints` 時用內建的那份 ( sol 走 responses );worker 一律照 `/provider` 給的 ( 沒列就是 `{}` )
   - openai 預設白名單拿掉 `gpt-5`、`gpt-5-mini`、`gpt-4.1` ( 2027-01-14 下線 ), 剩 sol / terra / luna;
     還要用就自己加進 `models`。**沒設 model 的 openai 掛載點, 預設 model 會從 gpt-5 換成 sol**
 - fixes:
   - chat completions 串流一律補 `stream_options.include_usage`, 不再只在掛載點有設 `usage` 時才補 ——
     沒設的話前端進度 ( progress 的 outTokens / inTokens ) 只剩估計值

## v0.9.0

 - features:
   - openai 的 `/v1/responses`:`gpt-6.2-sol` 帶 tools 在 chat completions 一定 400, 改走 responses, agent loop
     跑得起來。哪些 model 走 responses 由掛載點決定 ( `wagent({endpoints: {openai: {'<model>': 'responses' | null}}})`,
     內建 sol ), `/provider` 回報 `providers.openai.endpoints`, runtime 照它組請求
   - proxy:`/llm/openai/responses` 轉到 responses 的上游, key、白名單、rate limit、記帳、budget 同一套;
     meter 認得 `response.completed` / `response.incomplete` 的 usage 與各種 delta
   - 歷史仍存 chat completions 的格式 ( `format: 'openai'` ), 每次呼叫才轉成 input items、回應轉回來 ——
     換模型、轉 anthropic、壓縮、對話保存都不變。加密的推理存在 assistant message 的 `reasoning`,
     只送回給同一個 model;走 chat completions 與轉 anthropic 時拿掉
   - openai 預設白名單加上 `gpt-6.2-sol`
 - tweaks:
   - `test/responses.mjs`

## v0.8.2

 - features:
   - proxy 的 `toolParams`:帶 tools 的呼叫補上個別 model 要的參數 ( body 已經有的不蓋 )。內建
     `gpt-6.1-terra` / `gpt-6-luna` 送 `reasoning_effort: 'none'` —— 它們在 chat completions 預設開推理,
     帶 tools 就 400;不帶 tools 的單發呼叫原樣送。掛載點 `wagent({toolParams: {openai: {'<model>': {...} | null}}})`
     逐個 model 取代內建
   - openai 預設白名單加上 `gpt-6.1-terra`、`gpt-6-luna`。`gpt-6.2-sol` 不加:它在 chat completions
     不收 `'none'`, 帶 tools 一定 400, agent loop 跑不起來 ( 單發要用就自己加進 `models` )
 - tweaks:
   - README:不跑 agent loop 的單發用法 ( 直接打 `<mount>/llm/<provider>` )
   - `test/tool-params.mjs`

## v0.8.1

 - features:
   - 主題:chat / sandbox 預設外觀的顏色、圓角、字級改用 CSS 變數 ( `--wagent-accent`、`--wagent-radius`、
     `--wagent-font-size` 等, 表見 README「Theming」 );host 設在任一祖先元素上即可 ( 自訂屬性沿 DOM 繼承, 穿過 csscope )。
     沒設時外觀與 0.8.0 相同
   - chat 的 `data.ui = {title, autoFix, model, provider}`:`false` 就不顯示那個控制項 ( 預設全開 );只管顯示、不改行為 ——
     藏起自動修正的開關, 自動修正仍照 `data.autoFix`。全部關掉時 header 一起藏
   - chat / sandbox 的 `data.className`:加在根元素上的 class, host 寫樣式不必依賴內部的 `rc-*` 名稱
 - tweaks:
   - `test/theme.mjs`:以 playwright + 真的 block 驗沒設變數時計算樣式與 v0.8.0 相同、祖先的變數生效、`data.ui`
     ( 沒有 chromium 就略過 )


## v0.8.0

 - features:
   - 語言選項:掛載點 `wagent({lang: 'en'})` 讓給模型看的內容與 proxy 的錯誤訊息用英文;預設 `zh`,與 0.7 一字不差
     - 後端:system prompt ( block / plain 兩種 preset ) 與 proxy 回給前端的額度錯誤訊息;
       `lang` 打錯在掛載時就丟錯 ( 同 `preset` );`GET <mount>/provider` 與 `/prompt` 回報 `lang`
     - runtime:`createRuntime({lang})` 選用,不給就問掛載點;給模型看的執行環境說明 ( 每輪 context、
       步數上限、截斷、中斷說明、壓縮摘要的開頭 ) 跟著它;`rt.lang`
   - chat / sandbox block 的介面字串改用 @plotdb/block 原生 i18n:資源在 `pkg.i18n` ( `en` / `zh` / `zh-TW` ),
     鍵是語意名稱,動態的部分用 `{name}` 之類的佔位 ( 鍵與佔位見 README「Block UI strings」 )
     - 取字串的順序:`data.strings[key]` ( 字串或函式 ) > `data.lang` ( 直接用內建的那一份, 不經 block i18n )
       > block i18n ( `[衍生 block:key, ...extends:key, key]`, host extend 並給自己的 `pkg.i18n` 就能覆寫 ) > 內建 en
     - 靜態 markup 用 `t` 屬性;`languageChanged` 時靜態字串跟著換
     - 自訂視覺層:`base.translator(資源)` 取得同樣順序的 `tr(key, params)`;chat base 另有 `base.tr`
 - 行為改變:
   - chat / sandbox 的介面沒給 `data.lang` 時跟著 block i18n 的語言。block 預設模組的語言是 `en`,
     所以沒設定的 host 會看到**英文介面** ( 先前是中文 );要中文就給 `data.lang: 'zh'`,
     或 `block.i18n.changeLanguage('zh-TW')`。自動修正送給 agent 的訊息也跟著介面語言
 - tweaks:
   - `prompt.compose(purpose, block, preset, lang)`、`prompt.lang(name)`;英文版另外匯出 `PRESETS_EN` 等
   - turn-context.js 的各函式多一個 `lang` 參數 ( 最後一個 ),compact 的 opt 多 `lang`
   - `test/lang.mjs`:en 的 prompt / 執行環境說明沒有中文、預設等於 zh、打錯字在掛載時丟錯、介面字串的取用順序
   - `test/block-i18n.mjs`:以 playwright + 真的 block 驗 extend 覆寫、data.strings / data.lang、換語言
     ( 沒有 chromium 就略過 )
   - sandbox 渲染失敗的訊息改為跳脫後顯示


## v0.7.0

 - features:
   - 對話的保存:`rt.sessions.export(key, {images})` / `rt.sessions.import(key, data)`;
     chat base 的完整紀錄 `transcript()` / `restore(list)` ( 畫面收到 `restore` 事件重畫 )
   - 對話壓縮 ( `client/runtime/compact.js` ):`createRuntime({compact: {at, keep, provider, model}})` /
     `rt.setCompact()`。超過 token 門檻時,在一輪開始前用指定的 ( 便宜的 ) 模型把較舊的部分寫成摘要,
     最近 keep 輪保留原文並拿掉 thinking;經同一個 llm proxy 呼叫。chat 事件 `chat-compacted` -> `info`
   - 一輪中途失敗:可以重試的錯誤 ( 額度 / 點數不足、限流、上游、中止、截斷、網路、5xx ) 保留到最後一個
     完整的步驟,並補一則中斷說明,之後說「繼續」接得上;其他錯誤照舊整輪退回 ( turn-context.js 的 `retainable` )
 - tweaks:
   - provider session 多了 `setHistory`
   - 預設外觀處理 `restore`
   - `test/retain.mjs`、`test/compact.mjs`


## v0.6.1

 - fixes:
   - `marked` / `dompurify` 不再列在 `peerDependencies`:它們是頁面載入的前端函式庫,
     列了只會讓後端的 `npm install` 跟別的套件要的 `marked` 版本衝突 ( 例如 srcbuild 的 marked 4 )


## v0.6.0

 - features:
   - 對話訊息的格式化 ( chat base 的 `render` / `format` / `widget` ):預設把 LLM 的文字當 markdown 轉譯
     - 需要頁面載入 `marked` ( >= 5 ) 與 `DOMPurify`,缺任一個退回純文字;`data.markdown = false` 關閉
     - 安全:原始 html 當文字顯示、整份過 DOMPurify、連結開新分頁
     - 擴充點:```` ```wagent:<name> ```` 的程式碼區塊交給 `widget(name, fn)` 註冊的函式畫 ( 收完整才呼叫 ),
       之後的互動元素 ( 選項、表單、預覽卡 ) 走這裡;沒註冊的照程式碼區塊顯示
     - 預設外觀 ( block/chat/index.html ) 改用 `render`,串流中每個 frame 最多重畫一次
 - fixes:
   - LLM 代理回的 lderror ( 例如額度、點數不足 ) 的 `id` 與 `payload` 帶得到畫面:
     `checkResponse` 保留 `payload`,worker 的 `chat-error` 一併送出,client 重建成 lderror。
     先前跨過 worker 只剩英文 message,畫面無法依代碼組訊息
 - tweaks:
   - `test/lderr.mjs`:`checkResponse` 帶 id / payload


## v0.5.0

 - features:
   - LLM 呼叫的進度事件 —— 長的輸出 ( 例如整份 HTML 寫在 tool 參數裡 ) 不再只看得到「執行中」
     - provider ( anthropic / openai ) 逐段回報 `phase` ( `waiting` / `thinking` / `text` / `tool` / `done` / `error` )、
       tool 名稱與參數開頭的 `path`、`outChars` / `outTokensEst` ( 估計 )、`inTokens` ( 先估, 收到 usage 後換實際值 )、
       `startedAt`、`model`、`provider`;`done` 附 API 回報的 usage
     - 節流:最多約每 250ms 一則,phase 改變時立即送;進度不進對話歷史
     - worker -> `chat-progress` -> `transport.send(text, {onProgress})` -> chat block 的 `progress` 事件 ( 多帶本輪累計 `turn` )
     - chat 預設外觀:執行中顯示一行狀態 ( 模型 · 正在做什麼 · ↑ 送出 · ↓ 輸出 · 經過時間 · 本輪累計 ),每秒更新
 - tweaks:
   - provider 在只給 `onProgress` ( 沒有 `onDelta` ) 時也走 streaming
   - `test/progress.mjs`:以假的 SSE 串流驗 phase 轉換、tool 名稱、done / error、節流


## v0.4.0

 - 行為改變 ( 歷史語意 ):
   - 對話歷史 append-only —— 送出過的訊息一律不改。改舊訊息會讓 prompt cache 從那裡全部失效,
     而且現行 Claude ( Opus 5.5 / Fable 5.1 / Sonnet 5.5 ) 的 thinking block 綁著前綴,改了就作廢 ( 新帳號 400 )
     - `context()` 每輪照附,舊的不再換成佔位;文字改成「描述附上當時的狀況,以最新一份為準」
     - 圖不再逐張換成 `[earlier image omitted]`。超過 `createRuntime({maxImages})` ( 預設 20 ) 時一次重建:
       只留最新一張、anthropic 同時丟掉所有 thinking block,之後又是 append-only
     - 移除 `turn-context.js` 的 `pruneContext`
 - features:
   - anthropic:top-level 自動快取 ( `cache_control: {type: 'ephemeral'}` ),每一步都讀得到上一步的整段前綴
     ( 先前只有 system 有快取點 )
   - host tool 可逐個設逾時:`registerHost({tools: [{name, description, parameters, timeout}]})` ( ms ),
     `registerHost({timeout})` 管 snapshot 與沒設的,底是 20 秒。`timeout` 不會送給 LLM
   - 逾時訊息講明 host 可能還在做、別盲目重試 ( 避免慢的 tool 被一再重跑 )
   - `createRuntime({maxImages})`
 - fixes:
   - anthropic:被截斷的 tool input 不再在 tool_use block 上多掛 `bad` 欄位 ( 原樣送回會 400 )
 - tweaks:
   - host 呼叫的逾時與配對拆到 `client/runtime/host-call.js` ( 可在 node 測 )

## v0.3.1

 - features:
   - 每個掛載點自己的模型設定 —— `require('@plotdb/wagent')({provider, model, models})`,env 退為 fallback
     - `models` 是該掛載點的白名單 ( 取代預設;`false` / `[]` = 不開放該 provider ),預設白名單以 `wagent.models` 匯出供擴充
     - 預設 model ( 含 env 設的 ) 一律放行 —— `ANTHROPIC_MODEL` 設成白名單沒有的新模型不再全部失敗
     - proxy:body 沒帶 model 就填預設;關掉的 provider 回 404
     - `GET /provider` 多回 `providers: {<name>: {model, models}}` ( 只列有 key 的 ),`provider` / `model` 不變
   - 對話中切換模型:`rt.listModels()` / `rt.getModel()` / `rt.setModel({provider, model})` / `rt.onModelChange(fn)`
     - 下一輪生效,不清對話;同 provider 直接沿用歷史,跨 provider ( anthropic ↔ openai ) 轉換對話紀錄後重建 session
     - chat block 的 `data.models` ( 傳 runtime ):header 的 provider 文字換成模型選單;sample 皆已接上
   - 預設白名單加入 Claude 5 家族 ( `claude-opus-5-5`、`claude-opus-5`、`claude-sonnet-5`、`claude-fable-5-1`、
     `claude-fable-5`、`claude-haiku-4-5-20251001`、`claude-opus-4-6` ),舊的保留
 - fixes:
   - haiku 4.5 與更早的 Claude 不支援 adaptive thinking,不再對它們送 `thinking` ( 先前會 400 )
   - worker 取 `/provider` 時也帶 `headers`

## v0.3.0

 - packaging:
   - repo 根目錄就是 `@plotdb/wagent`,不再是 monorepo ( `packages/` 拿掉 )
     - `api/`:後端 ( 原 `packages/wagent/api` ),`require('@plotdb/wagent')`
     - `client/`:前端 runtime 與 block ( 原 `packages/wagent/web` ),fedep 用 `{name: '@plotdb/wagent', dir: 'client'}`
     - `headless/`:原 `@plotdb/wagent-headless`,改為 `require('@plotdb/wagent/headless')`,`playwright` 為 optional peer
   - demo 用的套件移到 devDependencies,執行期相依只剩 `express`;前端相依改列 peerDependencies,
     除了 `@plotdb/esh` 都是 optional ( 只用 runtime、不用 chat / sandbox block 的頁面不需要 )
   - 移除 `postinstall: fedep` ( 會在每個安裝 wagent 的專案裡執行 ),demo 改用 `npm run setup`
   - 以 `npm run release` ( `fedep publish -g --skip-dist` ) 發布到 github release branch
 - features:
   - `preset` 選項 — `require('@plotdb/wagent')({preset})`,決定 system prompt 的基底與 `snapshot` tool 的樣子
     - `block` (預設):原本的行為,prompt 一字不差
     - `plain`:不編輯 block 的應用 —— 不帶 block 格式與新增 / 編輯模式,snapshot 只剩 `image`
     - 只在 api 決定一次:`GET /prompt` 回 `{system, preset}`,worker 以 `toolsFor(preset)` 取 tool;
       preset 打錯字在掛載時就丟錯
   - 以下為 master 自 0802-agent 搬出後、尚未進版的改動 (舊歷史與 v0.2.0 在 `dev/legacy/hosting`):
   - block 可引入 workspace 裡的其他 block (ns `local`)
   - 出錯自動修的開關;agent 執行中可插話 (queue)
   - sandbox 第四個窗口 `adapt` —— 資料以 block 自己的 interface 餵進去
   - `createRuntime({headers})` 與 `rt.setHeaders()` —— 嵌進有 CSRF / auth 的站台
   - 儲存層隔離 (esh 0.5.1 的 mounts path);workspace 位置可設定
   - 一輪之內的步數上限 (`maxSteps` / `softSteps`)
   - proxy 記帳 (`opt.usage`) 與額度守門 (`opt.budget`):計價改用 byte,送出前擋掉、中途超額中止上游
   - samples:single-block / multiple-blocks / dataviz
 - fixes:
   - 截斷的回應不再靜靜改壞檔案
   - fix-offer 節流,同一個渲染錯誤不再堆出一疊卡片
   - 檔案樹的過期渲染 race
 - tweaks:
   - sandbox 的 settle 也管 SVG 與純 DOM 的 block
   - 升級 esh 0.5.0 / 0.5.1
   - server port 交給 OS 挑,`npm start` 順手開瀏覽器 (`NO_OPEN=1` 可關)
