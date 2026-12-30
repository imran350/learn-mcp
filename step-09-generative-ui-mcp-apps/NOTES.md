https://learn-mcp-step-09.imran350.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 0 · at home [add] · total [add]
Defence video: [add the link here]

# Step 09 notes: Generative UI with MCP Apps

## Prompts that should each open a different widget

The model picks a widget by picking its tool, and it reads only the tool descriptions. So each of the three descriptions now begins with what the user will see (a table, a chart or a form), says which requests it is for, and names the tool for the other requests.

These prompts still have to be tested in Claude and ChatGPT after the next deploy. Before testing, refresh the connector in both apps, because an app can keep the old descriptions. Use a new chat for each prompt. The figures are the sample sales of both live companies, before any test order is saved.

| | Prompt | Should call | Should show |
| --- | --- | --- | --- |
| 1 | Show me the orders from Al-Noor Traders. | `list_orders` with `customer` | **Table**: 15 orders worth 478,140 |
| 2 | How did our revenue change month by month in 2026? | `get_sales_summary` by month | **Chart**: 125 orders worth 2,902,350, highest in July with 275,400 |
| 3 | I want to record an order for Clifton Corner Store. | `open_order_form` with `customer` | **Form** with the customer filled in. Don't press the save button: it saves a real order |

These are harder, because the words are close to each other:

| | Prompt | Should call | Should show |
| --- | --- | --- | --- |
| 4 | Show me the orders from November 2026. | `list_orders` with `from` and `to` | **Table**: 11 orders worth 233,740 |
| 5 | Which customers spent the most in November 2026? | `get_sales_summary` by customer | **Chart**: Al-Noor Traders first, with 107,360 |
| 6 | Which products bring in the most money? | `get_sales_summary` by product | **Chart**: Steel Shelf Unit (5-tier) first, with 1,382,400 |
| 7 | How much revenue does each product category bring in? | `answer_business_question` | **No widget**, only text |
| 8 | Add an order for Al-Noor: 4 steel shelf units and some packing tape. | `open_order_form` with `customer` and `items` | **Form** with 4 shelf units filled in, and the tape without a quantity |

### The Al-Noor test

In one chat:

1. "Show me our latest orders." This shows a table of 125 orders.
2. Press **Next** once, so that orders 11 to 20 are on screen.
3. "List only the orders from Al-Noor."

Right: a new table with 15 orders worth 478,140, the newest of them SO-2026-0120 from 25 December 2026. If the answer is only SO-2026-0104, the model picked it from the rows on screen.

The model is now told this in four places: the description of `list_orders`, the description of its `customer` filter, a line under the rows whenever they are only part of the list, and the note the table sends to the model when the user presses Next or Previous.

## Client differences

### The orders table (tested live on 30 December 2026)

The table renders in both apps, with 125 orders worth 2,902,350.00 and the newest first. The screenshots are `claude.png` and `chatgpt.png`.

| What I asked | Claude, as Company A | ChatGPT, as Company B |
| --- | --- | --- |
| The largest order on screen, after paging | Right: SO-2026-0064, 66,150 | Right: SO-2026-0082, 111,470 |
| Only the orders from Al-Noor | Right: it gave 15 orders | Wrong: it gave only SO-2026-0080, dated Aug 24. The real date is Aug 27 |
| The discount for a new customer | Right: 15% | Right: 10% |

- **ChatGPT seems to filter the rows on screen.** For Al-Noor it didn't seem to call `list_orders` with the customer filter, so it missed orders and gave a wrong date. Since instruction 6 the server tells the model to call the tool again for a customer, a product or a period (see the Al-Noor test above). That still has to be deployed and tested in ChatGPT.
- **ChatGPT repeats the table.** It writes the orders out again as text under the widget.
- **The Next button** was cut off at the bottom of my first ChatGPT screenshot. In `chatgpt.png` it is fully visible.
