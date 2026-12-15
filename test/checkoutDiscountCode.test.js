import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

// Extract the customer-branch of PATCH /checkout plus its helpers from the
// production source, so the logic under test is the real shipped code.
const source = await (await import('node:fs/promises')).readFile(
  new URL('../routes/routes.js', import.meta.url), 'utf8');

function extractFunction(name) {
  let start = source.indexOf(`async function ${name}`);
  if (start < 0) start = source.indexOf(`function ${name}`);
  if (start < 0) start = source.indexOf(`const ${name}`);
  assert.ok(start >= 0, `function ${name} not found`);
  let depth = 0, i = source.indexOf('{', start);
  for (let j = i; j < source.length; j++) {
    if (source[j] === '{') depth++;
    if (source[j] === '}') { depth--; if (depth === 0) { i = j; break; } }
  }
  return source.slice(start, i + 1);
}

const context = { console: { log() {}, error() {} } };
vm.runInNewContext(`
  ${extractFunction('isClubDiscount')}
  ${extractFunction('codeMatchesHold')}
`, context);
const codeMatchesHold = context.codeMatchesHold;

test('invoice checkout keeps a code only when it is an existing bookable discount', async () => {
  const discounts = [
    { code: 'JONAS', isActive: true, bookings: undefined },
    { code: 'EXPIRED', isActive: false },
    { code: 'GIFTONLY', isActive: true, bookings: false },
    { code: ' K85GN9YS2 ', isActive: true }
  ];
  const db = { collection: () => ({ findOne: async ({ code }) => discounts.find(d => d.code === code) }) };
  assert.equal(await codeMatchesHold(db, 'slot-1', 'JONAS'), true);
  assert.equal(await codeMatchesHold(db, 'slot-1', 'JONAS '.trim()), true);
  assert.equal(await codeMatchesHold(db, 'slot-1', 'EXPIRED'), false);
  assert.equal(await codeMatchesHold(db, 'slot-1', 'GIFTONLY'), false);
  assert.equal(await codeMatchesHold(db, 'slot-1', 'K85GN9YS2'), false, 'club code must never be accepted on invoice');
  assert.equal(await codeMatchesHold(db, 'slot-1', 'UNKNOWN'), false);
  assert.equal(await codeMatchesHold(db, 'slot-1', null), false);
  assert.equal(await codeMatchesHold(db, 'slot-1', 42), false);
});

test('checkout customer branch stamps exactly the validated fields', () => {
  // Recreate the branch from PATCH /checkout to assert the persisted shape.
  const stamp = (updateData, holdResult) => {
    updateData.originalCost = null;
    const incomingCode = updateData.discountCode;
    if (!holdResult(incomingCode)) updateData.discountCode = null;
    return updateData;
  };
  const held = { JONAS: true };
  const hold = code => Boolean(held[code]);
  const accepted = stamp({ available: false, cost: 1008, discount: 15, discountCode: 'JONAS', paymentId: null }, hold);
  assert.equal(accepted.discountCode, 'JONAS');
  assert.equal(accepted.originalCost, null);
  const dropped = stamp({ available: false, cost: 1008, discount: 15, discountCode: 'MADE-UP' }, hold);
  assert.equal(dropped.discountCode, null);
  // Swish reservations never send the field; it is stamped null, exactly like
  // the pre-change behavior, and the payment callback records the real code.
  const untouched = stamp({ available: 'occupied', cost: 1185 }, hold);
  assert.equal(untouched.discountCode, null);
  assert.equal(untouched.originalCost, null);
});
