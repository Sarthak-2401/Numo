const { test } = require('node:test');
const assert = require('node:assert/strict');
const { request, pool } = require('./app.cjs');
const { sessionFor } = require('../dist/services/session');
const { itemizedTotal, totalRequest } = require('../dist/services/yanaCalculator');

const items = 'daily use items :\nrice 50\ncrocery 400\noil 79\nace 40';
const equation = '50 + 400 + 79 + 40 = 569';

test('pasted item lists work with the question before or after the items', () => {
  for (const question of [
    'sum the toal amount from the following message. ' + items,
    'Please add up these expenses:\n' + items.replaceAll('\n', '\\\n'),
    items + '\nWhat is the total amount?',
    'Can you calculate the total: rice 50, grocery 400, oil 79 and ace 40?',
    'Sum the total of 50, 400, 79, 40',
    'Sum these:\nrice - 50\ngrocery - 400\noil - 79\nace - 40',
  ]) {
    const { pasted } = totalRequest(question);
    const result = itemizedTotal(pasted);
    assert.equal(result.equation, equation);
    assert.ok(result.inputs.every(i => i.sourceId === null && question.includes(i.quote)));
  }
});

test('itemized sums use decimal amounts and decline ambiguous data', () => {
  const receipt = itemizedTotal('Rent ₹1,20,000.10\nFood INR 499.99\nCredit -₹50.01');
  assert.equal(receipt.label, 'Total (INR)');
  assert.equal(receipt.equation, '120000.10 + 499.99 + (-50.01) = 120450.08');
  for (const text of ['Milk ₹5\nTea $6', 'Milk 2 x 10\nTea 15\nOil 40', 'Date 12/12/2026\n' + items,
    items + '\nTotal 569', items + '\nDiscount 5%', items + '\nTax 1.2.3']) {
    assert.equal(itemizedTotal(text), undefined);
  }
  for (const q of ['Find emails about 50 and 400', 'Add an attachment and email it to the client.',
    'Add those fares.', 'Draft a mail saying the total is 75']) assert.equal(totalRequest(q), undefined);
});

test('Yana totals pasted and selected items offline, respecting ownership and avoiding truncated lists', async t => {
  const model = t.mock.method(require('../dist/services/localChat'), 'localChat', async () => { throw new Error('offline'); });
  const { user, token } = sessionFor((await pool.query("INSERT INTO users (phone,email) VALUES ('6111111111','reader@numo.test') RETURNING *")).rows[0]);
  const ask = async (query, contacts = {}) => (await request('/inbox/query', { query, contacts }, token)).data;
  const query = 'Sum the total amount in this message';
  const { rows: [row] } = await pool.query("INSERT INTO emails(sender_email,subject,body) VALUES ('shop@numo.test','Receipt',$1) RETURNING id", [items]);
  const contacts = { messageId: row.id };
  assert.deepEqual((await ask(query, contacts)).sources, []);
  await pool.query('INSERT INTO email_recipients(email_id,recipient_email) VALUES ($1,$2)', [row.id, user.email]);
  const result = await ask(query, contacts);
  assert.equal(result.answer.calculation.equation, equation);
  assert.deepEqual(result.sources.map(s => s.id), [row.id]);
  assert.ok(result.answer.calculation.inputs.every(i => i.sourceId === row.id));
  const direct = await ask('Sum the toal amount from the following message:\n' + items, contacts);
  assert.deepEqual(direct.sources, []);
  assert.equal(direct.answer.calculation.equation, equation);
  await pool.query('UPDATE emails SET body=$1 WHERE id=$2', [items + '\n'.repeat(3000) + 'tax 10', row.id]);
  assert.equal((await ask(query, contacts)).answer.calculation, undefined);
  assert.equal(model.mock.calls.length, 0);
});
