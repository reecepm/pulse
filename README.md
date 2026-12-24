# Pulse

Pulse is an SDK for building with language models and agents in [Blood](https://github.com/anomalyco/blood).

An agent is a model that can use tools: functions of yours that it asks to run. In Pulse you list the tools
in one enum. Pulse calls the model, runs the tool that the model asks for, sends the result back, and repeats
until the model has answered. Because you handle the tools in a `match`, your program does not compile while
a tool has no code.

Blood is pre-alpha, so the API of Pulse can still change.

## A complete agent

This agent can look up the weather and roll a die:

```blood
namespace agent

@derive(std.Json, pulse.Tools)
enum Kit {
    /// The weather in a city right now.
    Weather {
        /// The city, by its English name.
        city: str
    }
    /// Rolls one die.
    RollDie
}

fn weather(city: str) -> str fails { pulse.ToolError } {
    if city == "Berlin" { "4 °C, rain" } else { fail pulse.ToolError { message: "No station in $city." } }
}

fn ask(question: str) needs { http.Client, std.sys.Clock, std.sys.Env, std.sys.Stdio } fails { pulse.Failure } {
    let claude = pulse.anthropic("claude-opus-5-6", std.sys.Env.var("ANTHROPIC_API_KEY") ?? "")
    let chat = pulse.Chat.new()
    chat.user(question)
    let reply = pulse.run(pulse.Agent { model: claude }, mut chat, { e =>
        if e is .Text { delta, .. } { let _ = try std.sys.Stdio.write_out(delta) }
    }, { call: Kit, _ => match call {
        .Weather { city } => try weather(city)
        .RollDie => .Ok("4")
    } })?
    std.sys.Stdio.eprintln("\n${reply.steps} steps, ${reply.usage.output} tokens out")
}

pub fn main() -> u8 needs { std.sys.Host } {
    provide { pulse.curl.Curl, pulse.curl.Client.Curl(pulse.curl.Config {}) } {
        try { ask("What should I wear in Berlin today?")?; 0 } catch {
            f => { std.sys.Stdio.eprintln(f.message); 1 }
        }
    }
}
```

- `Kit` lists the tools. Each variant is one tool, and its fields are the arguments that the model fills in.
  The doc comments (`///`) are sent to the model, so write them for it.
- `pulse.run` runs the agent on a `Chat`, which holds the conversation. The first function prints the text
  as it arrives. The second runs a tool call and returns what the model reads.
- A `pulse.ToolError` is also sent to the model, so it can react to the failure.
- The `provide` line chooses how HTTP requests are sent. Here it is libcurl.

If you delete the `.RollDie` line, the compiler stops you:

```text
[check] rejected non_exhaustive_match: no arm matches `RollDie`; add an arm for each, or a `_ =>` arm
```

## Run it

Pulse needs Blood 0.0.20 and libcurl. macOS includes libcurl. On Debian and Ubuntu, run
`apt install libcurl4-openssl-dev`. Ubuntu 22.04 comes with Clang 14, which is too old for Blood, so install Clang 16
there from [apt.llvm.org](https://apt.llvm.org).

Clone this repository, set `ANTHROPIC_API_KEY`, and run:

```sh
blood pkg fetch
blood run agent.main
```

## Use Pulse in your project

A Blood package cannot use the network, files or clock until your manifest allows it. Make
an empty folder, save the program above in it as `main.blood`, and save this beside it as `package.blood`:

```text
Package {
    name: "agent"
    version: "0.1.0"
    entry: "agent.main"
    deps: [
        Dep { name: "pulse", source: .Git { url: "https://github.com/reecepm/pulse", tag: "v0.1.1", path: "pulse" }, caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio] }
        Dep { name: "pulse.curl", source: .Git { url: "https://github.com/reecepm/pulse", tag: "v0.1.1", path: "pulse/curl" }, caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio], allow_ffi: true }
        Dep { name: "http", source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
    ]
    grants: [
        Grant { via: ["http", "schedule"], caps: [.Clock] }
        Grant { via: ["http", "tls"], caps: [.Fs] }
        Grant { via: ["http", "tls.io"], caps: [.Fs, .Net] }
    ]
}
```

Then fetch the packages and run the program:

```sh
blood pkg lock
blood run agent.main
```

To give your project another name, change `agent` in both files. Three entries are less obvious. `.Process` lets
Pulse start local MCP servers and scripts that the model writes. `.Env` lets it pick the few environment variables
that such a server gets. `allow_ffi` lets `pulse.curl` call libcurl from a C file.

## Ask one question

If you need no tools and no conversation, send one prompt and get the reply back:

```blood
    pulse.text(pulse.Agent { model: pulse.anthropic("claude-opus-5-6", key) }, "Say hello in Welsh.")?.text
```

The reply also has `usage`, the tokens it cost. An `Agent` can hold a system prompt, a time limit and more.

For a conversation without tools, use `pulse.reply`. It answers a `Chat` as `pulse.run` does, and takes no
tools.

To get a value of your own type, derive `pulse.Schema` for a struct. Pulse tells the model which fields to
fill in, using the doc comments as descriptions, and decodes the answer:

```blood
@derive(std.Json, pulse.Schema)
struct Recipe {
    name: str
    /// Minutes, start to finish.
    minutes: u64
    steps: Vec<str>
}

fn soup(key: str) -> Recipe needs { http.Client, std.sys.Clock } fails { pulse.Failure } {
    let soup: pulse.Answer<Recipe> = pulse.object(pulse.Agent { model: pulse.anthropic("claude-opus-5-6", key) }, "A quick soup.")?
    soup.value
}
```

`pulse.stream` and `pulse.object_live` do the same, and hand you each part of the reply as it arrives.

## Save a chat and continue it later

A `Chat` is plain data. `std.json` can write it out and read it back, even in the middle of a run. So to
survive a crash or a restart, or to wait a day for a person's answer, save the chat. Later, load it and call
the agent on it again. It continues where it stopped. [Save and resume](docs/agents.md#save-and-resume) has the
code.

[`examples/harness`](examples/harness/main.blood) is a small coding agent that works this way. It saves the
chat before each request to the model, asks you before it runs a command, and continues in a new process:

```sh
blood run harness.main -- chat.json "Which files are here?"
blood run harness.main -- chat.json yes
```

## What Pulse does

| Topic | What is there | Read |
|---|---|---|
| Models | Anthropic, OpenAI, xAI, Gemini, OpenRouter, DeepSeek, Groq, Mistral, Together, Fireworks, Cerebras, and any server with a Chat Completions API | [Models](docs/models.md) |
| Agents | Tools that run in parallel, approval by a person, saving, shortening long chats, errors and cost | [Agents](docs/agents.md) |
| More tools | MCP (Model Context Protocol) servers with sign-in, your own MCP server, skills, and scripts that the model writes | [Connect](docs/connect.md) |
| Other work | Typed values, decisions with probabilities, embeddings, reranking, images, speech, transcripts and live voice | [Media](docs/media.md) |
| Chat interfaces | Servers for a web chat page (UI message stream or AG-UI), and [`pulse.ui`](pulse/ui/README.md) for apps written with Blood UI | [Pages](docs/pages.md) |
| HTTP | Which layer sends the requests, and why libcurl | [Transport](docs/transport.md) |

[Limitations](docs/limitations.md) lists what Pulse does not do, and the security boundaries.

## Examples

| Example | Shows |
|---|---|
| [`agent`](examples/agent/main.blood) | The agent above |
| [`harness`](examples/harness/main.blood) | Your own agent loop, with saving and permission for commands |
| [`chat`](examples/chat/main.blood) | The server for a web chat page, with both protocols |
| [`desktop`](examples/desktop/main.blood), [`web`](examples/web/main.blood) | One chat window written with Blood UI, as a desktop app and in the browser |
| [`mcp`](examples/mcp/main.blood) | Using an MCP server and offering one, with sign-in |
| [`voice`](examples/voice/main.blood) | A spoken conversation, with a recording as the microphone |
| [`check`](examples/check/main.blood) | Calls a model to check a text reply, a typed value and tools. It costs a few cents |

## Speed

In a benchmark where a local server plays the model, one agent makes nine tool calls:

| How the tools run | Seconds |
|---|---|
| One after another (`pulse.run`) | 7.9 |
| In parallel (`pulse.run_parallel`) | 6.7 |
| In parallel, and started while the model still writes (`early`) | 4.3 |

One thread holds 900 chats that stream at once, in 65 MB of memory. [Speed](docs/speed.md) explains the
measurement.

## Work on Pulse

```sh
blood check
blood test
node --test pulse/ui/chat.test.mjs   # the script of the web page
python3 docs/check.py                # fails if a Blood sample in the docs is not in a compiled file
python3 bench/mock/check.py          # runs an agent against mock providers, needs Go
(cd bench/signin && npm run check)   # MCP sign-in against local servers, needs Node.js 24
```

`blood test` needs Node.js, but no network and no API key. Blood 0.0.20 cannot link the one test of
`examples/desktop` on some Linux systems, such as Debian 13 and Ubuntu 22.04.

In Blood, a folder with a `package.blood` is a package, and its path is its name. The other folders only group
files. All files in `pulse/` share the namespace `pulse`, apart from the two packages inside it.

| Path | What is in it |
|---|---|
| `pulse/` | The package `pulse`: chats, the agent loop and the functions that run it |
| `pulse/provider/` | One file for each provider API: how to build a request and read the reply |
| `pulse/tools/`, `pulse/mcp/`, `pulse/script/` | Schemas and skills, MCP, and scripts that the model writes |
| `pulse/ask/`, `pulse/media/`, `pulse/voice/` | Typed values, decisions and embeddings, then images and speech, then live voice |
| `pulse/web/` | The two protocols for chat pages |
| `pulse/curl/` | The package `pulse.curl`: HTTP over libcurl |
| `pulse/ui/` | The package `pulse.ui`: the state of a chat window |
| `docs/samples/` | The code of the samples in the docs, so that the compiler checks it |

A file such as `pulse/voice.blood` is the place to start reading the folder `pulse/voice/`. Tests are in
`*_tests.blood`, beside the code they test.

## Licence

[MIT](LICENSE)
