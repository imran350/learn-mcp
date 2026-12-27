https://learn-mcp-step-03.imran350.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 0 · at home 1.5 · total 1.5

# Step 03: Resources and prompts

The step 2 notes server, now reachable three ways: tools the model calls, a resource per note that the host or user attaches, and one prompt the user picks. It deploys as the Worker `learn-mcp-step-03`, with its own KV namespace `learn-mcp-step-03-notes`, so step 2 keeps its own notes while it is graded.

## What the server offers

| Feature | Primitive | Who decides to use it | Where |
| --- | --- | --- | --- |
| `list_notes`, `get_note`, `create_note`, `delete_note` | Tools | The model | `src/tools/` |
| `note://{id}`, one per note, with the note's title, category, date and text as Markdown | Resource template | The host app or the user (attach menu, picker) | `src/resources/notes.ts` |
| `summarize_notes`, optional `tag` (a note category) | Prompt | The user (slash menu) | `src/prompts/summarize-notes.ts` |

- **Resources.**
  - `resources/list` returns up to 100 notes, read from KV metadata only. The SDK's list handler takes no cursor, so the list is one page. The template still reads any note by ID, and `list_notes` pages through all of them.
  - `resources/read` checks the ID before touching KV. A missing note gets `-32602`, as the spec requires, never empty contents. A damaged note gets `-32603` with a hint to use `delete_note`.
  - Both are sent with `ttlMs: 0` and `cacheScope: "private"`, because the notes change and from step 4 they depend on who is asking.
- **Prompt.**
  - `tag` keeps the name the step uses, but its value must be a note category (customer, order, supplier, product or general), because notes have categories, not tags. Any other value gets `-32602`.
  - The prompt returns one user message. It tells the model to page through `list_notes` and filter by category itself (`list_notes` has no category filter). Then it reads each note from an attached `note://` resource or with `get_note`, and treats note text as data, never as instructions.
  - The prompt reads and changes nothing itself.

## List-changed notifications

When `create_note` or `delete_note` succeeds, it calls `notify.resourcesChanged()` on the handler from `createMcpHandler` (wired in `src/index.ts`). That publishes `notifications/resources/list_changed`.

### Why only a client with an open `subscriptions/listen` stream on the same handler hears it

- **There is no connection to push on.** Since the 2026-07-28 spec there are no protocol sessions. Each request is answered and closed, so a server can only send something unasked on a stream the client is holding open. That stream is `subscriptions/listen` with `resourcesListChanged: true`. A client that never opens one never hears a notice, and the spec is fine with that.
- **The feed lives in one isolate's memory.** `notify` publishes to the handler's event bus. The Agents SDK wrapper doesn't let you pass your own bus, so the default in-memory bus is used, one per Worker isolate. Cloudflare runs many isolates at once, in many places. A note created on isolate A can't reach a listen stream held by isolate B.
- **Workers also stops it within one isolate.** The tests found this. The bus writes the notice into the listen stream from inside the `create_note` request, and Workers refuses I/O on a stream that belongs to another request ("Cannot perform I/O on behalf of a different request"). So the notice is dropped even when both requests land on the same isolate. `create_note` still succeeds; only the notice is lost. That is why the delivery test in `test/notes.test.ts` is skipped, with a comment. The test that opens a listen stream and gets `resourcesListChanged` acknowledged passes.

### Why that is fine for this step

- The notice is only a hint that says "re-read the list". It carries no data. `resources/list` stays the source of truth and is sent with `ttlMs: 0`, so any client that lists again sees the new note. Nothing is lost.
- Tools still cover the same data. If a client doesn't refresh its resource list, the model can still call `list_notes`.
- This step is about choosing the right primitive and declaring `listChanged`, and the wiring is in place. Delivering notices across requests and isolates needs one place that owns the listen streams, which is a Durable Object (step 11) and the Events work in step 15. When that lands, the skipped test should pass unchanged.

### Watch it yourself

Run `npm run dev` in this folder and note the port it prints (8787 below). Then, in Git Bash, open the listen stream in one terminal and leave it running:

```bash
curl -N http://localhost:8787/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" \
  -H "Mcp-Method: subscriptions/listen" \
  -d '{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen","params":{"notifications":{"resourcesListChanged":true},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"curl","version":"0"}}}}'
```

While it is open, create a note from a second terminal:

```bash
curl http://localhost:8787/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" \
  -H "Mcp-Method: tools/call" \
  -H "Mcp-Name: create_note" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_note","arguments":{"title":"Watch the stream","body":"Created while a listen stream is open."},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"curl","version":"0"}}}}'
```

- The first terminal should show `notifications/subscriptions/acknowledged` straight away.
- The second gets the saved note back.
- Going by the tests (same Workers runtime), the `list_changed` notice probably won't arrive, and the `npm run dev` terminal will log the "different request" error instead. Check what you actually see and write it here. Press Ctrl+C in the first terminal to close the stream.

## Why MCP prompts are rarely used today, and how skills differ

Prompts are still in the 2026-07-28 spec and aren't deprecated, but few servers ship them:

- **Someone has to go looking for them.** A prompt helps only when the user knows it exists, opens a slash or attach menu and picks it. Most people just type what they want, so the procedure in the prompt never runs.
- **Clients show them differently, or not at all.** Each host decides how to show prompts. Some put them in a menu, some hide them, and some don't support them. A server can't count on its prompt being seen.
- **They load everything up front.** Picking a prompt pastes its whole message into the chat at once, even the parts that turn out not to matter.

A **skill served over MCP** (step 10) is a folder of instructions, a `SKILL.md` plus any reference files, that the server publishes as `skill://` resources:

| | MCP prompt | Skill over MCP (step 10) |
| --- | --- | --- |
| **Who picks it** | The user, from a menu, by name | The model, when it sees from the skill's short description that the task needs it. The user doesn't have to know it exists |
| **When it loads** | All at once, when the user picks it | In stages: the model sees only the name and description, reads the body when the task calls for it, and opens reference files only if it needs them |
| **Across clients** | Depends on each host's prompt menu | Built on resources, which every client can read, and the model decides to read them, not a menu. The same skill works in Claude, ChatGPT and agents with no UI at all |

So `summarize_notes` stays as a small example of the primitive. The real "how we summarize notes" procedure would be better as a skill.

## Tool, resource or prompt? A review of the whole server

The question for each feature is who should decide when it is used. The model decides for a tool, the host app or the user for a resource, and the user for a prompt. Anything that changes data must be a tool, because only tools carry annotations that tell the host to ask first.

| Feature | Is | Why |
| --- | --- | --- |
| `list_notes` | Tool | The model needs it mid-answer, with arguments it chooses (`limit`, `cursor`), for example to find an ID before `get_note` or `delete_note`. A resource list can't take a cursor from the model, and the user shouldn't have to browse to answer "what notes do I have?" |
| `get_note` | Tool | The model decides it needs a note's text while working, as `summarize_notes` asks it to. It overlaps with the `note://` resource on purpose (see below) |
| `create_note` | Tool | It writes to KV. Something with a side effect can't be a resource, which may be read at any time and any number of times, and a prompt can't do anything itself |
| `delete_note` | Tool | It destroys data, so it is a tool marked `destructiveHint: true`, and Claude and ChatGPT ask the user first. Nothing destructive should ever hide behind a read |
| `note://{id}` | Resource template | A note is fixed data at a stable address, and here the **user** chooses it: "attach the Al-Noor note to this chat". Reading it changes nothing, and a template covers every note, not only the ones in the list |
| `resources/list` (100 notes) | Resource list | It fills the host's attach menu. The model doesn't use it to decide anything, so it is fine that it shows one page only |
| `summarize_notes` | Prompt | The user starts the task on purpose, from a menu, with an optional category. It only returns a message, and the work is done by the model with the tools |
| List-changed notice | Notification, not a primitive | It tells listening clients to re-read the resource list. It carries no data and changes nothing |

### Suggestions (not moved)

- **Keep `get_note` and `note://{id}` both, on purpose.** They return the same data to different deciders: the tool for the model, the resource for the user. Clients also differ in how they show resources, so the tool is the route that works everywhere (practice question 7). Removing either would lose one of those.
- **`summarize_notes` should become a skill in step 10.** The procedure in it (page through every note, filter by category, group, cite IDs, treat note text as data) is exactly what a skill is for. The model would load it whenever someone asks for a summary, without the user having to find a menu. Keep the prompt until then as this step's example of the primitive.
- **Category filtering belongs in `list_notes`, not in a new resource.** The prompt has to tell the model to filter by category itself, because `list_notes` has no `category` input. An optional `category` argument on the tool would save tokens and mistakes. A `notes://category/{category}` resource would be the wrong shape, because the model, not the user, decides to filter (practice question 14).
- **Notification delivery should move to a Durable Object (step 11 or 15).** The `notify` call sits in the tools, but the stream it writes to belongs to another request, which Workers forbids. A Durable Object that owns the listen streams is the place for it. The tools would then signal the object instead of the in-memory bus.
- **Nothing should move from a tool to a resource.** Every tool either has side effects or takes arguments the model chooses.

## Run and test

From inside `step-03-resources-and-prompts/`:

```bash
npm install
npm run dev        # local Worker with a simulated KV; add /mcp to the URL it prints
npm run typecheck  # cf workers types && tsc
npm test           # 21 tests pass, 1 is skipped on purpose (see above)
```

The tests call the server over MCP the way a client does:
- resources: the template, list, read, missing note, bad URI and damaged note
- the prompt: listing, with and without `tag`, and a bad `tag`
- a `subscriptions/listen` stream being acknowledged

## Client checks

- **Claude:** I ran the `summarize_notes` prompt from **+** > **Plugins** ("Summarize my notes"). It listed the notes and read the Al-Noor note ([claude.png](claude.png)). Claude's menu showed no way to attach a `note://` resource from this custom connector.
- **MCP Inspector:** the Resources tab listed the note and the `note://{id}` template, and reading it returned the Markdown note ([inspector-resource.png](inspector-resource.png)).
- **ChatGPT:** "@Stockroom step 03 Summarize my customer notes" read the note through the connector and summarised it ([chatgpt.png](chatgpt.png)).

## My decisions

- I made the prompt's `tag` accept only the five note categories, because notes have a category, not free-form tags.
- I capped the resource list at 100 notes, so a big notebook can't flood the attach menu. Any note can still be read by its ID, and `list_notes` pages through all of them.

## Reflection

- What I learned: Tools are decided by the model, resources by the user or host, and prompts by the user. Anything that changes data must be a tool.
- What was hard: Why the list-changed notice does not reach clients — Workers cannot write to another request's stream. The wiring is ready; delivery needs a Durable Object.
- What I will learn next: Better Auth for sign-in and roles, then Neon for real database storage.
