# Limitations

What Pulse does not do, where its security ends, and behaviour that may surprise you.

## Platform

| Limitation | What to do |
|---|---|
| Pulse needs Blood 0.0.20. Blood is pre-alpha, and a new version of it can break Pulse | Stay on 0.0.20 |
| Blood's own TLS has had no outside audit | Use [`pulse.curl`](transport.md) |
| Live voice and `pulse.Wire.Reactor` use Blood's TLS all the same | Weigh this before you send a key over them |
| Blood's own HTTP client opens a new connection for each step of an agent, as it cannot wait a limited time for a response to end | Use `pulse.curl`, which keeps its connections |
| No tracing | Make a span from each event with Blood's `otel` package |
| No fake model for your tests | Answer with a recorded stream through Blood's `http.Client.Stub` |

## Providers

| Limitation | What to do |
|---|---|
| No function for Amazon Bedrock or Azure | Use another provider, or [add one](models.md#add-a-provider) |
| Pulse does not renew a Vertex AI token, which lasts about an hour | Fetch a new token and make a new provider |
| Groq and DeepSeek do not enforce a schema | Handle a `Failure` of kind `.Output` |
| OpenAI does not enforce a schema with optional fields | Make every field required, or handle a `Failure` of kind `.Output` |
| Changing `hosted` tools in the middle of a Claude chat can make Claude refuse | Start a new chat |
| Some Groq models leave `<think>` tags in the text | Set `extra: r#"{"reasoning_format":"parsed"}"#` |
| Two servers made with `pulse.compatible` count as the same provider | Give each its own `host` |

## Tools and typed values

| Limitation | What to do |
|---|---|
| A typed value cannot hold an enum with fields. Tools are not affected | Use a struct with optional fields, or an enum without fields |
| A recursive type has no schema, and asking for one crashes the program | Use a flat type |
| A schema has no ranges or patterns | State the rule in the doc comment and check the value |
| `pulse.run_checked` runs calls one after another | Write a loop with `Chat.review` and `Run.answer_together` |
| The check of `pulse.run_checked` does not see `external` tools | Check the arguments where the tool runs |
| Whoever can change a stored chat can approve its calls | Store chats where only your program can write |
| `early` works only in `pulse.run_parallel` | Use that function for tools marked `early` |
| An `early` call can run for a reply that is then dropped | Use `early` only for tools that change nothing |

## Cost

| Limitation | What to do |
|---|---|
| `Usage` leaves out Anthropic's own compaction and its advisor tool | Take the cost of these from your Anthropic account |

## MCP, skills and scripts

| Limitation | What to do |
|---|---|
| Scripts are not a sandbox for hostile code. A script that breaks out can stop your processes, and before Node 25 it can use the network, which includes Unix sockets such as Docker's | Run `Scripts.engine` in a container without a network |
| Scripts need Node.js 22.13 or later, but not 23.0 to 23.4 | Update Node, or set another engine |
| Some servers do not name themselves in the answer to a sign-in. With such a server, another one that your user signs in to could take the login | Let users sign in only to servers that you trust |
| Sign-in sends requests to addresses that the MCP server names | If users choose the server, limit what your program can reach |
| Two processes that renew one login at the same moment can end it | Let one process own a login |
| A crash between a token renewal and your save ends the login | The user signs in again |
| Sign-in needs a user. A program cannot sign in as itself | Pass a token with `with_bearer` |
| Sign-in fails with a server that does not say where to sign in, as some older ones do not | Pass a token with `with_bearer` |
| An MCP answer can hold at most 16 MB, and a line of a streamed one at most 1 MB | Let the tool return less, or give a link |
| MCP tools only: no prompts, no resources, no old HTTP+SSE transport | Handle prompts and resources in your own code |
| A local MCP program cannot be used in `pulse.run_parallel` | Use `pulse.run`, or a server over HTTP |
| A tool served by Pulse over MCP cannot ask its user a question | Let the tool fail |

## Voice

| Limitation | What to do |
|---|---|
| Live voice is experimental: its API can change, and it uses Blood's own TLS | Read [Live voice](media.md#live-voice) first |
| `gemini-live-1` cannot be given an earlier chat | Start it with an empty `Chat`, or use another model |
| The user hears nothing while a tool runs | Keep tools quick |
| A call cannot wait for a person's approval. It is refused | Offer only tools that need no approval |
| After an interruption, the last words kept in the chat are an estimate | Do not rely on where the text was cut |

## Images

| Limitation | What to do |
|---|---|
| Gemini takes no image mask | Describe the place in the prompt, or use OpenAI |

## Chat pages and windows

| Limitation | What to do |
|---|---|
| Blood 0.0.20 cannot build a program that opens a window on Linux ([issue 229](https://github.com/anomalyco/blood/issues/229)) | Build it on macOS |
| Blood UI squeezes a long text onto one line in the browser ([issue 2266](https://github.com/anomalyco/blood/issues/2266)) | Copy the `fillText` part of [`examples/web/index.html`](../examples/web/index.html) |
| Blood's `http.App` cannot stream a response | Write to the socket, as `examples/chat` does |
| Pulse has no users or sign-in | Check who owns a chat before you load it |
| After `Chat.archive`, an outdated page can still add to the chat | Do not archive a chat while pages still post to it |
| After a crash, a page that follows a run can see a step twice | Reload the stored chat when the run ends |
| AG-UI carries no usage or tool files, and cannot approve with other arguments | Use the UI message stream if you need these |

[`pulse.ui`](../pulse/ui/README.md#not-supported) has its own list.
