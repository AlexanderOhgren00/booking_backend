import { createHash, randomInt, randomUUID } from "node:crypto";
import { GiftCardCheckoutError } from "./giftCardCheckout.js";

function reject(code) { throw new GiftCardCheckoutError(400, code); }

export async function quotePurchase(db, body, session) {
  const { unitMinor, quantity, discountCode = "" } = body;
  if (!Number.isSafeInteger(unitMinor) || unitMinor < 1 || !Number.isInteger(quantity) ||
      quantity < 1 || quantity > 50 || !Number.isSafeInteger(unitMinor * quantity) ||
      typeof discountCode !== "string" || discountCode.length > 100) reject("INVALID_CART");

  const subtotalMinor = unitMinor * quantity;
  let discountMinor = 0;
  const code = discountCode.trim();
  if (code) {
    const doc = await db.collection("discounts").findOne({ code }, { session });
    const holds = Array.isArray(doc?.usedBy) ? doc.usedBy.length : Number(Boolean(doc?.usedBy));
    if (!doc?.giftCards || !doc.isActive || (doc.expiryDate && new Date(doc.expiryDate) <= new Date()) ||
        (doc.maxUses && (doc.usedCount || 0) + holds >= doc.maxUses) ||
        (doc.usageType === "single_use" && (holds || doc.usedCount)) ||
        subtotalMinor < (doc.minimumAmount || 0) * 100 ||
        !["total_fixed", "total_percentage"].includes(doc.discountType) ||
        !Number.isFinite(doc.amount) || doc.amount <= 0) reject("INVALID_DISCOUNT");
    discountMinor = Math.min(subtotalMinor, Math.round(doc.discountType === "total_fixed"
      ? doc.amount * 100 : subtotalMinor * (doc.amount / 100)));
  }
  return { quantity, unitMinor, subtotalMinor, discountMinor, providerMinor: subtotalMinor - discountMinor, discountCode: code };
}

export async function preparePurchase(db, client, body) {
  const { attemptId, expectedMinor } = body;
  const alternate = body.method === "swish-payer";
  const method = alternate ? "swish" : body.method;
  if (alternate && (typeof body.payerNumber !== "string" || !/^\+[1-9]\d{6,14}$/.test(body.payerNumber))) {
    reject("INVALID_CUSTOMER");
  }
  if (!alternate && body.payerNumber !== undefined) reject("INVALID_CUSTOMER");
  if (typeof attemptId !== "string" || !/^[a-f0-9-]{36}$/i.test(attemptId) ||
      !["nets", "swish", "swish-mobile"].includes(method)) reject("INVALID_CART");
  const customer = Object.fromEntries(["firstName", "lastName", "email", "number", "phonePrefix", "phoneNumber", "message", "deliveryDate"].map(k =>
    [k, typeof body.customer?.[k] === "string" ? body.customer[k].trim().slice(0, k === "message" ? 2000 : 254) : ""]));
  if (!customer.firstName || !customer.lastName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email) ||
      (method === "swish" && !/^\+?[\d -]{7,20}$/.test(customer.number))) reject("INVALID_CUSTOMER");
  const fingerprint = createHash("sha256").update(JSON.stringify([method, expectedMinor, customer,
    body.unitMinor, body.quantity, body.discountCode || "", ...(alternate ? [body.payerNumber] : [])])).digest("hex");
  const orders = db.collection("giftCardCheckouts");
  return client.withSession(s => s.withTransaction(async () => {
    const existing = await orders.findOne({ _id: attemptId }, { session: s });
    if (existing) {
      if (existing.fingerprint !== fingerprint) reject("CHECKOUT_CHANGED");
      return existing;
    }
    const quote = await quotePurchase(db, body, s);
    if (expectedMinor !== quote.providerMinor) reject("QUOTE_CHANGED");
    const bookingRef = randomUUID();
    if (quote.discountCode) {
      // Reading and writing the same discount in this transaction serializes competing holds.
      await db.collection("discounts").updateOne({ code: quote.discountCode }, [{ $set: {
        usedBy: { $concatArrays: [{ $cond: [{ $isArray: "$usedBy" }, "$usedBy",
          { $cond: [{ $eq: [{ $type: "$usedBy" }, "string"] }, ["$usedBy"], []] }] }, [bookingRef]] }
      } }], { session: s });
    }
    const now = new Date();
    const order = { _id: attemptId, kind: "purchase", fingerprint, ...quote, customer, method,
      ...(alternate && { payerNumber: body.payerNumber }),
      bookingRef, bookingKey: bookingRef, state: "prepared", createdAt: now, expiresAt: new Date(+now + 15 * 60_000),
      paymentId: method.startsWith("swish") ? randomUUID().replaceAll("-", "").toUpperCase() : null,
      callbackIdentifier: randomUUID() };
    await orders.insertOne(order, { session: s });
    return order;
  }));
}

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function newReference() {
  return "GC-" + Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join("");
}

export class ReferenceConflict extends Error {}

async function reserveReferences(db, session, quantity) {
  const codes = new Set();
  for (let round = 0; round < 8; round++) {
    for (let i = codes.size; i < quantity; i++) codes.add(newReference());
    // Include legacy cards, even when their balance is zero.
    const existing = await db.collection("giftcards").find(
      { reference: { $in: [...codes] } },
      { session, projection: { reference: 1 }, collation: { locale: "en", strength: 2 } }
    ).toArray();
    for (const card of existing) codes.delete(card.reference.toUpperCase());
    if (codes.size !== quantity) continue;
    // The unique _id prevents concurrent checkouts from issuing the same code.
    // These reservations commit or roll back with the cards and payment state.
    try {
      await db.collection("giftCardReferences").insertMany([...codes].map(_id => ({ _id })), { session });
    } catch (error) {
      if (error.code !== 11000) throw error;
      throw new ReferenceConflict("Gift card reference already reserved", { cause: error });
    }
    return [...codes];
  }
  throw new Error("Unable to allocate unique gift card references");
}

export async function finishPurchase(db, session, order, completed) {
  if (order.discountCode) {
    const changes = { $pull: { usedBy: order.bookingRef } };
    if (completed) changes.$inc = { usedCount: 1 };
    const discount = await db.collection("discounts").findOneAndUpdate({ code: order.discountCode, usedBy: order.bookingRef }, changes, { session });
    if (completed && discount?.usageType === "single_use") await db.collection("discounts").updateOne(
      { _id: discount._id }, { $set: { isActive: false } }, { session });
  }
  if (!completed) return {};
  const { firstName, lastName, email, number, message, deliveryDate } = order.customer;
  const name = firstName + " " + lastName;
  const now = new Date();
  const references = await reserveReferences(db, session, order.quantity);
  const paymentMethod = !order.providerMinor ? "Rabattkod" : order.method.startsWith("swish") ? "Swish" : "Nets Easy";
  await db.collection("giftcards").insertMany(references.map(reference => ({
    reference, quantity: 1, amount: order.unitMinor / 100, totalAmount: order.unitMinor / 100,
    purchaserName: name, recipientName: name, purchaserEmail: email, recipientEmail: email,
    purchaserPhone: number, recipientPhone: number, message, deliveryDate, payed: true, paymentMethod,
    discountCode: order.discountCode, paymentId: order.paymentId, purchaseRef: order.bookingRef,
    paidAt: now.toISOString(), created: now.toISOString(), createdAt: now.toISOString(), updatedAt: now
  })), { session });
  return { references, paymentMethod };
}

export function purchaseReceipt(order) {
  return { state: order.state, paymentId: order.paymentId, paymentRequestToken: order.paymentRequestToken,
    ...(order.state === "settled" && {
      reference: order.bookingRef, references: order.references, quantity: order.quantity,
      amount: order.unitMinor / 100, totalAmount: order.providerMinor / 100,
      discountAmount: order.discountMinor / 100, payed: order.paymentMethod,
      recipientName: order.customer.firstName + " " + order.customer.lastName, recipientEmail: order.customer.email,
      message: order.customer.message, deliveryDate: order.customer.deliveryDate
    }) };
}
