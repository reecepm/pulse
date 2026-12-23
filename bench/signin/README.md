# Sign-in check

This checks MCP sign-in (`pulse.mcp_sign_in`). It starts an MCP server and a sign-in service on your machine,
signs in to them, and then tries a server that lies. It uses the ports 18121 to 18143 and needs Node.js 24
and `blood`. The command installs the npm packages and builds the test program first.

```sh
npm run check
```

The check has three parts:

1. Sign-ins that must work: registering the app, using a registered app or a metadata document, asking for
   more permissions, and renewing a token.
2. Attempts to steal or mix up codes and logins, which must fail.
3. A server that lies about who it is. No secret may reach it.

`npm start` keeps the honest server running, so that you can try `examples/mcp` with it.
