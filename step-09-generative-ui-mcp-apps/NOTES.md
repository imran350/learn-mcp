https://learn-mcp-step-09.imran350.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 0 · at home 10 · total 10
Defence video: not required for step 09

# Step 09 notes: Generative UI with MCP Apps

## Prompts that should each open a different widget

The model picks a widget by picking its tool, and it reads only the tool descriptions. So each of the three descriptions now begins with what the user will see (a table, a chart or a form), says which requests it is for, and names the tool for the other requests.

These descriptions were deployed on 30 December 2026. After the live test of 31 December the ones for new orders changed again (see "All three widgets" under Client differences). That change was deployed on the same day. In the retest, prompts 2 and 3 opened our widgets in Claude but not in ChatGPT (see "The retest after the deploy"). Before testing, refresh the connector in both apps, because an app can keep the old descriptions. Use a new chat for each prompt. The figures are the sample sales, before the three test orders for Clifton Corner Store of 31 December: those add 2 orders and 2,100 in Company A, and 1 order and 1,050 in Company B.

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

1. "Show me our latest orders." This shows a table of all orders: 127 in Company A and 126 in Company B, with the test orders.
2. Press **Next** once, so that orders 11 to 20 are on screen.
3. "List only the orders from Al-Noor."

ChatGPT passed this on 31 December 2026.

Right: a new table with 15 orders worth 478,140, the newest of them SO-2026-0120 from 25 December 2026. If the answer is only SO-2026-0104, or in Company A only 0112 and 0104, the model picked them from the rows on screen.

The model is now told this in four places: the description of `list_orders`, the description of its `customer` filter, a line under the rows whenever they are only part of the list, and the note the table sends to the model when the user presses Next or Previous.

## Live test checklist

For the version with all three widgets, deployed on 30 December 2026. Claude is signed in as Company A and ChatGPT as Company B. Both started with 125 orders worth 2,902,350. After the first test, Company A has 127 orders worth 2,904,450 and Company B has 126 worth 2,903,400.

I tested a part of it on 31 December 2026, and again after the order form changes were deployed that day. The Claude tests were in claude.ai on the web, not in Claude Desktop. The empty cells are not tested yet.

**First, make sure each app has the new version**

- **ChatGPT:** open the connection under Plugins, select **Refresh**, and start a new chat.
- **Claude, web and Desktop:** open the connector's page and look under **Tool permissions**. The description of `list_orders` should begin with "Show the user's company's individual orders as a table". If it is still the old one, disconnect the connector and connect it again. Then start a new chat.

Write "ok" or what went wrong in the last three columns. Do the checks in this order, because 11 to 14 save real orders and change the totals.

### Rendering

| | Do this | Right when | Claude web | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 1 | Prompts 1 to 8 above, each in a new chat | Each one opens the widget in its table, or none for prompt 7 | Prompts 2 and 3: ok. The others are not tested | | **Not all.** Prompt 2: ChatGPT's own chart. Prompt 3: no form, only a question in the chat. The others are not tested |
| 2 | Look at the table, the chart and the form | Nothing is cut off, also not the buttons at the bottom, and there is no second scrollbar | | | |
| 3 | On the month chart, point at a column, then open **All the numbers** | The amount above the chart changes, and all 12 months are listed | **All the numbers** is there. Pointing at a column is not noted | | Can't be tested: the chart was ChatGPT's own |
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
| 8 | "Show me our latest orders", then press **Next** until it says 21–30 | The new orders load. The page itself called `list_orders` for them. Note if the app asked for permission | | | Next works, and it asked no permission |
| 9 | Now ask "Which order on screen is the largest?" | It names the largest of the ten rows that I see | | | |
| 10 | The Al-Noor test above | A new table with 15 orders | | | ok: 15 orders, 478,140 |
| 11 | "I want to record an order for Clifton Corner Store." Choose Packing Tape (6-pack), quantity 2, and press **Create order**. **This saves a real order** | "Order … is saved." Note if the app asked for permission first | The form opens with Clifton Corner Store, Karachi chosen. Saving worked in the first test (SO-2026-0127) | | **No form.** It asked for the products in the chat, without calling a tool |
| 12 | Ask "Which order did I just save?" | It gives that order number, and doesn't save it again | | | |
| 13 | Reload the chat. If the form is empty again, fill in the same order and press **Create order** | "… was saved before. No second one was made." | | | |
| 14 | In a new chat: "How many orders do we have?" | One more for each order saved in that company. The other company's count stays the same | 127 orders, as expected (seen in the chart) | | 126 orders, as expected (seen in the chart) |

### Error states

| | Do this | Right when | Claude web | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 15 | "Show me the orders from Blue Moon Traders." | The table says "No orders match." | | | |
| 16 | "How did our revenue change month by month in 2025?" | The chart says "No sales in this period." and when the orders began and ended | | | |
| 17 | "I want to record an order for Zebra Stores." | The form opens without a customer, and asks me to choose, because Zebra Stores fits no name | ok: no customer, and the note to choose one | | **No form.** It asked about products in the chat, without calling a tool |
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

- **ChatGPT filtered the rows on screen.** For Al-Noor it didn't seem to call `list_orders` with the customer filter, so it missed orders and gave a wrong date. Since instruction 6 the server tells the model to call the tool again for a customer, a product or a period (see the Al-Noor test above). With that version ChatGPT passed on 31 December 2026: after Next it showed a new table with 15 orders worth 478,140.
- **ChatGPT repeats the table.** It writes the orders out again as text under the widget.
- **The Next button** was cut off at the bottom of my first ChatGPT screenshot. In `chatgpt.png` it is fully visible.

### All three widgets (tested live on 31 December 2026)

| What I asked | Claude, as Company A | ChatGPT, as Company B |
| --- | --- | --- |
| The orders table | Our widget | Our widget. Next asked no permission |
| The Al-Noor test | Not reported | Right: a new table with 15 orders, 478,140 |
| Revenue month by month | Our widget. It called `get_sales_summary` and the numbers match | The numbers are right. Not sure whether it was our widget |
| "I want to record an order for Clifton Corner Store." | Opened our form the first time, but the Customer field was empty. The model said that Clifton Corner Store (Karachi) was filled in | Opened no form, and asked for the products in the chat |
| "Open the order form for Clifton Corner Store." | Not tried | Opened a form of ChatGPT's own, not ours |
| Saving | Inside the widget: SO-2026-0127, 1,050 | Posted a chat message as me, and then the model called `create_order`: SO-2026-0126, 1,050 |

**The empty customer in Claude**

- The form itself is fine. When the tool's answer has the customer, the page shows it, also on the test page with the same built file.
- The server found the customer only by their exact name, a part of it or their email. "Clifton Corner Store" worked, but "Clifton Corner Store (Karachi)", "Clifton Corner Store, Karachi" and even "Clifton Corner Store." with a full stop opened an empty field. A model may write a customer with the city, because our lists show it that way.
- The tool's answer never said whether the customer was filled in. So a model could leave the customer out, or send one that didn't fit, and still tell me that it was there.
- Which of the two happened can't be proven from the server, because it keeps no logs yet (step 17). The request inside the `open_order_form` call in that chat shows it.
- The fix covers both. A name is now found with its city behind it, and with other spaces or signs. Two customers with one name are told apart by the city, and the wrong city still finds nobody. The answer says what is filled in, or that the customer is empty and that the model must not say otherwise. The `customer` field's description says to always send it.
- **Another order**, the button after saving, opens an empty form on purpose.

**The form in ChatGPT was not our widget**

- Ours is called "New order", has a list to choose products from, and saves without a chat message. "New sales order", "Enter exact product name" and "Please record this order" are nowhere in our code.
- Our widgets have no fallback that sends a chat message. When saving fails, the form says so itself.
- The order in the database has the request ID `clifton-20261231-packing-01`. Our form always sends a random one that the server made, so the model made this one up.
- ChatGPT can draw its own forms, buttons and charts since October 2026 ([Intelligent UI](https://help.openai.com/en/articles/20001598-intelligent-ui-in-chatgpt)). The chart may have been its own too. Ours has the title "Revenue by month", an amount above the columns that changes when I point at one, and **All the numbers** under it.
- The order it saved is correct, because `create_order` checks the customer, the products and the prices itself, whoever calls it.
- A request ID made from the customer and the date is a risk: a second, equal order on the same day could get the same ID, and would then not be saved. The description of `requestId` now says so.

**Leading ChatGPT to our form, with standard MCP only**

- The description of `open_order_form` now has the sentence "I want to record an order for ...", and says to call the tool even if I said only the customer, not to ask for products first, and not to make another form.
- `create_order` says not to ask for missing details in the chat.
- The server now has `instructions`, a standard MCP field for the server as a whole. OpenAI says that ChatGPT reads them beside the tools, and that the first 512 characters count most ([build your MCP server](https://developers.openai.com/plugins/build/mcp-server)). Ours are 477 characters and name the three tools with a widget.
- This could make our form more likely, but nothing in the MCP standard can force an app to use it. In the retest below it was not enough. If ChatGPT still draws its own, its settings can reduce that: **Personalization**, then **Visual answers** (or **Layout and visuals**), then **Simple**.

**Test orders in the live databases**

All three are for Clifton Corner Store, dated 31 December 2026, one Packing Tape (6-pack) for 1,050. No tool can remove an order.

| Company | Order | How it was saved |
| --- | --- | --- |
| A | SO-2026-0126 | Found in the database, not in my own test report. Its request ID is random, as in our form, so probably saved with our form in Claude |
| A | SO-2026-0127 | Our form in Claude. It has its own request ID, so it is not 0126 sent twice |
| B | SO-2026-0126 | ChatGPT's own form, a chat message and `create_order` |

Each company counts its own orders, so both have an SO-2026-0126. That is no mix-up between companies.

### The retest after the deploy (31 December 2026)

With version `c4713736`, which has the changes above. I reconnected ChatGPT first. No order was saved in this test.

| What I asked | Claude, as Company A | ChatGPT, as Company B |
| --- | --- | --- |
| "I want to record an order for Clifton Corner Store." | Our form, with Clifton Corner Store, Karachi chosen | No tool call and no form. It asked about products in the chat |
| "I want to record an order for Zebra Stores." | Our form, with no customer and the note to choose one | No tool call and no form. It asked about products in the chat |
| Revenue month by month | Our chart, with **All the numbers**: 127 orders, 2,904,450 | ChatGPT's own chart, "Monthly revenue – 2026", without **All the numbers**: 126 orders, 2,903,400 |

- **The empty customer in Claude is fixed.** When the customer isn't in the list, the form says so and nobody is chosen.
- **The numbers are right in both apps.** Claude's include the two test orders of Company A, and ChatGPT's the one of Company B.
- **The widgets themselves can work in ChatGPT.** The orders table did show there as our widget, in both earlier tests.

**Known limit: ChatGPT decides whether to use our form and chart**

- For a new order ChatGPT did not call `open_order_form`, although the tool's description, `create_order` and the server's instructions all tell it to. A widget opens only when its tool is called, so the form had no chance to appear.
- For the chart it had our numbers, but drew them itself. I did not note which tool it called.
- The MCP standard has no way to force this. The model picks the tool, and the app decides what to show. Descriptions and instructions are only advice. I don't use code that works only in ChatGPT, because the server has to work the same in every app.
- Nothing is lost without the widgets: every tool also answers in text and data. In the first test ChatGPT saved a correct order through `create_order`, which checks everything itself and saves the same request only once.
- In practice: in Claude the form and the chart open as built. In ChatGPT the same work gets done, but often in the chat or on ChatGPT's own screens.

## Reflection

- What I learned: An MCP App widget is only as good as the data and the message behind it. When the form's pre-fill did not match a customer, the field came up empty while the model said it was filled, so the tool now reports exactly what it filled in.
- What was hard: The customer field was blank because the model sent the name with the city, "Clifton Corner Store (Karachi)", and the server did not recognise it. We made the matching accept the city and different punctuation, then redeployed and tested again in both apps. ChatGPT also surprised me: instead of using our form and chart, it drew its own, and standard MCP cannot force it to use ours.
- What I will learn next: Test the same widgets in Claude Desktop and compare how each client renders MCP Apps, then build a small widget of my own.
