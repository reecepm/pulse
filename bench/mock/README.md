# Mock providers

These are local servers that stand in for model providers, so that you can run Pulse without a network or an
API key.

`main.go` imitates the APIs of Anthropic, OpenAI, Gemini and the Chat Completions services. It answers 400 to
a request that breaks a rule of the provider's documentation. The script below builds it and runs
`examples/check` against it, once for each provider. It needs Go, Python 3 and `blood`:

```sh
python3 bench/mock/check.py
```

`voice.ts` imitates the voice APIs of OpenAI and Gemini, for `examples/voice`. It needs Bun.
