# pulse.ui

`pulse.ui` holds the state of a chat window for apps written with Blood UI, on the desktop or in the browser.
You draw the window. `pulse.ui` keeps track of what to draw.

The state is a `ChatState`: plain data with the messages, a status and the tool calls that wait for the user.
A source fills it with what the agent does. Which source you use depends on where the agent runs:

| Where the agent runs | Your app | Source |
|---|---|---|
| In the same desktop app | Desktop | `Line`, with `Line.answer` |
| On a server | Desktop | `Line`, with `Line.follow` |
| On a server | Web page | `Remote`, with `pulse/ui/chat.js` |

The state is the same in all three, so one `draw` function works for all of them.

## Add it to your project

Add these to the `deps` of the [manifest](../../README.md#use-pulse-in-your-project):

```text
Dep { name: "pulse.ui", source: .Git { url: "https://github.com/reecepm/pulse", tag: "v0.1.0", path: "pulse/ui" }, caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio] }
Dep { name: "ui", source: .Blood, allow_ffi: true, allow_callbacks: ["blood_ui_live_relayout_cb"] }
Dep { name: "ui.app", source: .Blood, allow_ffi: true }
```

The last two are for Blood UI on the desktop.

## Try the examples

```sh
blood run desktop.main
sh examples/web/run.sh
```

Without `ANTHROPIC_API_KEY`, both reply from a fixed script, and the window says so. The web example needs
`wasm-ld`. It downloads the browser part of Blood UI once, or copies it from a checkout of Blood that you name
in `BLOOD_SRC`.

[`examples/garden/view.blood`](../../examples/garden/view.blood) is a complete `draw` function, with tool calls,
approvals, a stop button and a retry button. It is a good starting point to copy.

## Draw the state

A `draw` function reads the `ChatState` and builds the window. `Msg` is your own enum of what the user can do:

```blood
fn draw(chat: pulse.ui.ChatState, mut v: ui.View<Msg>) {
    for i in 0..chat.messages.len() {
        for p in chat.messages[i].parts { if p is .Text { text, .. } { v.text("message $i", text, v.style(ui.Style {})) } }
    }
    if chat.busy() { v.button("stop", "Stop", .Stop) } else { v.button("ask", "Ask", .Ask) }
}
```

When the user acts, call the matching function of `ChatState`: `load`, `send`, `approve`, `deny`, `respond`,
`stop` or `retry`. `send`, `approve`, `deny` and `respond` return `false` when they changed nothing.

## Run the agent in the app

The agent runs on a second thread, so the window never waits for it. A `pulse.ui.Line` connects the two.
`serve` runs on the second thread and `show` runs the window:

```blood
fn serve(line: pulse.ui.Line, agent: pulse.Agent<pulse.Anthropic>) needs { http.Client, std.sys.Clock, std.sys.Net, std.tasks.Tasks } {
    let chat = pulse.Chat.new()
    while line.next(mut chat) {
        line.answer(mut chat) { mut c => try pulse.run(agent, mut c, { e => line.tell(e) }, on_call) }
    }
}

fn show(line: pulse.ui.Line) needs { std.sys.Net, ui.WindowHost } {
    let chat = pulse.ui.ChatState.new()
    let r = ui.app.Runner.open<Win, Msg>()
    defer r.close()
    while !r.has_open_error(.Chat) && r.next(
        mut chat,
        { _, mut sh => sh.window(.Chat, "Chat", 600.0, 500.0); sh.fd(line.fd(), .News) },
        { _, chat, mut v => draw(chat, mut v) },
        { mut chat, move msg, _ =>
            if msg is .Ask { let _ = chat.send("Tell me a story.") }
            if msg is .Stop { chat.stop() }
            line.sync(mut chat)
        },
    ) {}
}
```

`on_call` is your tool function. To start both threads, copy `show_remote` from the next section and write
`serve(line, agent)` in place of `line.follow(..)`. `ChatState.stop` and closing the window cancel the run, which closes its connection.

## Run the agent on a server

The server must speak AG-UI, for example with [`pulse.AgUiStream`](../../docs/pages.md). The model's API key stays
on the server.

In a desktop app, keep `show` as it is and use `Line.follow` in place of `serve`:

```blood
fn show_remote() needs { http.Client, std.sys.Clock, std.sys.Net, std.sys.Unix, std.tasks.Tasks, ui.WindowHost } fails { std.sys.IoError } {
    let line = pulse.ui.Line.open()?
    defer line.release()
    scope {
        let other = fork { line.follow(pulse.ui.Remote.new("https://example.com/chat", "thread-1")) }
        show(line)
        line.close()
        other.join_ok()
    }
}
```

In a web page, the Wasm module cannot make requests itself, so `pulse/ui/chat.js` makes them with `fetch`. Load it
before Blood UI's `host.js`, and export these two functions in addition to those that Blood UI needs:

```blood
@export("chat_post")
pub fn chat_post(handle: u64, mut out: [u8]) -> u32 {
    let .Some(s) = std.hot.try_box_take<State>(handle) else { return 0 }
    defer { std.hot.box_put<State>(handle, move s) }
    let room = out.len()
    s.remote.post(mut s.model.chat, mut out[0..room])
}

@export("chat_take")
pub fn chat_take(handle: u64, run: u32, what: u32, data: [u8]) {
    let .Some(s) = std.hot.try_box_take<State>(handle) else { return }
    defer { std.hot.box_put<State>(handle, move s) }
    s.remote.receive(mut s.model.chat, run, what, data)
    s.surface.win.invalidate()
}
```

[`examples/web/page`](../../examples/web/page/main.blood) has the other exports.

## Not supported

- `Line` on Windows, because it wakes the window through a Unix socket pair.
- `Line` on a single thread. `BLOOD_THREADS` must be 2 or more.
- With `Remote`, a server that does not store the chat. The app posts only the user's messages and answers.
- The AG-UI events `CUSTOM`, `STATE_*` and `*_CHUNK`, which are ignored.
- A question from the server that is not about a tool call.
- Editing an earlier message, or approving a call with other arguments.
- One chat in two windows at once. The second window gets a conflict, and its retry loads the chat again.
- Stopping a tool that does not check whether its scope was cancelled. Closing the window waits for it.

Blood UI in the browser draws no arcs, shows no placeholder in a text field and does not pass the Enter key on.
[`examples/web/index.html`](../../examples/web/index.html) adds the placeholder and Enter.
