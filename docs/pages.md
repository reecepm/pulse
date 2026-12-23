# Pages

This page shows how your server can drive a chat interface in a web page or an app. The server runs the agent
and streams the reply to the page. Pulse speaks two protocols for this. Use the one that your page's chat
library expects:

| Protocol | Read what the page posts | Write the response stream | Load a stored chat |
|---|---|---|---|
| UI message stream | `Chat.take_ui` | The `UiStream` that `take_ui` returns | `Chat.ui_messages` |
| [AG-UI](https://docs.ag-ui.com) | `AgUiInput.read`, `Chat.take_ag_ui` | `AgUiStream` | `Chat.ag_ui_messages` |

If the interface is written in Blood too, use [`pulse.ui`](../pulse/ui/README.md), which reads AG-UI and keeps the
state of the chat for you.

## Answer a post

Load the user's chat, add what the page posted, run the agent, and write each event to the response. With the
UI message stream:

```blood
    let page = chat.take_ui(body)?
    write(page.start())
    let reply = pulse.reply(pulse.Agent { model: pulse.anthropic("claude-opus-5-6", key) }, mut chat, { e => write(page.event(e)) })?
    write(page.finish(chat, reply))
```

`write` is your function that sends text to the response. An agent with tools uses `pulse.run` in place of
`pulse.reply`. Store the chat before and after the run, also when it failed.

Send the header `content-type: text/event-stream` and the headers in `UI_STREAM_HEADERS` or
`AG_UI_STREAM_HEADERS`, so that no proxy holds the stream back.

If the run fails, write `page.fail()`. The page shows "Something went wrong.", or the text that you pass, and
learns nothing else about the failure.

When the user then asks for another try, the run goes on from the last tool result that you stored, so those
tools do not run again. If the last run ended well, the last reply is made again from its start.

[`examples/chat`](../examples/chat/main.blood) is a complete server for both protocols. It writes to the
socket itself, because Blood's `http.App` cannot stream a response.

## What a page can change

The chat that you stored is the truth. From a post, Pulse takes only a new message from the user, an approval,
an answer to a question, the result of a tool that runs in the page, or the last message again, which asks for
a new reply. With the UI message stream it also takes an edited message. A page cannot invent what the
model or a tool said.

If the page shows an older state of the chat, taking the post fails with a `BadPost` whose `stale` is `true`,
and the chat does not change. Ask the user to reload. After `Chat.archive` this check is gone, so an old page
can add to a newer chat.

**Pulse has no users or sign-in.** Before you load a chat, check who sent the post and that the chat is
theirs.

## AG-UI differences

- AG-UI carries no token usage and no files that a tool returned.
- A page cannot approve a call with other arguments. Such an answer is refused.
- Pulse ignores `context`, `state` and `forwardedProps`. Your server can read them from the body.
- To let the page offer its own tools, give the agent `input.tools_beside(your_tools)`. The page runs them.

## Show a run again after a reload

A user can reload the page while a run is going. `pulse.EventLog` turns the events of a run into text records
that you can keep in any log. `pulse.EventReader` reads them, also in another process, so the reloaded page
can show the run from its start and follow it to the end.

If the process running the agent crashes, the model writes the unfinished step again, and a page that follows
the run can see it twice.
