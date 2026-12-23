# Connect

A tool enum holds the tools that you know when you write the program. This page is about tools that are only
known when it runs: the tools of an MCP server, skills and scripts.

Such tools go in `Agent.tools`. Their calls arrive as a `pulse.AnyCall`, which holds a name and the arguments
as JSON. To use them beside an enum of your own, make the tool type `pulse.KnownOrAny<Kit>`: a call is then `.Known`,
with a value of your enum, or `.Other`, with an `AnyCall`.

## Use an MCP server

The Model Context Protocol (MCP) is a standard way for a program to offer tools to agents. Connect, give the
tools to the agent, and let the connection answer the calls:

```blood
    let docs = pulse.mcp_connect(http.ClientRequest.post("https://example.com/mcp").with_bearer(token)?)?
    defer docs.close()
    let agent = pulse.Agent { model: pulse.anthropic("claude-opus-5-6", key), tools: docs.tools.clone() }
    pulse.run(agent, mut chat, { _ => () }, { call: pulse.AnyCall, _ => try docs.answer(call) })?
```

For a server that is a program on your machine, use `pulse.mcp_start` with the command that starts it. The
program does not get your environment variables, because they may hold keys. It gets only basic ones such as
`PATH`, `HOME` and `LANG`. Put what else it needs in `Command.env`. A program that does not answer within
`wait_ms`, 10 minutes by default, fails the call.

If you use two servers, give each a `prefix`, which goes before its tool names, so that two tools cannot have
the same name. A tool that no model can be offered is listed in `unusable_tools`, with the reason.

Calls to a server over HTTP can run in `pulse.run_parallel`. Calls to a local program cannot.

## Sign in to an MCP server

If a server wants its user to sign in, `pulse.mcp_connect` fails with `.Auth`. The program below signs in,
runs the agent, and asks the user for more permissions when a tool needs them:

```blood
    let server = http.ClientRequest.post("https://example.com/mcp")
    let app = pulse.McpApp { name: "Notes", callback: "https://notes.example/callback" }
    let pending = pulse.mcp_sign_in(server, app)?
    let docs = pulse.mcp_connect(server, .Some(pending.finish(open_and_wait(pending.url))?))?
    defer docs.close()
    let agent = pulse.Agent { model: pulse.anthropic("claude-opus-5-6", key), tools: docs.tools.clone() }
    loop {
        let reply = pulse.run(agent, mut chat, { _ => () }, { call: pulse.AnyCall, _ => try docs.answer(call) })?
        if docs.login() is .Some(l) { store(l) }
        let held = chat.asking().filter({ h => h.sign_in is .Some(_) })
        if held.len() == 0 { break reply }
        for h in held {
            let more = pulse.mcp_sign_in(server, app, docs.login(), h.sign_in ?? [])?
            docs.use_login(more.finish(open_and_wait(more.url))?)?
            let _ = try chat.approve(h.id)
        }
    }
```

You write two of the functions. `open_and_wait` opens the address in the user's browser, waits until the
browser comes back to your `callback` address, and returns that full address. `store` saves the login.

Pulse finds the server's sign-in service, registers your app where the service allows it, and renews the token
when it expires. You can instead give `McpApp` the `client_id` of an app that you registered by hand, or the address of a
public JSON file that describes your app (`metadata_url`). If you already have a token, skip sign-in and pass it with
`with_bearer`.

`McpSignIn` (a sign-in in progress) and `McpLogin` (the result) are plain data. A web server can keep the
first in the user's session and finish it in another process.

Security rules:

- Store an `McpLogin` like a password. Store it again after each run, because renewing the token changes it.
- Finish a sign-in only in the browser session that started it. Otherwise one user can end up in another
  user's account.
- The MCP server has a say in the address to open, so never put it into a shell command.
- Sign-in requests go to addresses that the MCP server names. If your users choose the server and your program
  can reach a private network, limit what it can reach.

Three things can end a login. Two processes that renew it at the same moment can, so let one process own it. A
crash between a renewal and your save also does, because the old token no longer works. In both cases the user
signs in again.

A program cannot sign in as itself: sign-in always needs a user. Pulse cannot sign in to a server that does
not say where to sign in, which is the case for some older servers.

[`examples/mcp`](../examples/mcp/main.blood) signs in on the command line.

## Offer your tools over MCP

Other agents can use your tool enum. `pulse.mcp_serve` serves it on standard input and output.
`pulse.mcp_http` answers one HTTP request inside your own web server. It does not check who is calling, so
check the caller's token before you call it.

A tool served this way cannot ask its user a question or wait for approval. Let it fail instead.

Pulse supports MCP tools only. It has no MCP prompts or resources, and not the old HTTP+SSE transport.

## Skills

A skill is a folder of instructions for one kind of work, with a file `SKILL.md` that begins with a `name` and
a `description` between two lines of `---`. The model always sees the name and description of each skill. It
reads the rest only when it needs it, which keeps the prompt small.

```blood
    let skills = pulse.load_skills("skills")?
    let agent = pulse.Agent { model: pulse.anthropic("claude-opus-5-6", key), system: skills.prompt(), tools: skills.tools() }
    pulse.run(agent, mut chat, { _ => () }, { call: pulse.AnyCall, _ => try skills.answer(call) })?
```

## Scripts

With `pulse.Scripts`, the model writes a JavaScript program that calls your tools, in a loop if it likes. Only
what the script returns goes into the conversation. This saves tokens when a tool returns much data and the
model needs little of it.

```blood
    let scripts = pulse.Scripts { kit: pulse.specs_of<Kit>() }
    let agent = pulse.Agent { model: pulse.anthropic("claude-opus-5-6", key), tools: scripts.tools() }
    pulse.run(agent, mut chat, { _ => () }, { (_: pulse.AnyCall, call: pulse.ToolCall) -> Result<pulse.Output, pulse.ToolError> =>
        try scripts.answer(call, { (_: Kit) -> pulse.Verdict => .Go }, { (kit: Kit, _: pulse.ToolCall) -> Result<str, pulse.ToolError> => match kit {
            .Weather { city } => try weather(city)
            .RollDie => .Ok("4")
        } })
    })?
```

`scripts.answer` takes two functions. The first checks each call that the script makes, as in
`pulse.run_checked`. Put your permission rules there: the check of `pulse.run_checked` sees only the script,
not the calls inside it. The second runs the call. If a call needs a person, the whole script waits. When it
continues, the calls it already made do not run again.

Scripts need Node.js 22.13 or later, but not 23.0 to 23.4.

**Scripts are not a sandbox for hostile code.** A script runs in its own Node process, without files,
environment variables or other programs. This stops a model's mistakes. It does not stop a script written to
break out. Such a script can stop other processes of your user, including your app, and before Node 25 it can
use the network. If the model reads text from people you do not trust, set `Scripts.engine` to a command that
runs Node in a container without a network.
