import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { preparePurchase, finishPurchase, purchaseReceipt, sendPurchaseEmails } from '../giftCardPurchase.js';
import { validity } from '../giftCardPdf.js';

const buyer = { firstName: 'Alex', lastName: 'Test', email: 'alex@example.org', message: 'Grattis Åsa!\nVi ses snart.' };
const recipient = { name: 'Åsa', email: 'asa@example.org' };
const body = { attemptId: randomUUID(), customer: buyer, method: 'nets', quantity: 2, unitMinor: 158000, expectedMinor: 316000 };

test('Stockholm anniversary handles midnight and leap day', () => {
  assert.equal(validity(new Date('2026-12-17T23:05Z')), '2027-12-18');
  assert.equal(validity(new Date('2024-02-29T12:00Z')), '2025-02-28');
});

test('reject invalid delivery details before reserving payment', async () => {
  for (const email of ['', 'a@a.se,b@b.se', 'invalid', 'a@a.se\nBcc:b@b.se']) {
    await assert.rejects(preparePurchase(null, null, { ...body, recipient: { email } }), /INVALID_RECIPIENT/);
  }
  for (const message of ['a\nb\nc', 'W'.repeat(40), '💚']) {
    await assert.rejects(preparePurchase(null, null, { ...body, customer: { ...buyer, message } }), /INVALID_GREETING/);
  }
});

for (const direct of [true, false]) test('delivery and receipt, direct=' + direct, async () => {
  let order, cards;
  const messages = [];
  const db = { collection: name => ({
    findOne: async () => order, insertOne: async doc => { order = doc; },
    find: () => ({ toArray: async () => [] }),
    insertMany: async docs => { if (name === 'giftcards') cards = docs; },
    updateOne: async (_, change) => Object.assign(order, change.$set)
  }) };
  const client = { withSession: fn => fn({ withTransaction: run => run() }) };
  const transport = { sendMail: async msg => {
    if (direct && msg.to === buyer.email && messages.length === 1 && !transport.failed) {
      transport.failed = true;
      throw new Error('receipt failed');
    }
    messages.push(msg);
  } };
  const send = () => sendPurchaseEmails(order, transport, db.collection(), 'mint@example.org');
  await preparePurchase(db, client, direct ? { ...body, recipient } : body);
  await assert.rejects(preparePurchase(db, client, { ...body, recipient: { email: 'other@example.org' } }), /CHECKOUT_CHANGED/);
  await send();
  assert.equal(messages.length, 0);
  Object.assign(order, await finishPurchase(db, {}, order, true), { state: 'settled' });
  assert.equal(purchaseReceipt(order).recipientEmail, direct ? recipient.email : buyer.email);
  assert.equal(purchaseReceipt(order).purchasedAt.toISOString(), cards[0].createdAt);
  assert.equal(cards[0].validUntil, order.validUntil);
  assert.equal(cards[0].recipientEmail, direct ? recipient.email : buyer.email);
  if (direct) await assert.rejects(send(), /receipt failed/);
  await send();
  await send();
  assert.equal(messages.length, direct ? 2 : 1);
  assert.equal(messages.at(-1).to, buyer.email);
  assert.match(messages.at(-1).text, /Betalt med/);
  if (direct) {
    assert.equal(messages[0].to.address, recipient.email);
    assert.doesNotMatch(messages[0].text, /Betalt|Rabatt|moms/);
    assert.equal(messages[1].attachments, undefined);
  }
  assert.equal(messages[0].attachments.length, 2);
  messages[0].attachments.forEach(({ content, filename, contentType }, index) => {
    assert.match(order.references[index], /^[A-Z0-9]{8}$/);
    assert.equal(filename, 'Presentkort-' + cards[index].reference + '.pdf');
    assert.equal(contentType, 'application/pdf');
    const pdf = content.toString('latin1');
    assert.match(pdf, /^%PDF/);
    assert.ok(pdf.includes(Buffer.from(order.references[index]).toString('hex')));
    assert.ok(pdf.includes(Buffer.from('Grattis Åsa!', 'latin1').toString('hex')));
    assert.equal(pdf.match(/\/Subtype \/Link/g).length, 4);
  });
});
