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
//   customer ids look like "C-0134".
//
// runTool(name, rawArgs, shop): Promise<ToolResult>
//   - rawArgs is the JSON string the model sent.
//   - Arguments are checked against the tool's schema before the shop is
//     called. A bad call never reaches the shop.
//   - Never throws. Every failure comes back as { ok: false, error }:
//       "unknown_tool"       no tool with that name
//       "invalid_arguments"  not a JSON object, a required argument missing
//                            or of the wrong type, an email that isn't an
//                            email address, or an order id that isn't
//                            FH- followed by 6 digits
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

export const tools: ToolDefinition[] = [
  
{
  "type": "function",
  "function": {
    "name": "find_customer",
    "description": "Call this tool when you need to search for customer by its email",
    "parameters": {
      "type": "object",
      "properties": {
        "email": { "type": "string", "description": "customer email" }
      },
      "required": ["email"]
    }
  }
},{
  "type": "function",
  "function": {
    "name": "list_orders",
    "description": "Call this tool when you need to list the orders available in the shop by customer Id",
    "parameters": {
      "type": "object",
      "properties": {
        "customerId": { "type": "string", "description": "customer ids look like \"C-0134\"" }
      },
      "required": ["customerId"]
    }
  }
},{
  "type": "function",
  "function": {
    "name": "get_order",
    "description": "Call this tool when you need to look up one HomeShop order by its id. Returns the item, total, status and days since delivery.",
    "parameters": {
      "type": "object",
      "properties": {
        "orderId": { "type": "string", "description": "Order ids look like  \"FH-100231 \" (FH-, then 6 digits)" }
      },
      "required": ["orderId"]
    }
  }
},{
  "type": "function",
  "function": {
    "name": "get_shipment",
    "description": "Call this tool when you need to look up one HomeShop shipment by order id. Returns the shipement",
    "parameters": {
      "type": "object",
      "properties": {
        "orderId": { "type": "string", "description": "Order ids look like  \"FH-100231 \" (FH-, then 6 digits)" }
      },
      "required": ["orderId"]
    }
  }
},{
  "type": "function",
  "function": {
    "name": "get_payment",
    "description": "Call this tool when you need to look up one HomeShop payment by order id. Returns that one payment",
    "parameters": {
      "type": "object",
      "properties": {
        "orderId": { "type": "string", "description": "Order ids look like  \"FH-100231 \" (FH-, then 6 digits)" }
      },
      "required": ["orderId"]
    }
  }
},{
  "type": "function",
  "function": {
    "name": "get_refunds",
    "description": "Call this tool when you need to look up one HomeShop refund by order id. Returns the refund",
    "parameters": {
      "type": "object",
      "properties": {
        "orderId": { "type": "string", "description": "Order ids look like  \"FH-100231 \" (FH-, then 6 digits)" }
      },
      "required": ["orderId"]
    }
  }
}
]

// Every argument the tools take. parseArgs guarantees the ones a tool requires.
type ToolArgs = { email: string; customerId: string; orderId: string }

// The parts of a tool's parameter schema that runTool checks against.
type ArgsSchema = {
  properties: Record<string, { type: string }>
  required: string[]
  additionalProperties?: boolean
}

// Format rules the schema's `type` can't express, keyed by argument name.
const formats: Record<string, { pattern: RegExp; hint: string }> = {
  email: { pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, hint: "an email address" },
  orderId: { pattern: /^FH-\d{6}$/, hint: 'an order id like "FH-100231"' },
  customerId: { pattern: /^C-\d{4}$/, hint: 'a customer id like "C-0134"' },
}

function fail(code: ToolErrorCode, message: string): ToolResult {
  return { ok: false, error: { code, message } }
}

// Returns the parsed arguments, or a string saying what is wrong with them.
function parseArgs(rawArgs: string, schema: ArgsSchema): ToolArgs | string {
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

  // Reject keys the tool doesn't declare, when its schema says so.
  if (schema.additionalProperties === false) {
    const extra = Object.keys(given).find((key) => !Object.hasOwn(schema.properties, key))
    if (extra !== undefined) {
      const allowed = Object.keys(schema.properties).join(", ")
      return `Unexpected argument "${extra}". This tool takes: ${allowed}.`
    }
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
  return given as ToolArgs
}

function callShop(name: string, args: ToolArgs, shop: Shop): unknown {
  switch (name) {
    case "find_customer":
      return shop.findCustomer({ email: args.email })
    case "list_orders":
      return shop.listOrders({ customerId: args.customerId })
    case "get_order":
      return shop.getOrder({ orderId: args.orderId })
    case "get_shipment":
      return shop.getShipment({ orderId: args.orderId })
    case "get_payment":
      return shop.getPayment({ orderId: args.orderId })
    case "get_refunds":
      return shop.getRefunds({ orderId: args.orderId })
    default:
      return fail("unknown_tool", `There is no tool named "${name}".`)
  }
}

export async function runTool(name: string, rawArgs: string, shop: Shop): Promise<ToolResult> {
  const tool = tools.find((t) => t.function.name === name)
  if (!tool) return fail("unknown_tool", `There is no tool named "${name}".`)

  const args = parseArgs(rawArgs, tool.function.parameters as ArgsSchema)
  if (typeof args === "string") return fail("invalid_arguments", args)

  try {
    // `await` here, not just `return`, so a rejected promise lands in the catch.
    return { ok: true, data: await callShop(name, args, shop) }
  } catch (error) {
    return fail("tool_failed", error instanceof Error ? error.message : "The shop call failed.")
  }
}