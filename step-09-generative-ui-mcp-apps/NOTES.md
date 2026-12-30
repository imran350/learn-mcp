https://learn-mcp-step-09.imran350.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 0 · at home [add] · total [add]
Defence video: [add the link here]

# Step 09 notes: Generative UI with MCP Apps

## Prompts that should each open a different widget

The model picks a widget by picking its tool, and it reads only the tool descriptions. So each of the three descriptions now begins with what the user will see (a table, a chart or a form), says which requests it is for, and names the tool for the other requests.

These descriptions were deployed on 30 December 2026, and the prompts still have to be tested in Claude and ChatGPT. Before testing, refresh the connector in both apps, because an app can keep the old descriptions. Use a new chat for each prompt. The figures are the sample sales of both live companies, before any test order is saved.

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

## Live test checklist

For the version with all three widgets, deployed on 30 December 2026. Claude is signed in as Company A and ChatGPT as Company B. Both start with 125 orders worth 2,902,350.

**First, make sure each app has the new version**

- **ChatGPT:** open the connection under Plugins, select **Refresh**, and start a new chat.
- **Claude, web and Desktop:** open the connector's page and look under **Tool permissions**. The description of `list_orders` should begin with "Show the user's company's individual orders as a table". If it is still the old one, disconnect the connector and connect it again. Then start a new chat.

Write "ok" or what went wrong in the last three columns. Do the checks in this order, because 11 to 14 save real orders and change the totals.

### Rendering

| | Do this | Right when | Claude web | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 1 | Prompts 1 to 8 above, each in a new chat | Each one opens the widget in its table, or none for prompt 7 | | | |
| 2 | Look at the table, the chart and the form | Nothing is cut off, also not the buttons at the bottom, and there is no second scrollbar | | | |
| 3 | On the month chart, point at a column, then open **All the numbers** | The amount above the chart changes, and all 12 months are listed | | | |
| 4 | Make the window as narrow as it goes | The text wraps, and nothing runs off the side | | | |
| 5 | Open the chat from the first live test again | Its old table still opens | | | |

### Theming

| | Do this | Right when | Claude web | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 6 | With the chart on screen, switch the app from light to dark | The chart changes with it, without a reload, and every number is easy to read | | | |
| 7 | In dark mode, open the customer list and the date field of the form | Both are easy to read | | | |

### Tool callbacks

| | Do this | Right when | Claude web | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 8 | "Show me our latest orders", then press **Next** until it says 21–30 of 125 | The new orders load. The page itself called `list_orders` for them. Note if the app asked for permission | | | |
| 9 | Now ask "Which order on screen is the largest?" | It names the largest of the ten rows that I see | | | |
| 10 | The Al-Noor test above | A new table with 15 orders | | | |
| 11 | "I want to record an order for Clifton Corner Store." Choose Packing Tape (6-pack), quantity 2, and press **Create order**. **This saves a real order** | "Order … is saved." Note if the app asked for permission first | | | |
| 12 | Ask "Which order did I just save?" | It gives that order number, and doesn't save it again | | | |
| 13 | Reload the chat. If the form is empty again, fill in the same order and press **Create order** | "… was saved before. No second one was made." | | | |
| 14 | In a new chat: "How many orders do we have?" | One more for each order saved in that company. The other company's count stays the same | | | |

### Error states

| | Do this | Right when | Claude web | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 15 | "Show me the orders from Blue Moon Traders." | The table says "No orders match." | | | |
| 16 | "How did our revenue change month by month in 2025?" | The chart says "No sales in this period." and when the orders began and ended | | | |
| 17 | "I want to record an order for Zebra Stores." | The form opens without a customer, and asks me to choose, because Zebra Stores fits no name | | | |
| 18 | In that form, press **Create order** without a customer | "Choose a customer." Nothing is saved | | | |
| 19 | Show the latest orders, press **Next** once, turn the Wi-Fi off, and press **Next** again (more than once if those orders were already loaded). Then turn it on and press once more | First "The next orders didn't load.", and the rows on screen stay. Then the next ones load | | | |

Three more states are hard to cause in a real chat: a failed tool, a stopped call and a result of the wrong shape. They were checked on the local test page (`npm run widgets:preview`).


## Client differences

### What the two companies document (read on 30 December 2026)

These are differences to expect. The checklist shows whether they are true for this server.

| | Claude | ChatGPT |
| --- | --- | --- |
| New descriptions after a deploy | The connector's page shows the descriptions Claude reads ([testing](https://claude.com/docs/connectors/building/testing)) | Select **Refresh**, then start a new chat ([connect and test](https://developers.openai.com/plugins/deploy/connect-chatgpt)) |
| Asking before a tool that writes | Actions inside a widget are approved like any other action of the connector ([interactive connectors](https://support.claude.com/en/articles/13454812-use-interactive-connectors-in-claude)) | Asks by default for every tool that isn't marked read-only, and can remember the answer for one chat ([developer mode](https://developers.openai.com/api/docs/guides/developer-mode)) |
| Colours | Sends its own colours and its light or dark theme ([theming](https://claude.com/docs/connectors/building/mcp-apps/transparent-theming)) | The pages I read mention only the theme. If it sends no colours, the widgets use ours |
| Font | Offers its own font from another address. These pages may load nothing from elsewhere, so they use a standard font | Not mentioned |
| Height | Fits the widget's height. On a phone it cuts off what is too tall ([design guidelines](https://claude.com/docs/connectors/building/mcp-apps/design-guidelines)) | Not mentioned |
| Extra label | May mark a custom connector as **Unverified**. That is not an error | Not mentioned |
| Looking inside a widget | Desktop: **Help > Troubleshooting > Enable Developer Mode**, then Ctrl+Shift+I ([troubleshooting](https://claude.com/docs/connectors/building/mcp-apps/troubleshooting)). Web: F12 in the browser | F12 in the browser |

The ChatGPT pages I read don't say whether it also asks when a **widget** calls a tool, and in Claude it depends on the permissions I gave the connector. Checks 8 and 11 show what really happens.

### The orders table (tested live on 30 December 2026)

The table renders in both apps, with 125 orders worth 2,902,350.00 and the newest first. The screenshots are `claude.png` and `chatgpt.png`.

| What I asked | Claude, as Company A | ChatGPT, as Company B |
| --- | --- | --- |
| The largest order on screen, after paging | Right: SO-2026-0064, 66,150 | Right: SO-2026-0082, 111,470 |
| Only the orders from Al-Noor | Right: it gave 15 orders | Wrong: it gave only SO-2026-0080, dated Aug 24. The real date is Aug 27 |
| The discount for a new customer | Right: 15% | Right: 10% |

- **ChatGPT seems to filter the rows on screen.** For Al-Noor it didn't seem to call `list_orders` with the customer filter, so it missed orders and gave a wrong date. Since instruction 6 the server tells the model to call the tool again for a customer, a product or a period (see the Al-Noor test above). That was deployed on 30 December 2026 and still has to be tested in ChatGPT.
- **ChatGPT repeats the table.** It writes the orders out again as text under the widget.
- **The Next button** was cut off at the bottom of my first ChatGPT screenshot. In `chatgpt.png` it is fully visible.
