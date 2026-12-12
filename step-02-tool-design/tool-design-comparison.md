# Good tool, bad tool: `create_note` vs `save`

The same job, saving a note to KV, written two ways:

- **Good:** [`src/tools/create-note.ts`](src/tools/create-note.ts), registered by the server.
- **Bad:** [`src/examples/bad-create-note.ts`](src/examples/bad-create-note.ts), never registered. It exists only to compare.

The model never sees your code. It sees only what `tools/list` sends: the name, title, description, input schema and annotations. It chooses which tool to call, and what arguments to pass, from that alone. So every difference below changes how the model behaves.

## Side by side

| What the model sees | Good: `create_note` | Bad: `save` |
| --- | --- | --- |
| Name | Says the action and the thing: create a note | "Save" what? A note, a file, a setting, a draft order? |
| Title | "Create a note" | None, so the client shows the raw name |
| Description | What it does, when to use it ("note, remember, write down or save"), and what it can't do (edit a note) | None |
| Inputs | `title` (1 to 120 characters), `body` (1 to 5,000), each with a description and an example | One `text` field of any length, with no description |
| Category | An enum of five values, defaulting to `general` | A free-text `type`, valid values unknown |
| Annotations | Not read-only, not destructive, not idempotent | None, so clients must assume the worst |
| Reply | "Saved note … with ID note_…" plus structured content | `ok` |
| Bad input | A clear error naming the field and the allowed values | A thrown `bad type` |

## Why the good version gets called correctly more often

1. **The right tool gets picked.** Faced with "remember that Al-Noor wants 200 cartons", the model compares descriptions. `create_note` names that exact intent; `save` has nothing to match. Once the server has several tools (step 10 adds skills, later steps add orders), a vague name like `save` gets confused with its neighbours, or skipped.
2. **The arguments are right on the first try.** The schema is part of the prompt. Length limits, descriptions and an example title tell the model what a good title looks like. The enum lists every category, so the model chooses from the list instead of guessing `"client"` or `"Customer"`. With `save`, the model has to guess what `type` accepts and whether `text` should hold a title or the whole note.
3. **Mistakes can be fixed.** If the model sends a bad category to `create_note`, the error lists the allowed values and the next call works. The bad tool throws `bad type`, and the model has no idea which value would be accepted, so it retries blindly or gives up.
4. **The next call works.** `create_note` returns the new ID, so "now delete that note" can go straight to `delete_note`. After `ok`, the model has nothing to refer to and must search, or worse, invent an ID.
5. **Clients treat it safely.** Clear annotations let Claude and ChatGPT decide when to ask the user before a call runs. With none, a client either asks every time, which annoys the user, or doesn't know the tool writes data.
6. **The data stays usable.** The good schema keeps a short title apart from the body, so `list_notes` stays readable and small. The bad one uses the whole text as the title, and nothing stops a 50,000-character title from filling the model's context on every list.

## Try it yourself

Register `registerBadCreateNote` in `server.ts` for a moment, run `npm run dev`, and look at both tools in the MCP Inspector. Compare the descriptions and input schemas you see. Then ask Claude "note that Al-Noor wants a quote for 200 cartons, it's about a customer" and see which tool it picks and what it sends. Remove the registration before you deploy.
