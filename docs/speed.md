# Speed

## Make an agent faster

For a single chat, the model and your tools take almost all of the time. You can change how long the tools
take:

- Use `pulse.run_parallel`, so that the calls of one reply run at the same time.
- Mark tools that only read as [`early`](agents.md#attributes), so that they start while the model still
  writes.
- Call [`pulse.warm_up`](transport.md#make-the-first-request-faster) to open the connection before the first
  request.

## Measurements

Measured on 23 December 2026 on a Mac mini (M4 Pro, 48 GB), with Blood 0.0.20, a release build and libcurl. A
server on the same machine plays the model and writes at a steady pace.

| | Median | Range |
|---|---|---|
| Agent, tools one after another | 7.94 s | 7.92 to 7.99 |
| Agent, `pulse.run_parallel` | 6.74 s | 6.72 to 6.76 |
| Agent, tools marked `early` | 4.28 s | 4.27 to 4.28 |
| One request over an open connection | 0.13 ms | 0.10 to 0.36 |
| Processor time for each piece of streamed text, 900 chats at once | 8.6 µs | 8.4 to 9.9 |
| Peak memory, 900 chats at once | 65 MB | 63 to 65 |
| Size of the program | 0.87 MB | |

These numbers measure Pulse, not a model. The request times include no network distance.

## The agent in the benchmark

The model takes three steps with three tool calls each, and writes one piece of a call every 40 ms. The tools
take 1,000, 300 and 100 ms. An `early` tool starts when its own arguments are complete. The others wait for
the whole reply.

The slowest tool is called first, which is the best case for `early`. If it were called last, `early` would
save almost nothing.

## Repeat the measurement

This needs Blood, Go and Python 3:

```sh
python3 bench/speed/run.py
```
