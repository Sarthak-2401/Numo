const { before, test } = require('node:test');
const assert = require('node:assert/strict');
const { pool, request } = require('./app.cjs');
const { sessionFor } = require('../dist/services/session');
const { threadRequest } = require('../dist/services/threadAnalysis');

const peer = 'project@example.test';
let owner, suspiciousId, safeId;
before(async () => {
  process.env.OLLAMA_BASE_URL = 'https://disabled.example.test'; // Exercise the offline fallback.
  owner = sessionFor((await pool.query("INSERT INTO users (phone,email) VALUES ('1234567890','me@numo.test') RETURNING *")).rows[0]);
  async function receive(body, days) {
    const row = (await pool.query("INSERT INTO emails(sender_email,subject,body,created_at) VALUES($1,'Project',$2,now()-$3*interval '1 day') RETURNING id",
      [peer, body, days])).rows[0];
    await pool.query('INSERT INTO email_recipients(email_id, recipient_email) VALUES($1,$2)', [row.id, owner.user.email]);
    return row.id;
  }
  suspiciousId = await receive('Urgent! Share your OTP immediately.', 3);
  await receive('Hi!\nLaunch moved to Tuesday.', 2);
  await receive('Budget approved.', 1);
  safeId = await receive('Send the slides by Friday. ' + 'A long sentence. '.repeat(30), 0);
});

async function ask(query, contacts = { active: peer }) {
  const result = await request('/inbox/query', { query, contacts }, owner.token);
  assert.equal(result.status, 200);
  return result.data;
}

test('short chat summaries use the open or named chat and pasted summaries stand alone', async () => {
  const active = await ask('Summarize the chats.');
  const named = await ask('Give me a short summary of my chat with Ajay', {
    active: 'another@example.test', names: [{ email: peer, name: 'Ajay' }],
  });
  assert.deepEqual(named.answer, active.answer);
  assert.deepEqual(active.answer.claims.map(c => c.text), [
    '• Send the slides by Friday.', '• Budget approved.', '• Launch moved to Tuesday.',
  ]);
  const pasted = await ask('Summarize this chat:\n' + 'Launch soon '.repeat(30) + '\nNext week.\nBudget approved.\nNo more items.');
  assert.deepEqual(pasted.sources, []);
  const bullets = pasted.answer.text.split('\n');
  assert.equal(bullets.length, 3);
  assert.ok(bullets.every(point => point.startsWith('• ') && point.length <= 142));
});

test('chat checks cite the strongest message while selected email checks stay focused', async () => {
  const chat = await ask('Is the given chat a phishing mail?');
  assert.deepEqual(chat.sources.map(s => s.id), [suspiciousId]);
  assert.match(chat.answer.claims[0].text, /Likely phishing.*\n.*OTP/);
  const safe = await ask('Is this phishing?', { messageId: safeId });
  assert.match(safe.answer.claims[0].text, /No obvious phishing/);
  assert.deepEqual(safe.sources.map(s => s.id), [safeId]);
});

test('pasted phishing checks distinguish requests from reminders without using mailbox evidence', async () => {
  const warning = await ask('Check this for phishing: Never share your OTP with anyone.');
  assert.match(warning.answer.text, /No obvious phishing/);
  const suspicious = await ask('Is this chat phishing?\nVerify your account immediately at https://bit.ly/example');
  assert.deepEqual(suspicious.sources, []);
  assert.match(suspicious.answer.text, /Likely phishing/);
  assert.match(suspicious.answer.text, /immediately/);
  assert.match(suspicious.answer.text, /shortener/);
  const after = await ask('Please send your bank details immediately.\nIs this phishing?');
  assert.match(after.answer.text, /Likely phishing/);
  const html = await ask('Is this message a scam: <a href="https://other.example.test">https://bank.example.test</a>');
  assert.match(html.answer.text, /different host/);
  assert.equal(threadRequest('What is phishing'), undefined);
  assert.equal(threadRequest('Send an email to Ajay about this phishing scam'), undefined);
});
