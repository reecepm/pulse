# Transport

The transport is the code that sends Pulse's HTTP requests. Pulse asks for Blood's `http.Client` capability,
and you choose what provides it with a `provide` line around your program:

```blood
    provide { pulse.curl.Curl, pulse.curl.Client.Curl(pulse.curl.Config {}), pulse.curl.Wire.Curl(pulse.curl.Config {}), std.tasks.PoolTasks } {
```

Provide only what you use:

| Layer | Needed for |
|---|---|
| `pulse.curl.Curl` | The two layers below |
| `pulse.curl.Client.Curl` | Everything that makes HTTP requests, except `pulse.run_all` and live voice |
| `pulse.curl.Wire.Curl` | `pulse.run_all` |
| `std.tasks.PoolTasks` | `pulse.run_parallel` and time limits |

## Why libcurl

Blood has its own TLS, and its documentation says: "early pre-alpha and unaudited. Do not use it in
production." Your API key travels over this connection, so the examples use `pulse.curl`, which is built on
libcurl.

| | Blood's own | libcurl |
|---|---|---|
| Outside audit | None | curl in 2016, 2022 and 2024. The TLS library below it differs by system |
| TLS versions | 1.3 only | 1.2 and 1.3 |
| HTTP/2 and IPv6 | Not in the pooled client | Yes |
| Needs | Nothing | libcurl, and `allow_ffi` for one C file, `pulse/curl/wire.c` |

Source: [curl's audits](https://curl.se/docs/audits.html).

**Live voice does not use libcurl.** It needs a WebSocket, which `pulse.curl` does not have, so your key goes
over Blood's own TLS.

## Settings

`pulse.curl` refuses plain HTTP, except to your own machine. `pulse.curl.Config { allow_http: true }` allows
it everywhere.

TLS 1.2 is the minimum. A server that offers only an older version is refused, and it never gets your key.

`pulse.curl` obeys the proxy settings in the environment: `https_proxy`, `ALL_PROXY` and `no_proxy`. An HTTPS
request goes through the proxy as a tunnel, so the proxy sees the host name but not your key or the text.
Requests to your own machine never use a proxy.

To trust your own certificates, set `ca_file` to a PEM file. On Linux, the system's certificates often come
from the package `ca-certificates`, which a small container image may not have.

## Make the first request faster

A new connection takes at least one round trip before the first byte. `pulse.warm_up(model)` opens the
connection ahead of time, for example when your program starts. It sends no key and costs nothing.

## Use your own transport

A run can be driven without `http.Client`, because `Run` itself does no network work. `Run.next` says what to
do next: send a request, read more, wait, or run tools. You report back with `Run.began`, `Run.feed`,
`Run.ended` or `Run.lost`.

If you only need to replace how `pulse.run_all` sends its requests, implement the smaller interface
`pulse.Wire`. `pulse.Wire.Reactor` is an implementation written in Blood, without libcurl. It uses Blood's TLS
and has no HTTP/2, so each request has its own connection.
