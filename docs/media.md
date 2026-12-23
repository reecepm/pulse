# Media

Besides chat, Pulse calls models that make structured decisions, search, draw, speak, transcribe and hold
spoken conversations. Each kind of work has its own trait (`Decider`, `Embedder`, `Ranker`, `ImageProvider`,
`SpeechProvider`, `TranscriptProvider`, `VoiceProvider`). If you pass a provider to a function that it cannot
serve, the program does not compile.

| Work | Function | Providers |
|---|---|---|
| Decisions | `decide` | TypeSafe, OpenAI |
| Embeddings | `embed` | OpenAI, Cohere, Voyage |
| Reranking | `rerank` | Cohere, Voyage |
| Images | `image` | OpenAI, Gemini |
| Speech | `speak`, `speak_live` | OpenAI, Gemini |
| Transcripts | `transcribe`, `transcribe_live` | OpenAI, Gemini |
| Live voice | `talk` | OpenAI, Gemini |

Make a provider with `pulse.openai`, `pulse.gemini`, `pulse.typesafe`, `pulse.cohere` or `pulse.voyage`, each
with a model name and a key.

## Typed values while they arrive

`pulse.object` returns a value of your type when the reply is complete. `pulse.object_live` also calls a
function as the reply grows. Each time, `part` is a `Recipe` with what has arrived so far:

```blood
    let soup: pulse.Answer<Recipe> = pulse.object_live(pulse.Agent { model: pulse.anthropic("claude-opus-5-6", key) }, "A quick soup.", { part: Recipe =>
        std.sys.Stdio.eprintln("${part.steps.len()} steps so far")
    })?
```

The finished recipe is `soup.value`, and `soup.usage` says what it cost.

The first `part` comes once every field without a default has arrived. Give a field a default to see partial
values sooner.

The type you ask for has some rules:

- An enum whose variants have fields cannot be used. Use a struct with optional fields, or an enum without
  fields.
- A recursive type has no schema, and asking for one crashes the program.
- You cannot require a range or a pattern. State it in the doc comment and check the value yourself.

## Decisions

A decision model answers fixed questions with probabilities and writes no text. Use it to route tickets,
moderate content or decide what needs approval. You write the questions as a struct, with the doc comments as
the question text:

```blood
@derive(pulse.Decision)
struct Triage {
    /// Which desk should answer?
    desk: pulse.Pick<Desk>
    /// How angry is the customer?
    anger: pulse.Rate<Anger>
    /// Does the customer want their money back?
    refund: pulse.Likely
}
```

One request answers all of them. `value` holds the answers, and `usage` what they cost:

```blood
    let asked: pulse.Answer<Triage> = pulse.decide(pulse.typesafe("jev-latest", key), ticket)?
    let t = asked.value
    if t.refund.chance > 0.9 { "refunds" } else if t.desk.chance(t.desk.value) < 0.6 { "a person" } else { "${t.desk.value}" }
```

`Pick` chooses one variant of an enum. `Rate` places the subject on a scale, from the first variant to the
last. `Likely` is the probability of "yes". The subject you ask about can be text, a whole `Chat`, or any
value wrapped with `pulse.data`. Wrap a field in `Option` to get `.None` when the model refuses that question.

## Search

An embedding is a list of numbers that stands for the meaning of a text. To search, embed your texts and the
question, keep the texts whose vectors are close, then let a reranking model put them in order:

```blood
    let vectors = pulse.embed(pulse.voyage("voyage-4", key), pages, .Document)?.vectors
    let asked = pulse.embed(pulse.voyage("voyage-4", key), [question.clone()], .Query)?.vectors
    let near = [pages[i].clone() for i in 0..pages.len() if pulse.cosine(vectors[i], asked[0]) > 0.3]
    let ranking = pulse.rerank(pulse.voyage("rerank-2.5", key), question, near, 1)?
```

`pulse.embed` splits a long list into as many requests as the provider needs, with four open at a time.

## Images, speech and transcripts

```blood
    let lamp = pulse.image(pulse.openai("gpt-image-2.5-flare", key), pulse.ImageRequest { prompt: "A brass lamp.", ratio: "16:9" })?
    let hello = pulse.speak(pulse.openai("gpt-4o-mini-tts", key), pulse.SpeechRequest { text: "Hello.", voice: "marin" })?
    let heard = pulse.transcribe(pulse.gemini("gemini-4-argon", key), pulse.TranscriptRequest { audio: call, speakers: true })?
```

To change existing images, put them in `ImageRequest.images`. Only OpenAI takes a `mask`, which marks the part
that may change. With Gemini, describe the place in the prompt.

If you ask for several images and some cannot be made, you get the rest, and `Images.missing` says why. The
kind of the failure is `.Output` when the provider refused to draw. `pulse.image` fails only when there is no
image at all.

OpenAI needs a `voice` for speech.

## Live voice

**Live voice is experimental, and its API can change.** Your key and the sound travel over Blood's own TLS,
which has had no outside audit. Its documentation says not to use it in production. `pulse.curl` cannot carry
a live conversation. See [Transport](transport.md#why-libcurl).

In a live conversation, sound goes both ways over one connection while the model listens, speaks and calls
your tools. You send microphone audio with `send_audio` and handle what `next` returns:

```blood
    let talk = pulse.talk(pulse.openai("gpt-realtime-2.1", key), pulse.Voice { system: "Be brief.", tools: pulse.specs_of<Kit>() }, mut chat)?
    defer talk.hang_up()
    loop {
        talk.send_audio(microphone())?
        match talk.next(mut chat, 20)? {
            .Audio(sound) => play(sound)
            .Interrupted => stop_playing()
            .Calls(calls) => for call in calls {
                pulse.answer_call(mut chat, call, { call: Kit, _ => match call {
                    .Weather { city } => try weather(city)
                    .RollDie => .Ok("4")
                } })
            }
            .Over => break
            _ => ()
        }
    }
```

`microphone`, `play` and `stop_playing` are your functions. The audio format is 16-bit mono PCM at 24 kHz
unless you set `Voice.input` and `Voice.output`. Keep sending audio when the user is silent, because the
provider detects the end of a sentence by it.

The program needs network capabilities and `http.HostLookup`, which `http.DnsLookup` provides. An address
without TLS works only for a server on the same computer.

The words of both sides are added to the `Chat`, so you can continue the conversation as text with any
provider. Differences from a text agent:

- The user hears nothing while a tool runs, so keep tools quick.
- A call cannot wait for a person's approval. Pulse refuses it and tells the model why.
- When the user interrupts, the chat keeps only the part of the reply that was played. No provider says which
  words those were, so Pulse estimates from the length of the audio.
- `gemini-live-1` cannot be given an earlier conversation. Start it with an empty `Chat`.

To let a web page talk to the provider directly, `pulse.talk_secret` makes a short-lived key. Check who asks
for it: whoever holds the key can spend your money. With an OpenAI key, the page can also change every setting
of the conversation. A Gemini key is good for one conversation with your settings.
