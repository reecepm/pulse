# Limitations

What Pulse does not do, where its security ends, and behaviour that may surprise you.

## Platform

| Limitation | What to do |
|---|---|
| Pulse needs Blood 0.0.19. Blood is pre-alpha, and a new version of it can break Pulse | Stay on 0.0.19 |
| Blood's own TLS has had no outside audit | Use [`pulse.curl`](transport.md) |
| Live voice and `pulse.Wire.Reactor` use Blood's TLS all the same | Weigh this before you send a key over them |
| No tracing | Make a span from each event with Blood's `otel` package |
| No fake model for your tests | Answer with a recorded stream through Blood's `http.Client.Stub` |

## Providers

| Limitation | What to do |
|---|---|
| No function for Amazon Bedrock or Azure | Use another provider, or [add one](models.md#add-a-provider) |
| Pulse does not renew a Vertex AI token, which lasts about an hour | Fetch a new token and make a new provider |
| Groq and DeepSeek do not enforce a schema | Handle a `Failure` of kind `.Output` |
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
| `early` works only in `pulse.run_parallel` | Use that function for tools marked `early` |
| An `early` call can run for a reply that is then dropped | Use `early` only for tools that change nothing |

## Cost

| Limitation | What to do |
|---|---|
| `Usage` leaves out Anthropic's own compaction and its advisor tool | Take the cost of these from your Anthropic account |

## MCP, skills and scripts

| Limitation | What to do |
|---|---|
| Scripts are not a sandbox for hostile code. A script that breaks out can stop your processes, and before Node 25 it can use the network | Run `Scripts.engine` in a container without a network |
| Scripts need Node.js 22.13 or later, but not 23.0 to 23.4 | Update Node, or set another engine |
| Sign-in sends requests to addresses that the MCP server names | If users choose the server, limit what your program can reach |
| Two processes that renew one login at the same moment can end it | Let one process own a login |
| A crash between a token renewal and your save ends the login | The user signs in again |
| Sign-in needs a user. A program cannot sign in as itself | Pass a token with `with_bearer` |
| Sign-in fails with a server that does not say where to sign in, as some older ones do not | Pass a token with `with_bearer` |
| MCP tools only: no prompts, no resources, no old HTTP+SSE transport | Handle prompts and resources in your own code |
| A local MCP program cannot be used in `pulse.run_parallel` | Use `pulse.run`, or a server over HTTP |
| A tool served by Pulse over MCP cannot ask its user a question | Let the tool fail |

## Voice

| Limitation | What to do |
|---|---|
| The user hears nothing while a tool runs | Keep tools quick |
| A call cannot wait for a person's approval. It is refused | Offer only tools that need no approval |
| After an interruption, the last words kept in the chat are an estimate | Do not rely on where the text was cut |

## Images

| Limitation | What to do |
|---|---|
| Gemini takes no image mask | Describe the place in the prompt, or use OpenAI |
| If one request for a set of images fails for a reason other than refusal, the whole call fails | Ask for one image per call |

## Chat pages and windows

| Limitation | What to do |
|---|---|
| Blood's `http.App` cannot stream a response | Write to the socket, as `examples/chat` does |
| Pulse has no users or sign-in | Check who owns a chat before you load it |
| After `Chat.archive`, an outdated page can still add to the chat | Do not archive a chat while pages still post to it |
| After a crash, a page that follows a run can see a step twice | Reload the stored chat when the run ends |
| AG-UI carries no usage or tool files, and cannot approve with other arguments | Use the UI message stream if you need these |

[`pulse.ui`](../pulse/ui/README.md#not-supported) has its own list.
