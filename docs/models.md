# Models

A provider is a struct that says which model to call and how. You make one with a function such as
`pulse.anthropic(model, key)`, and put it in `Agent.model`. To change the model, change that call:

```blood
    let openai = pulse.openai("gpt-6.3-astra", key)
    let gemini = pulse.gemini("gemini-4-argon", key)
    let openrouter = pulse.openrouter("deepseek/deepseek-v4-pro", key)
    let own = pulse.compatible("qwen4", "", "http://localhost:11434/v1")
```

| Struct | API it calls | Functions that make one |
|---|---|---|
| `pulse.Anthropic` | Anthropic Messages | `anthropic` |
| `pulse.OpenAI` | Responses | `openai`, `xai` |
| `pulse.Gemini` | Gemini Interactions | `gemini`, `vertex` |
| `pulse.Compatible` | Chat Completions | `openrouter`, `deepseek`, `groq`, `mistral`, `together`, `fireworks`, `cerebras`, `compatible` |

Pulse reads no environment variables. You pass the key in.

Use `pulse.compatible(model, key, base_url)` for any other server with a Chat Completions API, such as one on
your own machine. Pass `""` as the key if the server wants none.

`pulse.vertex(model, token, project)` calls Gemini on Vertex AI. It takes an OAuth access token in place of an
API key. The token lasts about an hour and Pulse does not renew it, so fetch a new one before then. Live
voice does not work through Vertex AI.

## Choose the model from a setting

If the model is a setting of your app, let its name pick the provider. A name is `provider/model`, such as
`"anthropic/claude-opus-5-6"` or `"groq/openai/gpt-oss-120b"`:

```blood
    pulse.any_model(name, key)?
```

The provider can be `anthropic`, `openai`, `xai`, `gemini`, `openrouter`, `deepseek`, `groq`, `mistral`,
`together`, `fireworks` or `cerebras`.

## Options

The options are fields of the struct, so a misspelt or wrong option does not compile:

```blood
    pulse.Anthropic { effort: .Some(.High), show_reasoning: true, max_tokens: 8000, ..pulse.anthropic("claude-opus-5-6", key) }
```

`effort` says how hard the model thinks. `show_reasoning` streams a summary of its reasoning.

On `pulse.OpenAI`, set `reasons: false` for a model that does not reason, such as `gpt-4o`. Otherwise the
model refuses the request.

For a setting that Pulse has no field for, use `extra`: a JSON object whose members are added to the request.
`headers` does the same for HTTP headers.

```blood
    pulse.Compatible { extra: r#"{"models":["openai/gpt-6.2-sol"]}"#, ..pulse.openrouter("openai/gpt-6.3-astra", key) }
```

`base_url` sends the requests to a proxy or a gateway. A slash at its end makes no difference.

## Tools that run at the provider

Some providers can search the web or run code themselves. Put these tools in `hosted`:

```blood
    pulse.Anthropic { hosted: [pulse.anthropic.web_search()], ..pulse.anthropic("claude-opus-5-6", key) }
```

The providers that have them offer functions for web search, reading pages, running code, searching files and
remote MCP servers. Each function returns the tool's JSON definition as text, so for a newer tool you can
write the JSON yourself. `Chat.sources` lists the pages that the last reply cites.

With `pulse.openai.mcp`, OpenAI calls the MCP server itself and asks nobody before a call. Only add a server
whose tools may run without approval.

Do not change `hosted` in the middle of a Claude chat, or Claude can refuse the request. Start a new chat
instead.

## When a Claude model refuses

Safety checks can stop some Claude models during ordinary work. Anthropic can then pass the request to
another Claude model:

```blood
    pulse.Anthropic { fallback: .Auto, ..pulse.anthropic("claude-opus-5-6", key) }
```

The default is `.Off`, so that a model you did not name never answers without your knowledge. With `.Auto`,
Anthropic chooses the model. With `.Models([..])`, you name the models.

## Files

A message can carry files, as bytes or as a link. A tool can return files too.

```blood
    chat.user_with("What did I pay?", [pulse.File.of("image/jpeg", photo)])
```

Which types a model accepts depends on the provider. Claude takes images, PDFs and text, but no sound.

## Change the provider in the middle of a chat

You can continue a chat with another provider at any time. The new model reads the text, the tool calls and
the results.

It does not read the hidden reasoning of the old model. Providers attach data to their replies, such as
signed reasoning, that must be sent back unchanged. The chat stores this data, and Pulse sends it only to the
provider that wrote it.

Claude also accepts its earlier reasoning only if the system prompt and the tools are the same as when it
wrote it. If you change either one, Pulse leaves the older reasoning out.

If a chat moves between two servers made with `pulse.compatible`, give each its own `host`. Otherwise Pulse
takes them for the same provider and sends one server the other's data.

## Differences between Chat Completions hosts

Pulse handles most of these for you. The last column says what is left:

| Host | Difference | What it means for you |
|---|---|---|
| DeepSeek | It wants its reasoning back when the history has tool calls. It guarantees JSON but not your schema | A reply that does not fit your type is a failure |
| Groq | It cannot stream a reply that it holds to a schema, so Pulse puts the schema in the prompt | Nothing enforces the schema. A reply that does not fit your type is a failure |
| Groq | Some models write `<think>` tags into the text | Set `extra: r#"{"reasoning_format":"parsed"}"#` |
| Mistral | It sends reasoning inside the text, and accepts only tool call ids of nine letters and digits | Nothing |
| OpenRouter | It streams reasoning in small pieces that must be joined before they are sent back | Nothing |

OpenAI enforces a schema only if every field is required. If a type or a tool has an optional field or one
with a default, Pulse still sends the schema, and OpenAI treats it as advice. Pulse checks the reply either
way.

When a provider sends no id for a tool call, or the same id twice, Pulse makes one.

## Add a provider

To call an API that none of these speak, implement the trait `pulse.Provider`. Its four functions only build
and read data. Pulse does the network work.

| Function | What it does |
|---|---|
| `name` | Returns the name that marks the messages this provider wrote |
| `request` | Builds one `http.ClientRequest` |
| `read` | Adds one event of the response stream to the reply |
| `refused` | Turns a response with a status outside 200 to 299 into a `Failure` |

Agents, retries, approvals and chat pages then work with your provider.
[`custom_tests.blood`](../pulse/provider/custom_tests.blood) has a complete one.
