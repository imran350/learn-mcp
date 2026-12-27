https://learn-mcp-step-02.imran350.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 0 · at home 1.5 · total 1.5

# Step 02: Tool design, notes

Deployed as the Worker `learn-mcp-step-02`, with the notes in the KV namespace `learn-mcp-step-02-notes`. Screenshots: [claude.png](claude.png) and [chatgpt.png](chatgpt.png).

## What the tools do

| Tool | What it does | Annotations |
| --- | --- | --- |
| `list_notes` | Lists notes a page at a time (ID, title, category, date, no text), with a cursor for more | read-only, idempotent |
| `get_note` | Reads one note in full by its ID | read-only, idempotent |
| `create_note` | Saves a new note with a title, text and category, and returns its ID | not idempotent: two calls save two notes |
| `delete_note` | Permanently deletes one note by its ID and names what it deleted | destructive, idempotent |

## My decisions

- **Schemas.** One Zod 4 schema per input and output, in `src/notes.ts` and each tool file. Inputs are tight:
  - a title of 1 to 120 characters and a body of 1 to 5,000;
  - a `limit` of 1 to 50;
  - a category from the enum customer, order, supplier, product or general;
  - an ID that must match `note_` plus 32 hex characters, so made-up IDs are rejected before KV is touched.

  Every field has a description, because the schema is part of what the model reads.
- **Descriptions.** Each says what the tool does, when to use it, and when to use a sibling tool instead, for example "If you only know the note's title, call list_notes first".
- **Replies.** Every tool returns a short text summary plus `structuredContent` matching its `outputSchema`. `create_note` returns the new ID, so the model can read or delete the note next.
- **Annotations.** Every tool sets `readOnlyHint`, `destructiveHint`, `idempotentHint` and `openWorldHint: false`. They are hints to Claude and ChatGPT, which use them to decide when to ask me first, as they do before `delete_note`. They don't enforce anything, so the server still checks every input itself.
- **Errors.** Nothing throws to the model. Each error says what went wrong and what to do next:

  | Problem | What the model is told |
  | --- | --- |
  | Invalid input | The field and the rule it broke (the SDK's schema check) |
  | Unknown ID | Call `list_notes` |
  | Damaged stored note | It can still be removed with `delete_note` |
  | Bad cursor | Start again without one |
  | KV failure | A plain message, with the real error logged. Reads say "try again"; writes say to check first, so a note isn't saved twice |

- **KV, not memory.** Cloudflare runs many copies of the Worker and stops them at will, so notes kept in a variable would vanish or differ between calls. Each note is stored in KV under the key `note:<id>`. Its title, category and date are also saved as KV metadata, so `list_notes` never reads note bodies. KV can take up to a minute to show a change in other regions, which is fine for notes.

## Run, test and deploy

From inside `step-02-tool-design/`:

```bash
npm install
npm run dev        # local Worker with a simulated KV; add /mcp to the URL it prints
npm run typecheck  # cf workers types && tsc
npm test           # 10 tests in the Workers runtime: round trip, bad input, damaged note, cursor, 20 concurrent creates, 404
npm run deploy     # cf deploy, publishes learn-mcp-step-02
```

Test the local `/mcp` endpoint in the MCP Inspector before deploying.

## Good tool, bad tool

[tool-design-comparison.md](tool-design-comparison.md) compares `create_note` with a deliberately bad `save` tool (`src/examples/bad-create-note.ts`, never registered). It explains why clear names, descriptions, tight schemas and useful replies get the right tool called with the right arguments.

## Reflection

- What I learned: Clear names, descriptions and tight schemas help the model call the right tool. Annotations are hints, not security.
- What was hard: Idempotency — create_note twice makes two notes, delete_note twice gives the same result.
- What I will learn next: MCP resources and prompts, KV versus Neon, and Better Auth.