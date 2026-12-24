# Agents

A `pulse.Agent` is a model, a system prompt and some limits. A `pulse.Chat` is one conversation. The agent
holds no conversation, so one agent can serve any number of chats.

A run is one call of a function such as `pulse.run`. In each step Pulse sends the chat to the model. If the
reply asks for tools (a tool call), Pulse runs them, adds the results to the chat and takes another step. The
run ends when the model answers without a tool call.

## Tools

One enum lists everything the model may do. Each variant is a tool, and its fields are the arguments. The
model reads the doc comments, and every variant needs one.

```blood
@derive(std.Json, pulse.Tools)
enum Kit {
    /// The weather in a city right now.
    Weather {
        /// The city's English name.
        city: str
    }
    /// Rolls one die.
    RollDie
}
```

The function that runs a call returns `.Ok` with what the model should read, or `.Err` with a `ToolError`. The
model reads both and continues. If the model's arguments do not fit the enum, Pulse tells the model why, and
your code does not run.

```blood
    pulse.run(agent, mut chat, { e =>
        if e is .Text { delta, .. } { std.sys.Stdio.eprintln(delta) }
    }, { call: Kit, _ => match call {
        .Weather { city } => try weather(city)
        .RollDie => .Ok("4")
    } })?
```

A run makes at most `Agent.max_steps` requests (20 by default). If the model still wanted to continue, the
reply has `finish: .ToolCalls`. If the token limit cuts a reply short, none of its tool calls run, because the
last one may be incomplete.

## Attributes

An attribute on a variant changes how its tool runs:

```blood
@derive(std.Json, pulse.Tools)
enum Bank {
    /// The balance of an account.
    @pulse.Tools(early: true)
    Balance { account: str }
    /// Sends money.
    @pulse.Tools(alone: true)
    Pay { to: str, cents: u64 }
}
```

| Attribute | Effect |
|---|---|
| `early` | With `pulse.run_parallel`, the tool starts as soon as its arguments are complete, while the model still writes the rest of its reply |
| `alone` | With `pulse.run_parallel`, the tool never runs at the same time as another call |
| `ends_run` | A successful call ends the run. The model is not asked again |
| `deferred` | The tool is left out of the prompt until the provider's tool search finds it. Anthropic, OpenAI and Gemini have this search. Other providers get the tool from the start |
| `from_hosted_code` | Code that the model runs at Anthropic or OpenAI may call the tool |
| `external` | Your function does not run the tool. Something else does, such as the user's web page. The run stops and waits for the result, which you give with `Chat.respond` |

An `early` tool waits if a call before it in the same reply is not `early`. An `early` call can also run for a
reply that is then dropped, because the connection broke or a fallback model took over. The chat has no record
of that call. Use `early` only for tools that read and change nothing.

## Choose a run function

| Function | Use it when |
|---|---|
| `pulse.reply` | The agent has no tools |
| `pulse.run` | Tools can run one after another |
| `pulse.run_checked` | Some calls need a check or a person's permission |
| `pulse.run_parallel` | The calls of one reply can run at the same time |
| `pulse.run_all` | One thread serves many chats, and the tools are quick |
| `Run.advance` | You want to run your own code between the steps |

Retries, limits and approvals work the same way in all of them.

## Run tools in parallel

```blood
    pulse.run_parallel(agent, mut chat, { _ => () }, |call: Kit, _: pulse.ToolCall| -> Result<str, pulse.ToolError> { match call {
        .Weather { city } => try weather(city)
        .RollDie => .Ok("4")
    } })?
```

This is a separate function, not a setting, because Blood checks at compile time what may move to another
thread. The tool function may read files, make HTTP requests and wait. It cannot change a variable of the
surrounding function. The results go back to the model in the order of the calls.

It needs `std.tasks.Tasks`. See [Transport](transport.md).

## Run many chats on one thread

```blood
    pulse.run_all(pulse.Agent { model: pulse.anthropic("claude-opus-5-6", key) }, mut chats, 256, { _, _ => () }, { _: u64, call: Kit, _ => match call {
        .Weather { city } => try weather(city)
        .RollDie => .Ok("4")
    } })?
```

The number `256` is the most requests open at once. The functions get the index of the chat as their first
argument. Each chat gets its own result, and a failure ends only that chat. A slow tool delays all of them.
This function needs `pulse.Wire`, described in [Transport](transport.md).

## Ask a person for permission

`pulse.run_checked` takes one more function, the check. Before any call of a reply runs, the check says for
each call: `.Go` to run it, `.Deny` to refuse it, or `.Ask` to let a person decide.

```blood
    pulse.run_checked(agent, mut chat, { _ => () }, { (call: Bank) -> pulse.Verdict => match call {
        .Pay { to, cents } if cents > 5000 => .Ask { why: "Send ${cents / 100} euros to $to?" }
        _ => .Go
    } }, { (call: Bank, made: pulse.ToolCall) -> Result<str, pulse.ToolError> => match call {
        .Balance { .. } => .Ok("812.40")
        .Pay { to, .. } => .Ok("Paid $to under the key ${made.key}.")
    } })?
```

If one call has to wait for a person, none of the calls of that reply run yet, and the run ends with
`finish: .Waiting`. Then:

1. Store the chat.
2. Show the person each entry of `Chat.asking()`. An entry has an `id` and the text `why`.
   Characters that steer a terminal or hide other text are shown in it as codes, such as `<U+001B>`.
3. Answer each one with `Chat.approve(id)`, `Chat.approve_as(id, input)` to approve with other arguments, or
   `Chat.deny(id, why)`.
4. Call `pulse.run_checked` again on the same chat.

Days and a restart can pass between these steps. An approval counts for one call with one input, so a late
click on an old button cannot approve something else: it fails with `NotWaiting`.

The id of an entry is a `pulse.HoldId`, so that you cannot mix it up with the id of a call. If the id comes
back as text, for example from a web page, write `pulse.HoldId { text: id }`.

The check does not see tools marked `external`, because your program does not run them.

The check runs again before the call does, so it can still deny an approved call. If the person agreed to
something besides the input, such as the account that pays, put it in `.Ask { terms }`. When the terms change,
the person is asked again. A web page gets only `why`, so name the terms there too.

If your program prints what a model or a tool wrote on a terminal, pass it through `pulse.printable` first.

`pulse.run_checked` runs calls one after another. For approvals and parallel tools together, write your own
loop with `Chat.review` and `Run.answer_together`.

## Let a tool ask a question

A tool can ask the user something by failing with `pulse.ask("Which account?")`. The run stops in the same
way, and you pass the answer to `Chat.respond(id, answer)`. When you run the chat again, the tool **starts
again from the beginning** and finds the answer in `ToolCall.answers`. So ask before you change anything.

## Write your own loop

To run code between the steps, such as to count cost or shorten the chat, call `Run.advance` yourself. It
returns when there are tool calls to answer or the run is over. Pulse has no hooks or callbacks for this: the
code goes in your loop.

```blood
    let run = pulse.Run.new<Kit>()
    loop {
        if chat.tokens() > 150000 { let _ = chat.compact(pulse.Limits { max_tokens: 150000 }, pulse.anthropic("claude-haiku-5-5", key))? }
        match run.advance(agent, mut chat, { _ => () })? {
            .Over(reply) => break reply
            .Calls(calls) => for call in calls {
                run.answer(mut chat, call, { _ => () }, { call: Kit, _ => match call {
                    .Weather { city } => try weather(city)
                    .RollDie => .Ok("4")
                } })
            }
        }
    }
```

`Chat.review` adds a permission check to such a loop. [`examples/harness`](../examples/harness/main.blood)
uses it.

## Save and resume

After every step the chat is complete and can be stored. If its last message has tool calls without results,
the next run starts with those calls. So to resume, to retry, or to continue after an approval, run the same
chat again:

```blood
fn resume(key: str, file: str) -> pulse.Reply needs { http.Client, std.sys.Clock, std.sys.Fs } fails { pulse.Failure, std.sys.IoError, std.json.Bad, std.Malformed } {
    let chat = std.json.decode<pulse.Chat>(std.sys.Fs.read_text(file)?)?
    let went = try pay_with_care(key, mut chat)
    std.sys.Fs.write(file, std.bytes.of_str(std.json.encode(chat)))?
    went?
}
```

**Store the chat after a failure too.** The calls that ran before the failure are in it. Here `try` keeps the
result until the chat is written. With `?` in its place, a failure would skip the write, and the next start
would run those calls again.

If the model has already finished, the run returns its last reply and sends nothing. A reply that the model
refused to give is not kept in the chat, so running that chat again asks again.

**Pulse trusts a stored chat.** Whoever can change it can approve a call or make up what the model said. Keep
it where only your program can write.

A process can stop after a tool ran and before you stored the chat. That call then runs a second time.
`ToolCall.key` is the same both times, so give it to services such as payments to detect the repeat. Create
such a chat with `Chat.named(id)` and a unique id, so that keys differ between chats.

If the user sends a new message while a call waits, `Chat.user` marks that call as not run.

## Shorten long chats

A model accepts only so much text. `Chat.compact` shrinks what the model reads once the chat is larger than
`Limits.max_tokens`. It first leaves out old tool results. If that is not enough, a model that you pass in
writes a summary of the older messages. Call it between steps. It cannot shorten the newest message: if that
one alone is too large, the chat stays as it is.

The chat still keeps every message. `Chat.archive` takes the summarised ones out and returns them, for you to
store elsewhere.

## Errors and retries

A failed run returns a `pulse.Failure`: a `kind`, a `message` for people, the HTTP `status`, the provider's
error `code`, `retry_after_ms`, and the `usage` of the run up to then. The `message` can hold text from the
provider, so treat it like any text from outside when you show it in a page.

| Kind | Meaning |
|---|---|
| `Auth` | The key is missing, wrong or not allowed to do this |
| `Rejected` | The provider will not accept this request, or the account cannot pay |
| `RateLimited` | Too many requests |
| `Server` | The provider failed or is overloaded |
| `Network` | The connection failed, timed out or ended before the reply was complete, or the reply could not be read |
| `Output` | The model refused, ran out of room, or did not fit your type |
| `Cancelled` | The run was cancelled |

```blood
    match f.kind {
        .Auth => "Check the API key."
        .RateLimited => "Busy. Try again in ${(f.retry_after_ms ?? 60000) / 1000} s."
        _ => f.message.clone()
    }
```

Pulse retries a failed step twice (`Agent.max_retries`). It waits half a second, then twice as long, with
some randomness. If the provider says how long to wait, Pulse waits that long. If that is more than a minute,
the run fails at once and `retry_after_ms` holds the time.

Pulse does not retry once your program has received part of a reply, or when a retry cannot help. A reply that
arrived and cannot be read is not asked for again, because you would pay for it twice. An account without
credit gets the same status 429 as a busy server, so Pulse also reads the provider's error code.

A reply that the provider did not mark as finished is a failure. You never get half an answer as if it were
whole.

## Time limits and cancellation

To limit a whole run, wrap it in `with_timeout`, which needs `std.tasks.Tasks`. The connection closes when the
time is up:

```blood
    try { with_timeout(std.time.seconds(30)) { hello(key)? } }
```

Without this a run has no total limit. By default a model may be silent for ten minutes before its first byte
and for five minutes between bytes. Change this with `Agent.timeout`. Cancelling the surrounding `std.tasks`
scope also stops a run.

A stopped run fails with `.Cancelled`. The chat keeps the finished steps, and `Chat.stopped` holds the text that the
model had written so far. What happens to that text depends on what you do next:

- `Chat.user` puts it into the history, with a note that tells the model not to go on with the stopped reply unless
  the user asks for that.
- Another run without a new message drops it and makes the reply again.

`Chat.stopped` is part of the chat, so store the chat after a stop too. A server may load the chat for a new message
before the stopped run has stored it. Then set `Chat.stopped` to `.Some([])` yourself, as
[`examples/web`](../examples/web/main.blood) does.

## Cost

`Usage` counts input, cached input, output and reasoning tokens in the same way for every provider.
`Reply.wasted` holds the tokens of failed tries, which the provider also bills.

```blood
    reply.usage.plus(reply.wasted).cost(pulse.Price { input: 4.0, cache_read: 0.2, cache_write: 5.0, output: 20.0 })
```

A price is in dollars per million tokens. Pulse includes no price list, because prices change.

Work that a provider does inside one request can be missing from `Usage`. Pulse does not add the tokens of
Anthropic's own compaction and advisor tool.
