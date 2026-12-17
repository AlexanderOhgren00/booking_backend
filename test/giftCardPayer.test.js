import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { preparePurchase } from "../giftCardPurchase.js";
import { createGiftCardProviders } from "../giftCardProviders.js";

for (const method of ["swish", "swish-payer", "swish-mobile"]) {
  test(method + " keeps the contact and routes the payment separately", async () => {
    let order, request;
    const db = { collection: () => ({
      findOne: async () => order,
      insertOne: async doc => { order = doc; },
      findOneAndUpdate: async (_, update) => Object.assign(order, update.$set)
    }) };
    const client = { withSession: fn => fn({ withTransaction: run => run() }) };
    const body = { attemptId: randomUUID(), method, unitMinor: 85000, quantity: 1, expectedMinor: 85000,
      customer: { firstName: "Test", lastName: "Kund", number: "+46701234567", email: "test@example.invalid" } };
    if (method === "swish-payer") {
      await assert.rejects(preparePurchase(db, client, body), /INVALID_CUSTOMER/);
      body.payerNumber = "+46721112233";
    }
    const attempt = await preparePurchase(db, client, body);
    if (method === "swish-payer") {
      await assert.rejects(preparePurchase(db, client, { ...body, payerNumber: "+46721112234" }), /CHECKOUT_CHANGED/);
    }
    const providers = createGiftCardProviders({ db, client, swishClient: () => ({
      put: async (_, payload) => {
        request = payload;
        return { status: 201, headers: { paymentrequesttoken: "token" } };
      }
    }) });
    await providers.start(attempt);
    assert.equal(order.customer.number, "+46701234567");
    assert.equal(request.payerAlias, method === "swish-mobile" ? undefined :
      method === "swish-payer" ? "46721112233" : "46701234567");
  });
}
