import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createHarness } from "./routeHarness.js";

test("gift card purchase checkout and discount scopes", { skip: !process.env.MONGODB_TEST_URI }, async t => {
  const h = await createHarness();
  t.after(() => h.close());
  await h.db.collection("giftCardCheckouts").createIndex({ bookingKey: 1 }, { unique: true });
  const post = (url, body) => h.request("post", url, { body });
  const cart = { quantity: 3, unitMinor: 50000 };
  const buy = (discountCode, expectedMinor, method = "nets") => ({
    ...cart, discountCode, expectedMinor, method, attemptId: randomUUID(),
    customer: { firstName: "Test", lastName: "Kund", email: "test@example.invalid", number: "0700000000" }
  });
  const quote = code => post("/gift-card-purchases/quote", { ...cart, discountCode: code });
  const booking = code => post("/validateDiscount", { code, players: 3, totalAmount: 1500 });
  for (const [code, scopes, bookingOk, giftOk] of [
    ["LEGACY", {}, true, false], ["ROOM", { bookings: true, giftCards: false }, true, false],
    ["GIFT", { bookings: false, giftCards: true }, false, true], ["BOTH", { bookings: true, giftCards: true }, true, true]
  ]) {
    const create = await post("/createDiscount", { code, discountType: "total_percentage", amount: 20, ...scopes });
    assert.equal(create.statusCode, 201);
    if (code === "LEGACY") await h.db.collection("discounts").updateOne({ code }, { $unset: { bookings: "", giftCards: "" } });
    assert.equal((await booking(code)).statusCode, bookingOk ? 200 : 400);
    assert.equal((await quote(code)).statusCode, giftOk ? 200 : 400);
  }
  assert.equal((await post("/createDiscount", { code: "NONE", bookings: false, giftCards: false, discountType: "total_fixed", amount: 50 })).statusCode, 400);
  assert.equal((await post("/v1/payments/:paymentId/initialize", { discountApplied: "GIFT", combinedData: [{}] })).statusCode, 400);
  for (const quantity of [0, 1.5, 51]) assert.equal((await post("/gift-card-purchases/quote", { ...cart, quantity })).statusCode, 400);
  assert.equal((await post("/gift-card-purchases", buy("GIFT", 1))).statusCode, 400);
  for (const method of ["nets", "swish", "swish-mobile"]) {
    await t.test(method + " charges once and issues three full-value cards", async () => {
      const body = buy("GIFT", 120000, method);
      let amount, charges = 0, swish;
      const netsId = randomUUID();
      h.context.fetch = async (url, config) => {
        if (url.endsWith("/charges")) { charges++; return { ok: true }; }
        if (config.method === "GET") return { ok: true, json: async () => ({ payment: { summary: {
          chargedAmount: charges ? amount : 0, reservedAmount: amount } } }) };
        const packet = JSON.parse(config.body);
        amount = packet.order.amount;
        assert.equal(packet.order.items.reduce((sum, item) => sum + item.grossTotalAmount, 0), amount);
        assert.match(packet.checkout.url, /presentkort-checkout$/);
        return { ok: true, json: async () => ({ paymentId: netsId }) };
      };
      h.context.axios = { create: () => ({ put: async (url, data) => {
        swish = data; amount = Math.round(Number(data.amount) * 100);
        assert.ok(data.message.length <= 50, "Swish messages must fit within 50 characters");
        assert.equal(Boolean(data.payerAlias), method === "swish");
        return { status: 201, headers: { paymentrequesttoken: "mobile-token" } };
      } }) };
      const before = await h.db.collection("giftcards").countDocuments();
      const result = await post("/gift-card-purchases", body);
      assert.equal(result.body.state, "pending", JSON.stringify(h.errors));
      assert.equal(amount, 120000);
      assert.equal(await h.db.collection("giftcards").countDocuments(), before);
      const callback = () => method === "nets"
        ? post("/eventCreated", { event: "payment.checkout.completed", data: { paymentId: netsId } })
        : h.request("post", "/swish/callback", { headers: { callbackidentifier: swish.callbackIdentifier }, body: {
          id: result.body.paymentId, amount: 1200, currency: "SEK", status: "PAID" } });
      if (swish) {
        const mismatch = await h.request("post", "/swish/callback", { headers: { callbackidentifier: swish.callbackIdentifier },
          body: { id: result.body.paymentId, amount: 1199, currency: "SEK", status: "PAID" } });
        assert.equal(mismatch.statusCode, 409);
      }
      await Promise.all([callback(), callback()].map(async res => assert.equal((await res).statusCode, 200)));
      const receipt = (await post("/gift-card-purchases", body)).body;
      assert.equal(receipt.totalAmount, 1200);
      assert.equal(new Set(receipt.references).size, 3);
      assert.equal(await h.db.collection("giftcards").countDocuments(), before + 3);
      for (const reference of receipt.references) {
        const lookup = await h.request("get", "/booking-gift-cards/:reference", { params: { reference } });
        assert.equal(lookup.body.balanceMinor, 50000);
        assert.ok(h.mail.at(-1).text.includes(reference));
      }
      if (!swish) assert.equal(charges, 1);
    });
  }
  assert.equal((await h.db.collection("discounts").findOne({ code: "GIFT" })).usedCount, 3);
  await t.test("one-card checkout without a code keeps the full price", async () => {
    const body = { ...buy("", 50000, "swish"), quantity: 1 };
    let packet;
    h.context.axios = { create: () => ({ put: async (_, data) => {
      packet = data;
      return { status: 201, headers: {} };
    } }) };
    const result = await post("/gift-card-purchases", body);
    assert.equal(packet.amount, "500.00");
    await h.request("post", "/swish/callback", { headers: { callbackidentifier: packet.callbackIdentifier },
      body: { id: result.body.paymentId, status: "PAID", currency: "SEK", amount: 500 } });
    const receipt = await h.request("get", "/gift-card-purchases/:id", { params: { id: body.attemptId } });
    assert.equal(receipt.body.references.length, 1);
    assert.equal(receipt.body.totalAmount, 500);
  });
  await t.test("a cancelled purchase releases the shared last use for bookings or another purchase", async () => {
    await post("/createDiscount", { code: "LAST", giftCards: true, bookings: true, maxUses: 1,
      amount: 100, discountType: "total_fixed" });
    const body = buy("LAST", 140000, "swish");
    let packet;
    h.context.axios = { create: () => ({ put: async (_, data) => {
      packet = data;
      return { status: 201, headers: {} };
    } }) };
    const result = await post("/gift-card-purchases", body);
    assert.equal(result.statusCode, 200);
    assert.equal((await quote("LAST")).statusCode, 400);
    assert.equal((await booking("LAST")).statusCode, 400);
    const blocked = await h.request("post", "/v1/payments/:paymentId/initialize", { params: { paymentId: "room" },
      body: { discountApplied: "LAST", combinedData: [{}] } });
    assert.equal(blocked.statusCode, 400);
    const before = await h.db.collection("giftcards").countDocuments();
    await h.request("post", "/swish/callback", { headers: { callbackidentifier: packet.callbackIdentifier },
      body: { id: result.body.paymentId, status: "DECLINED" } });
    assert.equal(await h.db.collection("giftcards").countDocuments(), before);
    assert.equal((await quote("LAST")).body.providerMinor, 140000);
    assert.equal((await h.db.collection("discounts").findOne({ code: "LAST" })).usedCount, 0);
  });
  await post("/createDiscount", { code: "FREE", amount: 1500, discountType: "total_fixed", giftCards: true, usageType: "single_use" });
  const results = await Promise.all([1, 2].map(() => post("/gift-card-purchases", buy("FREE", 0))));
  assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 400]);
  assert.equal(results.find(r => r.statusCode === 200).body.references.length, 3);
  assert.equal((await quote("FREE")).statusCode, 400);
  assert.equal((await quote("")).body.providerMinor, 150000);
});
