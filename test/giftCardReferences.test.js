import test from 'node:test';
import assert from 'node:assert/strict';
import { settleGiftCardCheckout } from '../giftCardCheckout.js';

function checkout({ collision = false, failure } = {}) {
  const order = { kind: 'purchase', state: 'prepared', customer: {}, providerMinor: 0,
    unitMinor: 50000, quantity: 50, bookingRef: 'order' };
  const cards = [];
  let legacy, rounds = 0, transactions = 0;
  const collections = {
    giftCardCheckouts: {
      findOne: async () => ({ ...order }),
      updateOne: async (_, update) => Object.assign(order, update.$set),
    },
    giftcards: {
      find({ reference }, options) {
        assert.equal(options.collation.strength, 2);
        if (!rounds++) legacy = reference.$in[0].toLowerCase();
        return { toArray: async () => reference.$in.includes(legacy.toUpperCase()) ? [{ reference: legacy }] : [] };
      },
      insertMany: async docs => cards.push(...docs),
    },
    giftCardReferences: {
      async insertMany(docs) {
        assert.equal(new Set(docs.map(doc => doc._id)).size, 50);
        if (failure) throw failure;
        if (collision && transactions === 1) throw Object.assign(new Error(), { code: 11000 });
      },
    },
  };
  const db = { collection: name => collections[name] };
  const client = { withSession: fn => fn({ withTransaction: run => { transactions++; return run(); } }) };
  return { settle: () => settleGiftCardCheckout(db, client, 'id', 0), cards,
    transactions: () => transactions, legacy: () => legacy };
}

test('replaces legacy collisions and issues distinct short codes only once', async () => {
  const h = checkout();
  const { attempt } = await h.settle();
  assert.equal((await h.settle()).changed, false);
  assert.equal(h.cards.length, 50);
  assert.deepEqual(h.cards.map(card => card.reference), attempt.references);
  assert.equal(new Set(attempt.references).size, 50);
  for (const code of attempt.references) {
    assert.match(code, /^GC-[A-Z0-9]{6}$/);
    assert.notEqual(code.toLowerCase(), h.legacy());
  }
});

test('restarts settlement on concurrent reservations', async () => {
  const h = checkout({ collision: true });
  await h.settle();
  assert.equal(h.transactions(), 2);
  assert.equal(h.cards.length, 50);
});

test('propagates unrelated database errors without issuing cards', async () => {
  const h = checkout({ failure: new Error('unavailable') });
  await assert.rejects(h.settle, /unavailable/);
  assert.equal(h.transactions(), 1);
  assert.equal(h.cards.length, 0);
});
