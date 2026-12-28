# @plotdb/wagent

An **agent-compatible editing host**: the agent works in a browser-local workspace
and — this is the part that matters — can see what it renders.

The package ( what `files` ships ):

    api/          backend: express router — llm proxy + system prompt   require('@plotdb/wagent')
    client/       browser: runtime ( agent worker, shell ) + chat / sandbox blocks
    headless/     renderer for when no user's browser is present        require('@plotdb/wagent/headless')

The rest of the repo is the demo site and its samples:

    server.js                    demo server
    web/src/pug/single-block     sample: one block at /index.html
    web/src/pug/multiple-blocks  sample: blocks/<name>/, with a read-only file tree
    web/src/pug/dataviz          sample page for the application in sample/dataviz
    sample/dataviz               an application with a domain — data flows to the block as a value
    lib/                         demo accounts / usage ( an application concern, not wagent's )
    context/project/host.md      the design record — read this first

## Use it

    npm install github:plotdb/wagent#semver:^0.4.0

Backend - mount the router wherever you like:

    app.use('/api/agent', require('@plotdb/wagent')({preset: 'plain', purpose: '...'}));

options: `purpose` ( domain prompt ), `preset` ( `block` default / `plain` ), `lang` ( `zh` default / `en`,
see Language below ), `log`,
`provider`, `model`, `models`, `endpoints`, `toolParams`, `rate`, `usage`, `budget`, `tune` - see `api/index.js`.
LLM keys come from env: `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`. Which model to use is
per mount ( below ); `LLM_PROVIDER`, `ANTHROPIC_MODEL`, `OPENAI_MODEL` are the fallback.

Frontend - `client/` is copied into your static assets, e.g. with fedep:

    "frontendDependencies": {"modules": [
      "@plotdb/esh",
      {"name": "@plotdb/wagent", "dir": "client"}
    ]}

which puts it at `/assets/lib/@plotdb/wagent/main/` - the default the runtime looks
for. Then `import('/assets/lib/@plotdb/wagent/main/runtime/client.js')` and
`createRuntime({api: '/api/agent', ...})`.

fedep only copies what *you* list, so wagent's own frontend dependencies are yours to
list too: `@plotdb/esh` always, `@plotdb/block` ( + proxise / semver / csscope /
rescope ) for the chat / sandbox blocks, `@zumer/snapdom` for sandbox images. They are
declared as `peerDependencies`; all but `@plotdb/esh` are optional, since a page that
only uses the runtime ( no chat / sandbox block ) needs none of them. `marked` +
`dompurify` ( markdown in chat messages, see below ) are loaded by the page and are not
peer dependencies: the backend that installs wagent often pins its own `marked` for
unrelated build tools, and a peer range would only make that install fail.

## Language

What the model sees ( system prompt, runtime notes ) and the proxy's errors can be in Chinese
( `zh`, the default — unchanged from 0.7 ) or English ( `en` ). Set it once on the mount; the runtime
follows it. The chat / sandbox UI is localized separately, with block i18n ( below ):

    app.use('/api/agent', require('@plotdb/wagent')({lang: 'en', purpose: '...'}));

 - backend: the system prompt ( both presets ) and the quota errors the proxy returns. An unknown
   value throws at mount time, like `preset`. `purpose` is yours and is passed through as is —
   write it in the language you want. `GET <mount>/provider` and `GET <mount>/prompt` report `lang`.
 - runtime: `createRuntime({lang})` is optional; without it the runtime asks the mount
   ( `GET <mount>/provider` ) and falls back to `zh`. It sets the language of the notes the runtime
   adds for the model ( per-turn context, step limit, truncation, interruption, the compaction
   summary header ) and is exposed as `rt.lang`. The system prompt always comes from the mount.
 - chat / sandbox blocks: their UI strings use **@plotdb/block's own i18n** ( below ), not the mount's
   `lang` — the page decides the UI language the same way it does for its other blocks.

### Block UI strings

The chat and sandbox blocks keep their strings as `pkg.i18n` resources ( `en`, `zh`, `zh-TW` ) with
semantic keys. Static markup uses `t="key"` / `t-placeholder="key"`, which @plotdb/block translates when
the DOM is created ( and again on `languageChanged` if the host attaches with `autoTransform: 'i18n'`;
the blocks also listen to `languageChanged` themselves for their static strings ). A string is looked up in this order:

 1. `data.strings[key]` - a string ( same placeholders ), or `function(params)` returning one
 2. `data.lang` - if given, wagent's built-in resource for that language is used directly
    ( `zh-TW` -> `zh-TW`, `zh-HK` -> `zh`, unknown -> `en` ). Block i18n is bypassed, so `extend`
    overrides do **not** apply in this mode.
 3. block i18n - the instance's `t()`: `[<derived block>:key, ...extended blocks:key, key]` in
    `block.i18n`'s current language ( the default module starts at `en`; switch with
    `block.i18n.changeLanguage('zh-TW')` or `block.i18n.use(i18next)` ).
 4. not found ( the lookup returns the key itself ) -> the built-in `en` string.

To override strings the block way, extend the block and give your own resources; keys you leave out
fall through to wagent's:

    <div><script type="@plotdb/block">
    module.exports = {
      pkg: {
        name: 'my-chat', version: 'main',
        extend: {name: '@plotdb/wagent', path: 'block/chat/index.html'},
        i18n: {en: {send: 'Go', greetEdit: 'Working on {name}.'}, 'zh-TW': {send: '送'}}
      },
      init: function() {}
    };
    </script></div>

The default i18n module does no interpolation, so dynamic strings carry `{placeholders}` that wagent
fills in itself — an override must use the same names. A custom view built on `chat/base.html` or
`sandbox/base.html` gets the same order with `base.translator(myResources)` -> `tr(key, params)`;
`base.tr(key, params)` ( chat ) reads chat-base's own strings.

chat, view ( `client/block/chat/index.html` ):

| key | en | placeholders |
|---|---|---|
| `autoFixLabel` / `autoFixTitle` | Auto-fix errors / tooltip | |
| `autoFixOn` / `autoFixOff` | message when toggled | |
| `modelTitle` | model menu tooltip | |
| `placeholder` | input placeholder | |
| `send` / `sendQueued` | Send / Queue | |
| `queuedTitle` | tooltip on a queued message | |
| `thinking` / `working` | Thinking… / Working… | |
| `noReply` | (no reply) | |
| `error` | Error: … | `{message}` |
| `verb.write_file` `verb.edit_file` `verb.read_file` `verb.run_shell` `verb.snapshot` | tool-line and status-line verbs | |
| `toolFailed` | tool line error when there is no message | |
| `phaseWaiting` `phaseThinking` `phaseText` `phaseError` `phaseBetween` | status-line phases | |
| `tokens` | tokens | |
| `turn` | this turn … | `{time}` `{calls}` `{out}` |
| `fixLimit` / `fixFailed` | fix offer text | `{message}` |
| `fixButton` / `fixSent` / `fixSentNote` | fix offer button and note | |
| `newTitle` | New block | |
| `greetEdit` / `greetNew` / `greetChat` | first message ( `greetChat` when there is no sandbox: a plain chat ) | `{name}` ( greetEdit ) |
| `noKey` | No API key configured (.env) | |
| `modelNext` / `modelFailed` | model switch messages | `{provider}` `{model}` / `{message}` |

chat, base ( `client/block/chat/base.html` ) - `fixRequest` is sent **to the agent**:

| key | placeholders |
|---|---|
| `noTransport` | |
| `compacted` / `compactFailed` | `{error}` ( compactFailed ) |
| `fixRequest` | `{name}` `{message}` |
| `fixGaveUp` | |
| `fixTrying` | `{n}` `{max}` |

sandbox ( `client/block/sandbox/index.html` ): `choose`, `refresh`, `empty`, `failed` ( `{message}` ).

`data.strings` keys are flat ( `'verb.write_file'` ). The snapshot report the agent reads is English
regardless.

## Theming

The default chat view ( `client/block/chat/index.html` ) and sandbox view take their colours, radii and
font sizes from CSS custom properties. Set them on any ancestor of the block — custom properties inherit
through the DOM, so csscope's scoping doesn't get in the way:

    .my-chat-panel { --wagent-accent: #ff5a5f; --wagent-radius: 999px; --wagent-font-size: 14px; }

With none set, the look is exactly that of 0.8.0 ( `test/theme.mjs` compares computed styles ). Some
variables are used in several places with different defaults ( e.g. `--wagent-muted` ); setting one makes
them all the same value.

| variable | used for | default |
|---|---|---|
| `--wagent-accent` | send button, user bubble, links, status dot, queued text | `#2b6cb0` |
| `--wagent-accent-text` | text on accent ( send button, user bubble ) | `#fff` |
| `--wagent-accent-disabled` | disabled send button | `#aaa` |
| `--wagent-bg-user` / `--wagent-text-user` | user bubble ( override the accent just there ) | accent / accent-text |
| `--wagent-bg-assistant` / `--wagent-text` | assistant bubble | `#f0f0ec` / `#222` |
| `--wagent-bg-error` / `--wagent-error` | error and fix-offer bubbles, error dot | `#fdecea` / `#b3261e` |
| `--wagent-radius` | send button, textarea, sandbox select / button | `6px` |
| `--wagent-radius-bubble` | message bubbles | `10px` |
| `--wagent-font-size` | messages, textarea / send button | `13.5px` / `14px` |
| `--wagent-mono` | event lines, status line, inline code | `Menlo, monospace` |
| `--wagent-muted` | secondary text: auto-fix label, provider, events, status line, sandbox empty note | `#888` / `#999` / `#777` |
| `--wagent-border` | header / input / status separators, sandbox stage border | `#eee` / `#f3f3f3` / `#e2e2de` |
| `--wagent-input-border` | textarea, model menu, sandbox select / button | `#ccc` / `#ddd` |
| `--wagent-bg` | model menu, sandbox select / button / stage | `#fff` |
| `--wagent-bg-panel` | the chat panel itself | transparent |
| `--wagent-tool` | tool lines | `--wagent-muted` |
| `--wagent-ok` | ✓ on finished tool lines ( failed ones use `--wagent-error` ) | tool colour |

The `rc-*` class names are internal and may change. For your own rules, give the block a class of
yours with `data.className` ( chat and sandbox ) and style from there.

### Which controls the chat shows

`data.ui` turns parts of the chat header off ( all `true` by default ):

    data: {ui: {title: true, autoFix: false, model: false, provider: false}, className: 'my-chat'}

 - `title` - the block name / "New block"
 - `autoFix` - the auto-fix checkbox. Only the control is hidden: auto-fix still follows `data.autoFix`
 - `model` - the model menu ( shown when `data.models` is given )
 - `provider` - the provider / model text ( or the "no API key" note )

Hidden means the `hidden` attribute, set by the block. With all four off, the header is hidden too.

`ui.scroll` is how the log follows new content: `'bottom'` ( default ) scrolls to the end;
`'pin'` puts the message you just sent at the top and lets the reply grow below it without
moving the view ( `padding-bottom` makes room while the log is short ). Scrolling yourself with
the wheel or touch releases it until the next message.

`ui.toolGroup: true` folds a run of tool calls into one message: "Using tools ···" with the
current call while they run, then "✓ Used n tools" ( red when one failed ); open it for the
one-line-per-tool list. Text from the agent, your next message or the end of the turn closes it.
Off by default ( one line per tool ). Strings: `toolsRunning`, `toolsDone`, `toolsFailed`.

`ui.thinking: 'collapsed'` shows the model's reasoning ( when the model streams it ) as one
folded message per stretch: "Thinking…" while it runs, then "Thought for n s"; open it for the
text. Off by default ( `false` ). Strings: `thought`, `thoughtDone` ( the label for restored ones ).

The model menu: `data.modelGroup` groups the options - `'provider'` ( default ), `'family'`
( `claude-opus-5-5` → Claude Opus, `gpt-6.2-sol` → GPT-6 ), or `function({provider, model})`
returning a group label ( `''` for none ). `data.modelList` shows only some models, in that
order ( `['gpt-6-luna', 'anthropic/claude-sonnet-5']` ), or is `function(list) -> list`.
`data.rememberModel: true` ( or a key name; default key `wagent-model` ) keeps the choice in
localStorage and switches back to it on the next load if the backend still allows it.

Tool calls show as one line each - spinner while running, then ✓ or ✗ - with the verb and a
hint ( path / command ); click to see the input as JSON and, for a failure, the error. Enter
while an input method is composing ( Chinese, Japanese ... ) picks the candidate and does not send.

The view's interface is the base's, except `send(text)` also draws your message like typing
it would ( `{auto: true}` doesn't ). Base events include `tool` ( the raw start / end event )
and `tool-entry` ( the transcript entry, once at start with `ok: null` and again when it ends,
the same object ) - for drawing tool lines yourself. `on(ev, fn)` / `off(ev, fn)`.

### A chat panel without @plotdb/block

A page that doesn't use `@plotdb/block` can still have the chat block, in one call:

    const W = await import('/assets/lib/@plotdb/wagent/main/runtime/client.js');
    const rt = await W.createRuntime({api: '/api/agent'});
    const panel = await W.createChatPanel(document.getElementById('chat'), {
      rt, session: 'studio', history,                 // anything else goes to the chat block's data
      lang: 'zh', ui: {scroll: 'pin'}, modelGroup: 'family', rememberModel: true,
      historyPanel: {root: document.getElementById('list'), ui: {folders: false}}   // optional
    });
    panel.send('hi');  panel.busy();  panel.on('reply', fn);  panel.off('reply', fn);
    panel.chat;  panel.history;  await panel.destroy();

It loads `proxise`, `@plotdb/semver`, `@plotdb/csscope`, `@plotdb/rescope` and `@plotdb/block`
from `{lib}/<name>/main/index.min.js` ( `lib` defaults to `/assets/lib`, where fedep puts
them - so list them in your `frontendDependencies` ) unless the page already has them, and
the blocks from `{lib}/@plotdb/wagent/main/block/`. `marked` and `DOMPurify` come from cdnjs
unless the page has them; `markdown: {marked, purify}` gives other URLs, `markdown: false`
shows plain text. `historyPanel` adds a history block ( `root` plus its data; needs `history` ).

The panel fills its root ( `height: 100%` ) and only the message log scrolls. Inside a flex
or grid layout give the root `min-height: 0`, or it grows with its content. Theme it with the
variables above. `/panel/` in this repo is a sample page.

## Chat message formatting

The chat base block renders the model's text as markdown by default. A view layer calls

    base.render(el, text, {final})   // draw text into el; call again while streaming, final = complete
    base.format(text)                // just the sanitized html string
    base.widget(name, fn)            // register an interactive element ( below )

It needs `window.marked` ( >= 5, for the `Marked` class ) and `window.DOMPurify` on the
page; without either it falls back to plain text rather than render unsanitized html.
`data.markdown = false` turns markdown off. Model output is treated as untrusted: raw html
is shown as text, everything goes through DOMPurify, links open in a new tab.

Extension point for interactive elements - the model writes a fenced block

    ```wagent:<name>
    <spec, e.g. JSON>
    ```

which becomes a placeholder handed to `fn(spec, {el, send, name})` registered with
`base.widget(name, fn)`, once the message is complete. Unregistered names show as a code
block. Describe the widget's format in your prompt so the model knows when to use it.

## Saving conversations

The agent's conversation lives in the worker's memory. To keep it across page loads
( or devices, or years ), the host saves it after each turn and imports it next time:

    rt.sessions.export(key, {images: 1})   // what the model sees: {v, provider, model, format, history}
                                           // images: keep only the newest n screenshots in the copy
    rt.sessions.import(key, data)          // use it from the next turn on ( converted if the provider differs )
    base.transcript()                      // chat base: the full log for people to read ( never compacted )
    base.restore(list)                     // put it back; views redraw on the 'restore' event

`key` is the chat session ( `data.session` of the chat block ) - give the chat block a stable
one, or the session id is random per page load. Storage is the host's business.

### Conversation history

A ChatGPT-like list of past conversations - new chat, open an old one and carry on, delete.
wagent defines the record and the store interface; where records live is up to the host.

    import {createHistory, httpStore} from '.../runtime/client.js';
    const history = createHistory(rt, {
      store: httpStore({url: '/api/agent/chats', headers: () => ({'x-csrf': token})}),
      images: 1,                                       // screenshots kept in the saved session
      title: {provider: 'openai', model: 'gpt-6-luna'} // optional: let a cheap model name it
    });
    // a history panel ( its own block ): new chat, search, pinned / folders, open and per-item actions
    create({name: '@plotdb/wagent', path: 'block/history/index.html'}, sideRoot, {history});
    // chat block: pass the same object. Its default view also gets "History ▾" and "+ New chat" in the
    // header - turn them off one by one with ui: {history: false, newChat: false}
    create({name: '@plotdb/wagent', path: 'block/chat/index.html'}, root, {transport: rt.transport, models: rt, history, session: 'studio'});
    // or any button of your own: history.new()

A record is saved after every turn ( one record per conversation ):

    {v: 1, id, title, created, updated, provider, model, turns,
     session,      // rt.sessions.export() - what the model sees
     transcript,   // what people read: [{role: 'user' | 'assistant' | 'tool' | 'error' | 'info', at, ...}]
                   //   tool entries: {tool, path, input ( long strings clipped ), ok, error ( message )}
     meta,         // the host's own, saved as is ( history.meta({...}) )
     pinned, folder, forkOf}   // optional: set by update / fork

ids are `[A-Za-z0-9_-]{1,64}` ( generated ones look like `c_mxaj4u6p_394qk9` ). The title
defaults to the first message; with `title` set a model is asked once after the first turn.

A store is `{list({limit}), load(id), save(id, record), remove(id)}`, all returning promises;
`list` returns summaries ( the record without `session` / `transcript` ), newest `updated`
first. Built in: `indexedDBStore({name})` ( the default ), `memoryStore()`, and `httpStore({url,
headers})`, which expects

    GET    {url}?limit=N   -> [summary, ...]
    GET    {url}/{id}      -> record, or 404
    PUT    {url}/{id}      <- record
    DELETE {url}/{id}

`history.list({limit}) / open(id) / new() / remove(id) / current() / meta(obj)`,
`update(id, {title, pinned, folder, meta})` ( does not touch `updated` ), `rename(id, title)`,
`fork(id, {title | suffix})` ( a copy with a new id, not opened ); events `saved`, `list`,
`current`, `error`, `folder`. Switching is refused while a turn is running.

Folders are one level, a plain name on the record. The folders that exist are the saved list
plus any name a record uses, so an empty folder stays:

    history.folders()                        // [{name, locked?, meta?, count}]
    history.addFolder('Work', {locked})      // create ( or change its flags )
    history.lockFolder('Templates')          // users can't rename / delete it or move chats in or out
    history.renameFolder('Work', 'Jobs')     // its records follow; onto an existing name = merge
    history.removeFolder('Jobs')             // records move out; {records: 'delete'} deletes them too

`locked` is for the UI ( the history block honours it ); the API itself does not refuse - it
locks users out, not the host's code. A store keeps the list with optional `folders()` /
`saveFolders(list)` ( without them it lives in memory ), and may add `moveFolder(from, to)` to
move a folder's records in one call ( `to` null = out of any folder ); otherwise the history
loads and saves them one by one. `httpStore({url, folders: true})` ( or a URL ) adds

    GET    {url}/_folders  -> [{name, locked?, meta?}, ...], or 404 ( = none )
    PUT    {url}/_folders  <- the whole list

To rename a folder on your backend in one request, wrap the store:
`Object.assign(httpStore({...}), {moveFolder: (from, to) => fetch(...)})`. The `folder` event
( `{op: 'add' | 'update' | 'rename' | 'remove', name, to?, records?}` ) fires after each change.

The history block ( `block/history/index.html` ) takes `data.history`, and optionally
`actions` - the item menu, in order: built-in `'rename' | 'fork' | 'pin' | 'folder' | 'delete'`
or your own `{name, label, danger, show(item), run(item, {history, open, note})}`; opening ( a
click on the row ) is always there - `folderActions`, the folder menu: built-in `'rename' |
'delete'` or your own `{name, label, danger, show(folder), run(folder, ctx)}` ( locked folders
get no built-ins ) - `ui: {new, search, folders, folderEdit}` ( `folderEdit: false`: users can't
create, rename or delete folders at all ), `limit`, `openFork` ( open the copy after branching,
default true ), `lang` / `strings`. Its interface: `refresh()`,
`on('open' | 'new' | 'action' | 'error', fn)`.

Without the chat block, `createConversation(rt, {session, store, ...})` is the same
conversation layer: `send(text, {attachments})`, `abort()`, events ( `user`, `delta`, `thinking`, `thinking-end`,
`tool`, `reply`, `error`, `aborted`, `busy`, `progress`, `queued`, `restore` ), `on` / `off`, `transcript()`, and with a store the history methods on it.
A turn that only ran tools and wrote no text leaves no empty assistant entry.
Redraw from the list on `restore`. `/history/` in this repo is a sample page.

Long conversations get compacted: `createRuntime({compact: {at, keep, provider, model}})`
( or `rt.setCompact(...)` ) summarises everything but the last `keep` turns with the given
( usually cheap ) model once the history is estimated above `at` tokens, before a turn
starts. That is the only time the prefix changes; thinking blocks in the kept turns are
dropped because they are bound to the old prefix. The chat log is unaffected.

A turn that fails midway keeps the steps already done when the error is retryable
( credits / quota, throttling, upstream, abort, network, 5xx ) and ends with a short
interruption note, so "continue" picks up where it stopped. Other errors ( e.g. 400 )
roll the turn back as before.

## Models

Each mount decides which models its frontend may use, and the default:

    require('@plotdb/wagent')({
      provider: 'anthropic',                    // default provider ( else LLM_PROVIDER, else the first with a key )
      model: 'claude-opus-5-5',                 // default model; or {anthropic: '...', openai: '...'}
                                                // ( else ANTHROPIC_MODEL / OPENAI_MODEL, else built-in )
      models: {                                 // allow-list per provider, replaces the built-in one
        anthropic: ['claude-sonnet-5', 'claude-haiku-4-5'],
        openai: false                           // false or [] = not offered on this mount
      }
    })

 - the default model is always allowed, so setting `ANTHROPIC_MODEL` to a model the
   list doesn't know no longer breaks every call.
 - to extend instead of replace: `models: {anthropic: wagent.models.anthropic.concat(['...'])}`.
 - the proxy rejects ( 400 ) a `model` outside the mount's list, fills the default when
   the body has none, and 404s a provider the mount turned off.
 - with none of these options, behaviour is that of 0.3.0, except for the OpenAI models ( below ).

Built-in OpenAI models ( 0.10.0 ): `gpt-6.2-sol` ( the default ), `gpt-6.1-terra`, `gpt-6-luna`.
`gpt-5` / `gpt-5-mini` ( shut down by OpenAI on 2026-12-11 ) and `gpt-4.1` ( 2027-01-14 ) were
removed; add them to `models` if you still need them before then. In our tests ( editing tasks and
fixing a chart from its snapshot ) all three passed; `gpt-6-luna` cost about 1/15 to 1/20 of sol per
task, so `model: {openai: 'gpt-6-luna'}` is a reasonable choice when cost matters.

### Per-model parameters for tool calls

Some models need extra request parameters before they accept tools. On `/v1/chat/completions`,
`gpt-6.1-terra` and `gpt-6-luna` reason by default and refuse tools together with reasoning ( 400 ),
so the proxy sends `reasoning_effort: 'none'` for them **when the body has tools** ( the agent loop
always does ). Calls without tools go out unchanged and keep the model's reasoning. A field the body
already has is never overwritten.

    require('@plotdb/wagent')({
      toolParams: {openai: {
        'gpt-6-luna': null,                       // don't add anything for this model
        'my-model': {reasoning_effort: 'low'}     // replaces the built-in entry for that model, if any
      }}
    })

It is per model because the same value breaks other models: `gpt-6.2-sol` doesn't accept `'none'`
( nor did `gpt-5` / `gpt-5-mini` ), and `gpt-4.1` rejected `reasoning_effort` altogether.

`toolParams` only applies to chat completions calls ( the parameter names are its own ), not to
models that go through `/v1/responses` ( next section ).

### OpenAI's Responses API

`gpt-6.2-sol` rejects tools on chat completions at every `reasoning_effort` it accepts, so it goes
through `/v1/responses` instead. The mount decides which models do:

    require('@plotdb/wagent')({
      endpoints: {openai: {
        'gpt-6.2-sol': null,                      // back to chat completions
        'gpt-6.1-terra': 'responses'              // this one too ( it then keeps its reasoning )
      }}
    })

Built in: `gpt-6.2-sol` → `responses`. `GET <mount>/provider` reports it as
`providers.openai.endpoints = {'gpt-6.2-sol': 'responses'}` ( only when some allowed model uses
it ), and the runtime builds that kind of request for those models. The proxy serves it at
`<mount>/llm/openai/responses` with the same key, model list, rate limit, usage and budget.

The conversation history keeps the chat completions shape either way: each call is translated to
Responses input items and the answer back to an assistant message. Switching models, converting
to anthropic, compacting and saving conversations work as before. Responses calls use
`store: false`, and the model's encrypted reasoning is kept on the assistant message
( `reasoning: {model, items}` ) and sent back to that same model only, so reasoning carries across
tool steps. It is dropped for chat completions models and when converting to anthropic.

### Single calls without the agent loop

For a one-shot request ( e.g. a JSON answer ) you don't need the runtime: post the provider's own
request body to `<mount>/llm/<provider>`. The proxy adds the key and applies the mount's model list,
rate limit, usage and budget as for any other call:

    fetch('/api/agent/llm/openai', {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({model: 'gpt-6.1-terra', messages: [...],
        response_format: {type: 'json_schema', json_schema: {name: 'answer', strict: true, schema: {...}}}})})

`GET <mount>/provider` - the menu for the frontend. `provider` / `model` are the
defaults ( same fields as 0.3.0 ); `providers` lists only those with a key:

    {provider: 'anthropic', model: 'claude-opus-5-5',
     providers: {anthropic: {model: 'claude-opus-5-5', models: ['claude-opus-5-5', ...]},
                 openai:    {model: 'gpt-6.2-sol', models: [...], endpoints: {'gpt-6.2-sol': 'responses'}}},
     lang: 'zh'}                                // the mount's language ( 0.8.0 )

Switching in the middle of a conversation, from the runtime:

    rt.listModels()                // {current, default, providers}  ( {refresh: true} refetches )
    rt.getModel()                  // {provider, model} the next turn will use
    rt.setModel({provider, model}) // -> {provider, model}; rejects if not on the mount's list
    rt.setModel({model})           //    finds the provider itself
    rt.setModel({provider})        //    that provider's default model
    rt.setModel(null)              //    back to the backend default
    rt.onModelChange(fn)           // fn({provider, model}); returns an unsubscribe

The new model applies from the **next turn** ( a turn already running finishes on
the old one ) and the conversation is kept, for every session:

 - same provider: the history is reused as is. Thinking blocks of another model are
   ignored by the API. Haiku 4.5 and older Claude models don't take adaptive thinking,
   so it is not sent for them.
 - across providers ( anthropic ↔ openai ): the history is converted to the other
   wire format ( `client/runtime/providers/convert.js` ) and the session rebuilt with
   the same system prompt and tools. Tool calls stay paired with their results;
   thinking blocks are dropped; only the latest image is kept ( the prefix is new
   anyway ). Prompt cache starts over, as with any model change.

## Host tools

The application opens windows for the agent with `rt.registerHost(...)` ( design in
`context/project/host.md` ):

    rt.registerHost({
      snapshot: sb.snapshot,                    // required: how the agent sees what it made
      tools: [{name: 'gen_image', description: '...', parameters: {...},
               timeout: 90000}],                // ms, optional; per tool
      run: function(name, args) { ... },        // runs the tools above
      timeout: 30000,                           // ms, optional; snapshot + tools without their own
      brief: '...',                             // static: what this application is
      context: function() { ... }               // dynamic: the state now, fetched every turn
    })

A host call waits `tool.timeout`, else `registerHost({timeout})`, else 20s. `timeout` is
for the runtime only — it is never sent to the LLM. On timeout the agent is told the host
may still be working and that calling again right away will not help — so a slow tool
( image generation ) does not get re-run in a loop. Set the timeout above the tool's
real worst case; a result that arrives after it is dropped.

## Conversation history is append-only

Messages already sent to the provider are never edited — that is what keeps the prompt
cache hitting ( anthropic: the system block plus top-level automatic caching, so each step
reads the whole previous prefix from cache; openai caches prefixes on its own ) and what
current Claude models require of thinking blocks ( editing an earlier turn invalidates
them; new accounts get a 400 ).

 - `context()` is appended with every turn and earlier ones stay; the text says the
   newest one supersedes the rest.
 - images stay in the history ( re-sent from cache each step, ~1-2k tokens each ). Past
   `createRuntime({maxImages})` ( default 20 ) the history is rebuilt **once**: older
   images become `[earlier image omitted]` and thinking blocks are dropped, then it is
   append-only again. That costs one cache miss and the model's earlier reasoning —
   raise the cap if your agent looks at many pictures in one conversation.

## Attachments and reasoning

A user message can carry images and audio:

    conv.send('what is in this picture?', {attachments: [
      'data:image/png;base64,...',                                   // a data URL
      {mediaType: 'audio/wav', data: '<base64>', name: 'q.wav',      // or an object
       preview: 'data:image/png;base64,...'}                         // preview: for the log only
    ]})

The same option works on the chat block's `send(text, o)`, on `rt.transport.send(text, {attachments})`
and while a turn is running ( the queued message takes its attachments with it ). `kind`
( `'image'` / `'audio'` ) comes from the media type unless given. They go in front of the text:
openai `image_url` / `input_audio` ( wav and mp3 ), anthropic `image` blocks; audio the model
can't take ( anthropic, the Responses API, other formats ) becomes a short text placeholder.
Attached images count towards `maxImages` like snapshots do.

The transcript's user entry gets `attachments: [{kind, mediaType, name?, preview | data}]`:
only the `preview` when you gave one ( the full data is already in the model history, which
the conversation history saves too ), otherwise the base64 `data`.

Reasoning text is reported when the model streams it - openai-compatible `reasoning_content`
/ `reasoning` ( Ollama, llama.cpp, DeepSeek ... ), Responses reasoning summaries, anthropic
thinking - as `onThinking(delta)` on the transport and as events on the conversation and the
chat base: `thinking` ( each delta ) and `thinking-end` ( the transcript entry plus `ms`, and on
`createConversation` `tokensEst` ). The transcript records it as `{role: 'thinking', text}`, one
entry per stretch, in order with the text and tool entries. It is never sent back to the
model ( openai-compatible servers reject `reasoning_content` in requests ); anthropic thinking
blocks stay in the model history as before.

## Stopping a turn

    conv.abort()            // createConversation; the chat block's interface has abort() too
    rt.transport.abort()    // or straight on the transport

stops the running turn: the model call in flight is cancelled ( its `fetch` aborted ), tools
not started yet don't run - each gets an "aborted" result so the tool calls stay paired - and
the turn ends with lderror `1047`. That error is retryable, so the finished steps stay in the
conversation followed by a short interruption note, and "continue" picks up from there. A tool
already running ( a host tool, a shell command ) finishes first. Queued messages that weren't
taken yet are dropped: they come back as `dropped` ( their texts ), and the transcript marks
those user entries `dropped: true`.

`abort()` returns `false` when nothing is running. The `send` promise rejects with the 1047
error; the conversation emits `aborted` ( `{dropped}` ), not `error`, and records
`{role: 'info', key: 'aborted'}`. The chat block shows a Stop button while busy ( `ui.stop`,
on by default; strings `stop`, `stopTitle`, `stopped` ).

## Progress events

A long model call ( an Opus reply writing a whole HTML file into a tool argument can run
for minutes ) shows nothing but "running" unless you surface what it is doing. The
runtime reports every LLM call, throttled to about one event per 250ms ( immediately on a
phase change ). They are display-only and never enter the conversation history.

    // chat block ( base or any derived look )
    chat.on('progress', function(p) { ... })
    // or straight from the transport
    rt.transport.send(text, {onProgress: function(p) { ... }})

 - `phase`: `waiting` ( request sent, nothing back yet ) · `thinking` · `text` · `tool`
   ( generating tool arguments ) · `done` · `error`
 - `tool`, `target`: the tool name, and a `path` / `file` argument when found in the
   first few hundred characters of the arguments
 - `outChars`, `outTokensEst` ( estimate: ~4 ASCII chars or 1 CJK char per token ),
   `outTokens` ( actual, on `done` )
 - `inTokens` with `inEstimated`: estimated from the request size until the API reports
   usage ( anthropic `message_start`, openai only at the end ), then the actual total
   including cache, split in `inDetail: {input, cacheRead, cacheWrite}`
 - `provider`, `model`, `step`, `startedAt`, `at`; `usage` and `stopReason` on `done`,
   `error` on `error`
 - `raw: {usage, timings}` on `done` ( and on `error` when some arrived ): the API's own usage
   object and the `timings` a server like llama.cpp ( or your proxy ) puts on the stream, as
   they came - for load / prefill / generation speeds. Missing parts are `null`
 - the chat block adds `turn: {startedAt, calls, outTokens, inTokens}` for the whole turn

Field details are in `client/runtime/progress.js`. Count elapsed time yourself from
`startedAt` — events only arrive while output is streaming. The turn ends with the
chat block's `busy(false)`, not with a progress event.

## Run the sample

    npm install
    npm run setup                             # fedep: copies frontend deps into web/static
    echo "ANTHROPIC_API_KEY=sk-..." > .env    # or OPENAI_API_KEY
    npm start                                 # random port, opens the browser
                                              # PORT=4000 to pin it, NO_OPEN=1 to not open

`setup` is not a `postinstall` on purpose: that would run in every project that
installs wagent. `client/` itself is served straight from the repo by `server.js`.

Three samples. The first two differ **only in topology** — wagent knows neither:

 - `/single-block/` — one block at `/index.html`. The smallest useful setup.
 - `/multiple-blocks/` — `blocks/<name>/index.html`, plus a read-only file tree on the
   left. Click a file to switch what the preview shows; ask the agent for a new block
   and it appears in the tree.

The third one shows the opposite side — an application that *does* have a domain:

 - `/dataviz/` — a spreadsheet is the source of truth. The block gets **values**
   (`opt.data`), never a path; the agent reads the same data as a read-only device file
   (`dev/sheet`) and writes it back through a `write_sheet` tool. Its domain prompt is
   mounted separately at `/api/dataviz`. See `sample/dataviz/README.md`.

## The shape of it

    application    your code. owns the document, decides when to redraw,
                   decides what the agent can see
    wagent / host  the interface framework. knows no domain
      agent loop / shell (esh + OPFS) / sandbox

The backend does three things: forward LLM requests with the key attached, serve the
system prompt, report which provider is configured. The agent loop, the workspace and
every tool run in the browser.

`web/src/pug/single-block/index.ls` is the whole application layer of that sample —
about 130 lines, commented as a walkthrough. Start there, then read
`multiple-blocks/index.ls` for the file tree and the `open_block` host tool.
(`index.pug` is markup only, `index.styl` is styling; both are pulled in with `include`.)

## Release

    npm run release                           # npx fedep publish -g --skip-dist

publishes `files` to the `release` branch and tags it `dist/vX.Y.Z` / `vX.Y.Z`
( the source commit gets `src/vX.Y.Z` ). Bump `version` and `CHANGELOG.md` first.
