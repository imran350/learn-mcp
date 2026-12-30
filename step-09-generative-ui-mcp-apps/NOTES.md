https://learn-mcp-step-09.imran350.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 0 · at home [add] · total [add]
Defence video: [add the link here]

# Step 09 notes: Generative UI with MCP Apps

## Client differences

### The orders table (tested live on 30 December 2026)

The table renders in both apps, with 125 orders worth 2,902,350.00 and the newest first. The screenshots are `claude.png` and `chatgpt.png`.

| What I asked | Claude, as Company A | ChatGPT, as Company B |
| --- | --- | --- |
| The largest order on screen, after paging | Right: SO-2026-0064, 66,150 | Right: SO-2026-0082, 111,470 |
| Only the orders from Al-Noor | Right: it gave 15 orders | Wrong: it gave only SO-2026-0080, dated Aug 24. The real date is Aug 27 |
| The discount for a new customer | Right: 15% | Right: 10% |

- **ChatGPT seems to filter the rows on screen.** For Al-Noor it didn't seem to call `list_orders` with the customer filter, so it missed orders and gave a wrong date. In instruction 6 the descriptions will tell the model to call the tool again for a customer, a product or a period.
- **ChatGPT repeats the table.** It writes the orders out again as text under the widget.
- **The Next button** was cut off at the bottom of my first ChatGPT screenshot. In `chatgpt.png` it is fully visible.
