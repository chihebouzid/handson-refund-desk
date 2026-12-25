import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { Shop } from "../../server/shop/api"
import { runTool, tools } from "./index"

type Call = { method: string; args: unknown }

// A fake shop that records every call. By default each method resolves to
// { method, args }; pass `fail` to make every method throw instead.
function fakeShop(fail?: () => Promise<never>) {
  const calls: Call[] = []
  const method = (name: string) => (args: unknown) => {
    calls.push({ method: name, args })
    return fail ? fail() : Promise.resolve({ method: name, args })
  }
  const shop = {
    findCustomer: method("findCustomer"),
    listOrders: method("listOrders"),
    getOrder: method("getOrder"),
    getShipment: method("getShipment"),
    getPayment: method("getPayment"),
    getRefunds: method("getRefunds"),
  } as unknown as Shop
  return { shop, calls }
}

// Runs a call that must be refused before the shop, and returns the error.
async function expectRefused(name: string, rawArgs: string, code: string) {
  const { shop, calls } = fakeShop()
  const result = await runTool(name, rawArgs, shop)
  assert.equal(result.ok, false, `${name} ${rawArgs} should be refused`)
  if (result.ok) return
  assert.equal(result.error.code, code, `${name} ${rawArgs}`)
  assert.notEqual(result.error.message, "")
  assert.deepEqual(calls, [], `${name} ${rawArgs} must not reach the shop`)
  return result.error
}

describe("runTool: one valid call per tool", () => {
  const cases = [
    ["find_customer", { email: "jane@example.com" }, "findCustomer"],
    ["list_orders", { customerId: "C-0134" }, "listOrders"],
    ["get_order", { orderId: "FH-100231" }, "getOrder"],
    ["get_shipment", { orderId: "FH-100231" }, "getShipment"],
    ["get_payment", { orderId: "FH-100231" }, "getPayment"],
    ["get_refunds", { orderId: "FH-100231" }, "getRefunds"],
  ] as const

  for (const [name, args, method] of cases) {
    it(`${name} calls shop.${method} once with its arguments`, async () => {
      const { shop, calls } = fakeShop()
      const result = await runTool(name, JSON.stringify(args), shop)
      assert.deepEqual(result, { ok: true, data: { method, args } })
      assert.deepEqual(calls, [{ method, args }])
    })
  }

  it("covers every tool in the tools list", () => {
    assert.deepEqual(
      tools.map((t) => t.function.name).sort(),
      cases.map(([name]) => name).sort(),
    )
  })
})

describe("runTool: invalid email", () => {
  for (const [why, email] of [
    ["no @", "jane.example.com"],
    ["no domain dot", "jane@example"],
    ["contains a space", "jane doe@example.com"],
    ["empty string", ""],
  ]) {
    it(`refuses an email with ${why}`, async () => {
      await expectRefused("find_customer", JSON.stringify({ email }), "invalid_arguments")
    })
  }

  it("refuses an email that isn't a string", async () => {
    await expectRefused("find_customer", '{"email":42}', "invalid_arguments")
  })
})

describe("runTool: invalid customerId", () => {
  for (const [why, customerId] of [
    ["too few digits", "C-134"],
    ["too many digits", "C-01345"],
    ["lowercase prefix", "c-0134"],
    ["no prefix", "0134"],
  ]) {
    it(`refuses a customer id with ${why}`, async () => {
      await expectRefused("list_orders", JSON.stringify({ customerId }), "invalid_arguments")
    })
  }

  it("refuses a customer id that isn't a string", async () => {
    await expectRefused("list_orders", '{"customerId":134}', "invalid_arguments")
  })
})

describe("runTool: invalid orderId", () => {
  for (const [why, orderId] of [
    ["the old 4-digit format", "1042"],
    ["too few digits", "FH-10023"],
    ["too many digits", "FH-1002311"],
    ["lowercase prefix", "fh-100231"],
    ["trailing whitespace", "FH-100231 "],
  ]) {
    it(`refuses an order id with ${why}`, async () => {
      for (const name of ["get_order", "get_shipment", "get_payment", "get_refunds"]) {
        await expectRefused(name, JSON.stringify({ orderId }), "invalid_arguments")
      }
    })
  }

  it("refuses an order id that isn't a string", async () => {
    await expectRefused("get_order", '{"orderId":100231}', "invalid_arguments")
    await expectRefused("get_order", '{"orderId":null}', "invalid_arguments")
  })
})

describe("runTool: malformed arguments", () => {
  for (const [why, rawArgs] of [
    ["not JSON", "{orderId: FH-100231}"],
    ["empty", ""],
    ["JSON null", "null"],
    ["a JSON array", '["FH-100231"]'],
    ["a JSON string", '"FH-100231"'],
  ]) {
    it(`refuses arguments that are ${why}`, async () => {
      await expectRefused("get_order", rawArgs, "invalid_arguments")
    })
  }

  it("refuses a missing required argument", async () => {
    await expectRefused("get_order", "{}", "invalid_arguments")
  })

  it("refuses an argument the tool doesn't take", async () => {
    const error = await expectRefused(
      "find_customer",
      '{"email":"jane@example.com","orderId":"FH-000001"}',
      "invalid_arguments",
    )
    assert.match(error?.message ?? "", /orderId/)
  })
})

describe("runTool: unknown tools", () => {
  for (const name of ["refund_order", "", "toString", "__proto__"]) {
    it(`refuses ${JSON.stringify(name)}`, async () => {
      await expectRefused(name, '{"orderId":"FH-100231"}', "unknown_tool")
    })
  }
})

describe("runTool: shop failures", () => {
  it("returns the shop's message when it rejects", async () => {
    const { shop } = fakeShop(() => Promise.reject(new Error("Order FH-999999 not found")))
    const result = await runTool("get_order", '{"orderId":"FH-999999"}', shop)
    assert.deepEqual(result, { ok: false, error: { code: "tool_failed", message: "Order FH-999999 not found" } })
  })

  it("never throws, even when the shop throws without a message", async () => {
    const { shop } = fakeShop(() => Promise.reject(null))
    const result = await runTool("get_order", '{"orderId":"FH-999999"}', shop)
    assert.deepEqual(result, { ok: false, error: { code: "tool_failed", message: "The shop call failed." } })
  })
})