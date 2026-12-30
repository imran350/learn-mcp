import { z } from "zod";
import { Frame, Notice } from "../shared/frame.tsx";
import { mount } from "../shared/mount.tsx";
import { useToolView } from "../shared/use-tool-view.ts";

/**
 * A starter page, to prove the build and the connection. The next instruction
 * turns it into the real table and uses list_orders' own output schema.
 */
const starterSchema = z.object({ orders: z.array(z.unknown()), matchingOrders: z.number().int() });

function OrdersTable() {
	const { view, context } = useToolView("orders-table", starterSchema);
	return (
		<Frame view={view} context={context} label="orders">
			{({ orders, matchingOrders }) =>
				matchingOrders === 0 ? (
					<Notice title="No orders match.">Try a wider period, or part of the name.</Notice>
				) : (
					<Notice title={`${orders.length} of ${matchingOrders} orders arrived.`}>The table comes next.</Notice>
				)
			}
		</Frame>
	);
}

mount(<OrdersTable />);
