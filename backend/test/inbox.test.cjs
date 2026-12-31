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
    assert.equal(JSON.parse(prompts.at(-1).body.messages[1].content).excerpts, undefined);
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

test('last-contact time uses sent and received metadata, local time and an accessible citation without inference', async () => {
  const maya = 'maya.chen@example.test';
  const other = 'maya.rao@example.test';
  async function put(from, to, when, subject, trash = false) {
    const { rows } = await pool.query('INSERT INTO emails (sender_id,sender_email,created_at,subject,is_trash) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [from === owner.user.email ? owner.user.id : null, from, when, subject, trash]);
    await pool.query("INSERT INTO email_recipients (email_id,recipient_email) VALUES ($1,$2)", [rows[0].id, to]);
    return rows[0].id;
  }
  const incoming = await put(maya, owner.user.email, '2031-03-12T20:00:00Z', 'Initial message');
  const outgoing = await put(owner.user.email, maya, '2031-03-13T20:42:00Z', 'My latest reply');
  await put(owner.user.email, other, '2031-03-10T20:00:00Z', 'Another contact');
  await put(maya, owner.user.email, '2031-03-14T20:00:00Z', 'Deleted', true);
  await put(maya, stranger.user.email, '2031-03-15T20:00:00Z', 'Private exchange');
  const calls = prompts.length;
  const ask = (q, extras = {}) => run(q, 'ask', owner.token, { timeZone: 'Asia/Kolkata', ...extras });
  const result = await ask('When did I last talk to ' + maya + '?');
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.sources.map(s => s.id), [outgoing]);
  const claim = result.data.answer.claims[0];
  assert.equal(claim.sourceId, outgoing);
  assert.match(claim.text, /14 Mar 2031/);
  assert.match(claim.text, /2:12\s*am/i);
  assert.equal(claim.quote, 'My latest reply');
  assert.equal((await ask('When did maya.chen last email me?')).data.sources[0].id, incoming);
  assert.equal((await ask('When did I last talk to someone?')).data.sources[0].id, outgoing);
  assert.equal((await ask('When did we last talk?', { contacts: { active: maya } })).data.sources[0].id, outgoing);
  assert.equal((await ask('When did I last email Coach?', { contacts: { names: [{ name: 'Coach', email: maya }] } })).data.sources[0].id, outgoing);
  assert.match((await ask('When did I last chat with Maya?')).data.answer.text, /Multiple contacts/);
  assert.match((await ask('When did we last talk?')).data.answer.text, /Which contact/);
  assert.deepEqual((await ask('When did I last talk to missing@example.test?')).data.sources, []);
  assert.equal(prompts.length, calls);
});

test('clear prompts skip the model planning call; paraphrased timing can use the planner and skip generation', async () => {
  const count = prompts.length;
  reply = { text: 'Retrieval-augmented generation uses retrieved context.', claims: [], calculation: null };
  plan = { scope: 'direct', query: '', directAnswer: reply };
  try { assert.equal((await run('What is RAG?', 'ask')).data.answer.text, reply.text); }
  finally { plan = undefined; }
  assert.equal(prompts.length, count + 1);
  reply = { claims: [{ text: 'Application due 15 December.', quote: 'due on 15 December', source: 1 }] };
  assert.equal((await run('Summarize emails from Sarthak', 'ask')).data.answer.claims[0].sourceId, wantedId);
  assert.equal(prompts.length, count + 2);
  plan = { scope: 'last_received', query: 'Sarthak' };
  try {
    const result = await run('How long has it been since Sarthak got in touch?', 'ask');
    assert.equal(result.data.sources[0].id, wantedId);
    assert.equal(prompts.length, count + 3);
  } finally { plan = undefined; }
});

test('single-call direct replies still validate arithmetic and cannot substitute for mailbox evidence', async () => {
  const count = prompts.length;
  try {
    const calculation = { label: 'Cost', formula: 'A*B', inputs: [
      { source: 0, value: '4', quote: '4 items' }, { source: 0, value: '12', quote: '12 each' },
    ] };
    const q = 'How much do 4 items at 12 each cost?';
    plan = { scope: 'direct', query: '', directAnswer: { text: '999', calculation } };
    assert.match((await run(q, 'ask')).data.answer.calculation.equation, /= 48$/);
    calculation.inputs[0].value = '9';
    assert.equal((await run(q, 'ask')).data.answer.status, 'insufficient');
    assert.equal(prompts.length, count + 2);
    plan = { scope: 'mailbox', query: 'zoology', directAnswer: { text: 'Unsupported answer', calculation: null } };
    assert.equal((await run('Find my zoology application', 'ask')).data.answer.status, 'insufficient');
  } finally { plan = undefined; }
});

test('Yana answers introductions and prepares editable drafts, resolves recipients and looks for real decks', async () => {
  const ask = q => run(q, 'ask');
  const count = prompts.length;
  for (const q of ['hi?', 'what is your name?', 'what can you do?', 'Help me write a subject line for a job application.']) {
    assert.ok((await ask(q)).data.answer.text);
  }
  assert.equal(prompts.length,count);
  reply = {subject:'Running late',body:'Hi Sarthak, I’ll be 10 minutes late.'};
  const before = (await pool.query('SELECT count(*) AS n FROM emails')).rows[0].n;
  const draft = (await ask('Draft a reply to Sarthak saying I’ll be 10 minutes late.')).data.compose;
  assert.deepEqual(draft.recipients,['3333333333@numo.test']);
  assert.equal(draft.body,reply.body);
  assert.equal(draft.replyToEmailId,wantedId);
  reply = {subject:'Project kickoff',body:'Hi team, could you confirm the next steps?'};
  const team = (await ask('Can you write a follow-up email to the team about the project kickoff?')).data.compose;
  assert.equal(team.target,'the team'); assert.equal(team.subject,'Project kickoff'); assert.deepEqual(team.recipients,[]);
  for (const id of [wantedId, foreignId]) await pool.query(`INSERT INTO attachments(email_id,filename,mime_type,size_bytes,content,storage_path)
    VALUES ($1,'Meeting deck.pptx','application/octet-stream',1,$2,'database')`,[id,Buffer.from('X')]);
  const deck = (await ask('Send Maya the deck from last week’s meeting.')).data.compose;
  assert.equal(deck.needsFile,true); assert.equal(deck.target,'Maya');
  assert.deepEqual(deck.files.map(f=>f.emailId),[wantedId]);
  const upload = (await ask('Add an attachment and email it to the client.')).data.compose;
  assert.equal(upload.target,'the client'); assert.equal(upload.extendDraft,true); assert.ok(upload.needsFile);
  assert.equal((await pool.query('SELECT count(*) AS n FROM emails')).rows[0].n,before);
});

test('Yana prepares a named draft and an IST delivery time together without sending or queuing', async () => {
  const contacts = { names: [{ name: 'Ajay', email: '8449261053@numo.local' }] };
  const ask = async query => (await run(query, 'ask', owner.token, { contacts, timeZone: 'America/Los_Angeles' })).data;
  const counts = async () => (await pool.query('SELECT (SELECT count(*) FROM emails) AS sent, (SELECT count(*) FROM numo_scheduled_mail) AS jobs')).rows[0];
  const before = await counts();
  reply = { subject: 'Launch', body: 'Hi Ajay, the launch is ready.' };
  const result = await ask('Please draft and schedule an email to Ajay on 5 January 2032 at 12:15 AM IST about the launch.');
  assert.equal(result.compose.kind, 'new');
  assert.deepEqual(result.compose.recipients, [contacts.names[0].email]);
  assert.equal(result.compose.body, reply.body);
  assert.equal(result.compose.localTime, '2032-01-05T00:15');
  assert.match(result.answer.text, /12:15 AM IST/);
  assert.doesNotMatch(prompts.at(-1).body.messages[1].content, /January|12:15|schedule/);
  const count = prompts.length;
  const immediate = await ask('Send a mail to ajay saying Can you join at 6 PM?');
  assert.deepEqual(immediate.compose.recipients, result.compose.recipients);
  assert.equal(immediate.compose.localTime, undefined);
  assert.equal(immediate.compose.body, 'Can you join at 6 PM?');
  const active = await run('Send a mail saying Hello', 'ask', owner.token, { contacts: { active: contacts.names[0].email } });
  assert.deepEqual(active.data.compose.recipients, result.compose.recipients);
  assert.equal((await ask('Schedule an email for tomorrow at 9 AM')).compose.kind, 'schedule');
  const invalid = await ask('Schedule a mail to Ajay on 31 April 2032 at 9 PM saying Hello');
  assert.equal(invalid.compose.localTime, '');
  assert.deepEqual(invalid.compose.recipients, result.compose.recipients);
  assert.match((await ask('What is the current date and time?')).answer.text, /[AP]M IST$/);
  assert.equal(prompts.length, count);
  assert.deepEqual(await counts(), before);
});

test('saved contact names take priority over mailbox guesses and duplicate names require a choice', async () => {
  await pool.query('INSERT INTO contacts(user_id,contact_phone,contact_email,contact_name) VALUES ($1,$2,$3,$4),($5,$6,$7,$4)',
    [owner.user.id, '4444444444', 'saved@numo.test', 'Sarthak', stranger.user.id, '5555555555', 'private@numo.test']);
  const q = 'Send Sarthak a mail saying Hello';
  assert.deepEqual((await run(q, 'ask')).data.compose.recipients, ['saved@numo.test']);
  const contacts = { names: [{ name: 'Sarthak', email: 'another@numo.test' }] };
  const ambiguous = (await run(q, 'ask', owner.token, { contacts })).data;
  assert.deepEqual(ambiguous.compose.recipients.sort(), ['another@numo.test', 'saved@numo.test']);
  assert.match(ambiguous.answer.text, /Choose/);
});

test('unread and urgent searches use recipient state, date and sender filters', async () => {
  const id = (await pool.query("INSERT INTO emails(sender_email,subject,body) VALUES('notify@example.test','Review','Review this') RETURNING id")).rows[0].id;
  for (const account of [owner,stranger]) await pool.query('INSERT INTO email_recipients(email_id,recipient_email) VALUES($1,$2)',[id,account.user.email]);
  assert.ok((await run('Show me unread emails from today.', 'ask')).data.sources.some(s=>s.id===id));
  assert.equal((await request('/emails/'+id+'/urgent',{urgent:true},owner.token,'PUT')).status,200);
  assert.deepEqual((await run('Which emails are flagged urgent?', 'ask')).data.sources.map(s=>s.id),[id]);
  assert.deepEqual((await run('Which emails are flagged urgent?', 'ask',stranger.token)).data.sources,[]);
  await request('/emails/'+id+'/read',{},owner.token,'PUT');
  assert.ok(!(await run('Show me unread emails from today.', 'ask')).data.sources.some(s=>s.id===id));
  assert.ok((await run('Show me unread emails from today.', 'ask',stranger.token)).data.sources.some(s=>s.id===id));
  const project=(await run('Find emails from Sarthak about the project last month.', 'ask')).data;
  assert.deepEqual(project.filters.terms,['project']); assert.equal(project.filters.sender,'Sarthak'); assert.ok(project.filters.start);
});

test('thread summaries and action items use the open conversation; phishing checks use only accessible mail', async () => {
  const peer='thread@example.test';
  for (const line of ['Kickoff is Tuesday.','Budget agreed.','Please send the slides.']) {
    const row=(await pool.query("INSERT INTO emails(sender_email,subject,body) VALUES($1,'Launch',$2) RETURNING id",[peer,line])).rows[0];
    await pool.query('INSERT INTO email_recipients(email_id,recipient_email) VALUES($1,$2)',[row.id,owner.user.email]);
  }
  reply={claims:[]};
  const active={contacts:{active:peer}};
  const summary=(await run('Summarize this long thread in three bullet points.','ask',owner.token,active)).data;
  assert.equal(summary.answer.claims.length,3);
  assert.ok(summary.sources.every(s=>s.senderEmail===peer));
  const actions=(await run('What action items came out of this conversation?','ask',owner.token,active)).data;
  assert.deepEqual(actions.answer.claims.map(c=>c.quote),['Please send the slides.']);
  assert.ok((await run('Is this email a phishing attempt?','ask',owner.token,{contacts:{messageId:foreignId}})).data.sources.length===0);
  await pool.query("UPDATE emails SET body='Act now. Enter your password.' WHERE id=$1",[wantedId]);
  const scan=(await run('Is this email a phishing attempt?','ask',owner.token,{contacts:{messageId:wantedId}})).data;
  assert.match(scan.answer.claims[0].text,/sensitive sign-in/); assert.equal(scan.answer.claims[0].sourceId,wantedId);
});

test('scheduled mail persists, snapshots attachments, stays private and delivers once when due', async () => {
  const {randomUUID}=require('node:crypto');
  const {deliverNextDue}=require('../dist/services/scheduledMail');
  const {scheduledLocalTime}=require('../dist/services/assistantMail');
  assert.equal(scheduledLocalTime('tomorrow at 9 AM','Asia/Kolkata',new Date('2026-12-01T20:00:00Z')),'2026-12-03T09:00');
  const action=(await run('Schedule this email to go out tomorrow at 9 AM.','ask')).data.compose;
  assert.equal(action.kind,'schedule'); assert.match(action.localTime,/T09:00$/);
  const file=(await pool.query('SELECT id FROM attachments WHERE email_id=$1',[wantedId])).rows[0].id;
  const mail={clientMessageId:randomUUID(),to:[stranger.user.email],subject:'Upcoming',body:'Slides',attachments:[{id:file}],
    sendAt:new Date(Date.now()+86400000).toISOString()};
  assert.equal((await request('/emails/schedule',mail,owner.token)).status,202);
  assert.equal((await request('/emails/schedule',mail,owner.token)).status,202);
  assert.equal((await request('/emails/schedule',mail,stranger.token)).status,409);
  assert.equal((await request('/emails/'+mail.clientMessageId,undefined,stranger.token,'GET')).status,404);
  assert.equal(await deliverNextDue(),false);
  await pool.query('DELETE FROM attachments WHERE id=$1',[file]);
  await pool.query("UPDATE numo_scheduled_mail SET next_attempt=now()-interval '1 minute',send_at=now()-interval '1 minute' WHERE id=$1",[mail.clientMessageId]);
  assert.equal(await deliverNextDue(),true);
  assert.equal(await deliverNextDue(),false);
  const sent=await request('/emails/'+mail.clientMessageId,undefined,stranger.token,'GET');
  assert.equal(sent.status,200); assert.equal(sent.data.email.attachments[0].filename,'Meeting deck.pptx');
  assert.match((await run('Show my scheduled emails','ask')).data.answer.text,/sent/);
});

test('a scheduled relay failure rolls back the message and retries the same identifier', async t => {
  const {deliverNextDue}=require('../dist/services/scheduledMail');
  const relay=t.mock.method(require('../dist/services/mailer'),'sendExternalEmail',async()=>false);
  const id=require('node:crypto').randomUUID();
  const job={clientMessageId:id,to:['client@example.test'],body:'Notes',subject:'Follow-up',
    sendAt:new Date(Date.now()+3600000).toISOString()};
  assert.equal((await request('/emails/schedule',job,owner.token)).status,202);
  const due=()=>pool.query('UPDATE numo_scheduled_mail SET next_attempt=now() WHERE id=$1',[id]);
  await due(); await deliverNextDue();
  assert.equal((await pool.query('SELECT 1 FROM emails WHERE id=$1',[id])).rowCount,0);
  assert.equal((await pool.query('SELECT attempts FROM numo_scheduled_mail WHERE id=$1',[id])).rows[0].attempts,1);
  relay.mock.mockImplementation(async()=>true);
  await due(); await deliverNextDue();
  assert.equal((await pool.query('SELECT status FROM numo_scheduled_mail WHERE id=$1',[id])).rows[0].status,'sent');
  assert.deepEqual(relay.mock.calls.map(c=>c.arguments[6]),[id,id]);
});
