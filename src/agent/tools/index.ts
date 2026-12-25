import type { ToolDefinition } from "../../server/llm"
import type { Shop } from "../../server/shop/api"

// The agent's tools: what the model is told about them, and the one place
// that runs them. Verify runs hidden tests against this contract.
//
// tools: ToolDefinition[]  (the OpenAI function-tool format, see src/server/llm.ts)
//   find_customer { email }
//   list_orders   { customerId }
//   get_order     { orderId }
//   get_shipment  { orderId }
//   get_payment   { orderId }
//   get_refunds   { orderId }
//   Each has a description, typed parameters, and every argument above in
//   `required`. Order ids look like "FH-100231" (FH-, then 6 digits);
//   customer ids look like "C-0134" (C-, then 4 digits).
//
// runTool(name, rawArgs, shop): Promise<ToolResult>
//   - rawArgs is the JSON string the model sent.
//   - Arguments are checked against the tool's schema before the shop is
//     called. A bad call never reaches the shop.
//   - Never throws. Every failure comes back as { ok: false, error }:
//       "unknown_tool"       no tool with that name
//       "invalid_arguments"  not a JSON object, a required argument missing
//                            or of the wrong type, an argument the tool
//                            doesn't take, an email that isn't an email
//                            address, an order id that isn't FH- followed
//                            by 6 digits, or a customer id that isn't C-
//                            followed by 4 digits
//       "tool_failed"        the shop threw (its message says why), such as
//                            a well-formed order id it doesn't know
//                            (FH-999999): that is the shop's to refuse
//   - On success, { ok: true, data } with what the shop returned.
//   RD-204: a timeout or server error is retried (see
//   reliability/retry.ts) before it becomes "tool_failed".

export type ToolErrorCode = "unknown_tool" | "invalid_arguments" | "tool_failed"

export type ToolResult =
  | { ok: true; data: unknown }
  | { ok: false; error: { code: ToolErrorCode; message: string } }

const ORDER_ID = 'The order id: "FH-" followed by 6 digits, e.g. "FH-100231".'

export const tools: ToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "find_customer",
      description:
        "Find a HomeShop customer by their email address. Returns the customer, including the customer id that list_orders needs. Use this first when you only know the customer's email.",
      parameters: {
        type: "object",
        properties: {
          email: { type: "string", description: 'The customer\'s email address, e.g. "jane@example.com".' },
        },
        required: ["email"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_orders",
      description:
        "List all orders placed by one HomeShop customer. Use this to find the right order id when the customer hasn't given one. Needs the customer id from find_customer.",
      parameters: {
        type: "object",
        properties: {
          customerId: { type: "string", description: 'The customer id: "C-" followed by 4 digits, e.g. "C-0134".' },
        },
        required: ["customerId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_order",
      description:
        "Look up one HomeShop order by its id. Returns the item, total, status and days since delivery. Use this first once you have an order id: to confirm which order the customer means, answer what they bought, what it cost and its status, or check how long ago it was delivered, for example for a return.",
      parameters: {
        type: "object",
        properties: {
          orderId: { type: "string", description: ORDER_ID },
        },
        required: ["orderId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_shipment",
      description:
        "Look up the shipment for one HomeShop order. Use this for questions about delivery, tracking or where a parcel is.",
      parameters: {
        type: "object",
        properties: {
          orderId: { type: "string", description: ORDER_ID },
        },
        required: ["orderId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_payment",
      description:
        "Look up the payment for one HomeShop order. Use this for questions about how much was charged and how it was paid.",
      parameters: {
        type: "object",
        properties: {
          orderId: { type: "string", description: ORDER_ID },
        },
        required: ["orderId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_refunds",
      description:
        "Look up the refunds for one HomeShop order. Use this to check whether money has already been returned before promising a refund.",
      parameters: {
        type: "object",
        properties: {
          orderId: { type: "string", description: ORDER_ID },
        },
        required: ["orderId"],
        additionalProperties: false,
      },
    },
  },
]

// The arguments each tool takes, after parseArgs has checked them.
type ArgsByTool = {
  find_customer: { email: string }
  list_orders: { customerId: string }
  get_order: { orderId: string }
  get_shipment: { orderId: string }
  get_payment: { orderId: string }
  get_refunds: { orderId: string }
}
type ToolName = keyof ArgsByTool

// The parts of a tool's parameter schema that runTool checks against.
type ArgsSchema = {
  properties: Record<string, { type: string }>
  required: string[]
}

// Format rules the schema's `type` can't express, keyed by argument name.
const formats: Record<string, { pattern: RegExp; hint: string }> = {
  email: { pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, hint: "an email address" },
  orderId: { pattern: /^FH-\d{6}$/, hint: 'an order id like "FH-100231"' },
  customerId: { pattern: /^C-\d{4}$/, hint: 'a customer id like "C-0134"' },
}

// How each tool calls the shop. Each handler sees only its own tool's
// arguments, and a tool in ArgsByTool without a handler is a type error.
const handlers: { [N in ToolName]: (args: ArgsByTool[N], shop: Shop) => Promise<unknown> } = {
  find_customer: (args, shop) => shop.findCustomer({ email: args.email }),
  list_orders: (args, shop) => shop.listOrders({ customerId: args.customerId }),
  get_order: (args, shop) => shop.getOrder({ orderId: args.orderId }),
  get_shipment: (args, shop) => shop.getShipment({ orderId: args.orderId }),
  get_payment: (args, shop) => shop.getPayment({ orderId: args.orderId }),
  get_refunds: (args, shop) => shop.getRefunds({ orderId: args.orderId }),
}

function hasHandler(name: string): name is ToolName {
  return Object.hasOwn(handlers, name)
}

// Generic, so TypeScript can match each tool's name to its own arguments.
function callHandler<N extends ToolName>(name: N, args: ArgsByTool[N], shop: Shop): Promise<unknown> {
  return handlers[name](args, shop)
}

function fail(code: ToolErrorCode, message: string): ToolResult {
  return { ok: false, error: { code, message } }
}

// Returns the parsed arguments, or a string saying what is wrong with them.
function parseArgs(rawArgs: string, schema: ArgsSchema): Record<string, unknown> | string {
  let args: unknown
  try {
    args = JSON.parse(rawArgs)
  } catch {
    return "Arguments are not valid JSON."
  }
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    return "Arguments must be a JSON object."
  }

  const given = args as Record<string, unknown>

  // Every key must be one the tool declares.
  const extra = Object.keys(given).find((key) => !Object.hasOwn(schema.properties, key))
  if (extra !== undefined) {
    const allowed = Object.keys(schema.properties).join(", ")
    return `Unexpected argument "${extra}". This tool takes: ${allowed}.`
  }

  for (const [key, { type }] of Object.entries(schema.properties)) {
    const value = given[key]
    if (value === undefined) {
      if (schema.required.includes(key)) return `Missing required argument "${key}".`
      continue
    }
    if (typeof value !== type) return `"${key}" must be a ${type}.`

    const format = formats[key]
    if (format && !format.pattern.test(String(value))) return `"${key}" must be ${format.hint}.`
  }
  return given
}

// The shop's reason for failing, whatever it threw.
function shopMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === "string" && error) return error
  return "The shop call failed."
}

export async function runTool(name: string, rawArgs: string, shop: Shop): Promise<ToolResult> {
  const tool = tools.find((t) => t.function.name === name)
  if (!tool) return fail("unknown_tool", `There is no tool named "${name}".`)

  if (!hasHandler(name)) return fail("tool_failed", `Tool "${name}" has no shop handler. This is a bug in runTool, not the shop.`)

  const args = parseArgs(rawArgs, tool.function.parameters as ArgsSchema)
  if (typeof args === "string") return fail("invalid_arguments", args)

  try {
    // `await` here, not just `return`, so a rejected promise lands in the catch.
    // parseArgs has checked args against this tool's schema, so this is the
    // one place the checked shape is trusted.
    return { ok: true, data: await callHandler(name, args as ArgsByTool[typeof name], shop) }
  } catch (error) {
    return fail("tool_failed", shopMessage(error))
  }
}