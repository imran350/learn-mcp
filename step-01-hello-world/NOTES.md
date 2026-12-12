https://learn-mcp-step-01.imran350.workers.dev/mcp

# Step 01 notes: Hello World MCP server

A stateless remote MCP server on Cloudflare Workers with two read-only tools:

- `greet` takes a required `name` and returns a greeting.
- `get_time` takes an optional IANA `timezone` (UTC if left out) and returns the current time, or a clear error for an unknown timezone.

`src/index.ts` creates the `createMcpHandler` handler once, and `src/server.ts` builds a new `McpServer` for every request, so nothing about a request is kept between requests.

## Run it locally

Run every command from inside `step-01-hello-world/`.

```bash
npm install
npm run dev
```

The server runs at `http://localhost:5173/mcp`. To inspect it, open the MCP Inspector in another terminal and connect to that URL with the Streamable HTTP transport:

```bash
npx @modelcontextprotocol/inspector@2.19.0
```

Or call it from the command line:

```bash
npx @modelcontextprotocol/inspector@2.19.0 --cli http://localhost:5173/mcp --method tools/list
npx @modelcontextprotocol/inspector@2.19.0 --cli http://localhost:5173/mcp --method tools/call --tool-name greet --tool-arg name=Ayesha
```

If `npm run dev` says it found another Vite dev process, an old dev server is still running on port 5173. Stop it first.

## Test it

```bash
npm run typecheck
npm test
```

`typecheck` generates the Worker types with `cf workers types`, then runs `tsc`. `npm test` runs Vitest inside the Workers runtime with `@cloudflare/vitest-plugin`. It sends 20 concurrent `greet` calls with different names and checks that each reply has its own name, which proves the server keeps no shared state. It also checks that paths other than `/mcp` return 404.

## Deploy it

```bash
npx cf auth login
npm run deploy
```

Sign in once, approving in the browser. Your account needs a workers.dev subdomain, which you set once in the Cloudflare dashboard. `npm run deploy` runs `cf deploy`, which publishes the Worker `learn-mcp-step-01` at the URL at the top of this file. A brand-new subdomain can take a minute before HTTPS works.

## Connect it

- **Claude:** go to **Customize → Connectors**, then **+ Add → Add custom connector**. Paste the URL above and choose **No sign-in**.
- **ChatGPT:** go to **Plugins**, then **+ → Add custom MCP server**. Use the URL above with **No authentication**, then **Create as a plugin** and install it.

## Reflection

- What I learned: I learned how a stateless remote MCP server works on Cloudflare Workers. My server has two read-only tools: greet, which takes a required name, and get_time, which takes an optional timezone. A new McpServer is built for every request, so no information is shared between requests. I also learned how to run the server locally, inspect it with the MCP Inspector, test it, and deploy it to a public workers.dev URL.
- What was hard: Understanding stateless behaviour was the hardest part for me, especially why a new server is created for every request. The test with 20 concurrent greet calls helped me understand it, because each reply came back with its own name. Checking that other paths return 404 also made the /mcp endpoint clearer for me.
- What I will learn next on my own: I will learn MCP in more detail, especially tools, resources, prompts and the client-server relationship. I also want to understand TypeScript types with zod, and Cloudflare Workers deployment and secrets, before moving to the next step.