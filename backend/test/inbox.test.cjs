const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { pool, request } = require('./app.cjs');
const { sessionFor } = require('../dist/services/session');
const { parseInboxQuery } = require('../dist/services/inboxSearch');

let owner, stranger, wantedId, foreignId, model, reply, prompts, plan;
before(async () => {
  async function account(phone, name) {
    return sessionFor((await pool.query('INSERT INTO users (phone,email,display_name) VALUES ($1,$2,$3) RETURNING *',
      [phone, phone + '@numo.test', name])).rows[0]);
  }
  owner = await account('1111111111', 'Reader');
  stranger = await account('2222222222', 'Other reader');
  const sender = await account('3333333333', 'Sarthak');
  async function message(recipient, text, flag = '') {
    const row = (await pool.query(`INSERT INTO emails (sender_id,sender_email,subject,body,created_at,is_spam,is_trash,is_draft)
      VALUES ($1,$2,'Scholarship project',$3,date_trunc('week',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '2 days',$4,$5,$6) RETURNING id`,
      [sender.user.id, sender.user.email, text, flag === 'spam', flag === 'trash', flag === 'draft'])).rows[0];
    await pool.query('INSERT INTO email_recipients (email_id,recipient_email,recipient_type) VALUES ($1,$2,$3)', [row.id, recipient.user.email, 'to']);
    return row.id;
  }
  wantedId = await message(owner, 'The scholarship application is due on 15 December.');
  foreignId = await message(stranger, 'Another account has a private project.');
  for (const flag of ['spam','trash','draft']) await message(owner, 'Excluded ' + flag, flag);
  prompts = [];
  model = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    prompts.push({ url: req.url, body });
    const response = body.format.properties.scope
      ? (plan || { scope: 'mailbox', query: JSON.parse(body.messages[1].content).question }) : reply;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: { content: JSON.stringify(response) } }));
  }).listen(0, '127.0.0.1');
  await once(model, 'listening');
  process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:' + model.address().port;
  process.env.OLLAMA_MODEL = 'fixture-model';
});
after(async () => { if (model) await new Promise(resolve => model.close(resolve)); });
const run = (query, mode = 'search', token = owner.token, other = {}) =>
  request('/inbox/query', { query, mode, timeZone: 'UTC', ...other }, token);

test('search parses sender, calendar week and topic, scopes every hit, and does not call generation', async () => {
  const before = prompts.length;
  const result = await run('emails from Sarthak last week about the project', 'search', owner.token, { userId: stranger.user.id });
  assert.equal(result.status, 200);
  assert.equal(result.data.filters.sender, 'Sarthak');
  assert.deepEqual(result.data.filters.terms, ['project']);
  assert.deepEqual(result.data.sources.map(s => s.id), [wantedId]);
  assert.equal(result.data.answer, null);
  assert.equal(prompts.length, before);
  assert.equal((await run('emails from Sarthak this week')).data.sources.length, 0);
  assert.equal((await run('emails from someone else last week about project')).data.sources.length, 0);
  const bounds = parseInboxQuery('emails last week', 'Asia/Kolkata', new Date('2026-11-29T20:00:00Z'));
  assert.deepEqual([bounds.start, bounds.end], ['2026-11-23', '2026-11-30']);
});

test('answers call local chat with only authorized evidence and link verified quotes to original mail', async () => {
  reply = { claims: [
    { text: 'The application is due on 15 December.', quote: 'due on 15 December', source: 1 },
    { text: 'Unsupported claim', quote: 'a fabricated quote', source: 1 },
    { text: 'Missing source', quote: 'due on', source: 8 },
  ] };
  const result = await run('When is my scholarship application due?', 'ask');
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.answer, { status: 'answered', claims: [
    { text: reply.claims[0].text, quote: reply.claims[0].quote, sourceId: wantedId },
  ] });
  const prompt = prompts.at(-1);
  assert.equal(prompt.url, '/api/chat');
  assert.equal(prompt.body.model, 'fixture-model');
  const { excerpts } = JSON.parse(prompt.body.messages[1].content);
  assert.equal(excerpts.length, 1);
  assert.match(excerpts[0].passage, /15 December/);
  assert.equal((await request('/emails/' + wantedId, undefined, stranger.token, 'GET')).status, 404);
  assert.equal((await request('/emails/' + wantedId, undefined, owner.token, 'GET')).status, 200);
});

test('no evidence, invalid citations and model failure have distinct outcomes', async () => {
  const count = prompts.length;
  assert.equal((await run('zoology', 'ask')).data.answer.status, 'insufficient');
  assert.equal(prompts.length, count + 1); // Routing only, no evidence to synthesize.
  reply = { claims: [{ source: 1, text: 'Invented', quote: 'Missing quote' }] };
  assert.equal((await run('scholarship', 'ask')).data.answer.status, 'insufficient');
  const saved = process.env.OLLAMA_BASE_URL;
  try {
    process.env.OLLAMA_BASE_URL = 'https://external.example.test';
    const fallback = await run('scholarship', 'ask');
    assert.equal(fallback.data.answer.status, 'unavailable');
    assert.equal(fallback.data.sources[0].id, wantedId);
  } finally { process.env.OLLAMA_BASE_URL = saved; }
});

test('authentication and validation run before retrieval', async () => {
  assert.equal((await request('/inbox/query', { query: 'mail' })).status, 401);
  assert.equal((await run('  ')).status, 400);
  assert.equal((await run('x'.repeat(501))).status, 400);
  assert.equal((await run('x'.repeat(6001), 'ask')).status, 400);
  assert.equal((await run('hello', 'ask', owner.token, { history: [{}] })).status, 400);
  assert.equal((await run('mail', 'search', owner.token, { timeZone: 'invalid' })).status, 400);
});

test('direct questions and pasted-text extraction work without mailbox matches', async () => {
  plan = { scope: 'direct', query: '' };
  try {
    reply = { text: 'Reference: ZX-24\nContact: Maya', claims: [], calculation: null };
    const result = await run('Extract the reference and contact:\n' + ' '.repeat(530) + 'ZX-24, Maya.', 'ask');
    assert.equal(result.status, 200);
    assert.equal(result.data.answer.text, reply.text);
    assert.deepEqual(result.data.sources, []);
    assert.deepEqual(JSON.parse(prompts.at(-1).body.messages[1].content).excerpts, []);
  } finally { plan = undefined; }
});

test('follow-up calculations use verified operands from the same accessible emails', async () => {
  const ids = [];
  for (const [name, amount] of [['Taxi','120.50'], ['Train','79.75']]) {
    const { rows } = await pool.query("INSERT INTO emails (sender_id,sender_email,subject,body) VALUES ($1,$2,'Travel receipt',$3) RETURNING id",
      [owner.user.id, owner.user.email, name + ' fare: INR ' + amount]);
    ids.push(rows[0].id);
  }
  const history = [{ question: 'Find my travel receipts', reply: '', sourceIds: [...ids, foreignId] }];
  plan = { scope: 'previous', query: 'fare' };
  try {
    const previous = await run('Which fares were listed?', 'ask', owner.token, { history });
    const inputs = previous.data.sources.map((s, i) => ({ source: i + 1, quote: s.excerpt, value: s.excerpt.split(' ').pop() }));
    assert.equal(inputs.length, 2);
    assert.ok(previous.data.sources.every(s => ids.includes(s.id)));
    reply = { calculation: { label: 'Total (INR)', formula: 'A + B', inputs }, text: '999', claims: [] };
    const result = await run('Add those fares.', 'ask', owner.token, { history });
    assert.match(result.data.answer.calculation.equation, /= 200\.25$/);
    assert.equal(result.data.answer.text, undefined);
    assert.deepEqual(result.data.answer.calculation.inputs.map(i => i.sourceId).sort(), ids.sort());
    const prompt = JSON.parse(prompts.at(-1).body.messages[1].content);
    assert.equal(prompt.history[0].question, history[0].question);
    assert.equal(prompt.excerpts.length, 2);
    inputs[0] = { source: 1, quote: '120', value: '120' };
    const unsupported = await run('Add them', 'ask', owner.token, { history });
    assert.equal(unsupported.data.answer.status, 'insufficient');
  } finally { plan = undefined; }
});

test('arithmetic respects precedence, validates pasted inputs and rejects invalid formulas', async () => {
  const count = prompts.length;
  assert.equal((await run('(3 + 4) * 2', 'ask')).data.answer.calculation.equation, '(3 + 4) * 2 = 14');
  assert.equal(prompts.length, count);
  plan = { scope: 'direct', query: '' };
  try {
    const inputs = [{ source: 0, value: '124.50', quote: 'Price: 124.50' }, { source: 0, value: '15', quote: '15%' }];
    reply = { calculation: { label: 'Discount', formula: 'A * B / 100', inputs } };
    const q = 'Price: 124.50\nWhat is the 15% discount?';
    assert.match((await run(q, 'ask')).data.answer.calculation.equation, /= 18\.675$/);
    for (const formula of ['A+B+999', 'A / (B-B)', 'A * missing', 'A * B extra']) {
      reply.calculation.formula = formula;
      assert.equal((await run(q, 'ask')).data.answer.status, 'insufficient');
    }
    reply.calculation.formula = 'A+B';
    inputs[0].quote = 'Price: 1';
    inputs[0].value = '1';
    assert.equal((await run(q, 'ask')).data.answer.status, 'insufficient');
  } finally { plan = undefined; }
});
