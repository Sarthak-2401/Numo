const { test } = require('node:test');
const assert = require('node:assert/strict');
const nodemailer = require('nodemailer');
const { SMTPServer } = require('smtp-server');
const { simpleParser } = require('mailparser');
const { sendAccountEmail } = require('../dist/services/mailer');

test('account mail retries a transient SMTP rejection and delivers the same link', async t => {
  let recipients = 0;
  const messages = [];
  const server = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS'], disableReverseLookup: true,
    onRcptTo(_address, _session, callback) {
      recipients++;
      if (recipients === 1) return callback(Object.assign(new Error('Temporary relay failure'), { responseCode: 451 }));
      callback();
    },
    onData(stream, _session, callback) {
      let body = '';
      stream.on('data', chunk => { body += chunk.toString(); });
      stream.on('end', () => { messages.push(body); callback(); });
    },
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const createTransport = nodemailer.createTransport.bind(nodemailer);
  t.mock.method(nodemailer, 'createTransport', () => createTransport({
    host: '127.0.0.1', port: server.server.address().port, secure: false,
  }));
  process.env.NODE_ENV = 'development';
  process.env.RECOVERY_TEST_SMTP_HOST = 'localhost';
  t.after(() => { delete process.env.RECOVERY_TEST_SMTP_HOST; });
  const link = 'http://localhost:3000/recover#' + 'a'.repeat(64);
  await sendAccountEmail('recovery@example.test', 'Sign-in link', link);
  assert.equal(recipients, 2);
  assert.equal(messages.length, 1);
  assert.equal((await simpleParser(messages[0])).text.trim(), link);
});

test('permanent SMTP rejection is reported without repeated delivery attempts', async t => {
  let attempts = 0;
  let closed = false;
  process.env.RECOVERY_TEST_SMTP_HOST = 'localhost';
  process.env.NODE_ENV = 'development';
  t.after(() => { delete process.env.RECOVERY_TEST_SMTP_HOST; });
  t.mock.method(nodemailer, 'createTransport', () => ({
    async sendMail() { attempts++; throw Object.assign(new Error('Rejected'), { responseCode: 550 }); },
    close() { closed = true; },
  }));
  await assert.rejects(sendAccountEmail('recovery@example.test', 'Sign-in link', 'Link'), /Rejected/);
  assert.equal(attempts, 1);
  assert.equal(closed, true);
});

test('continued network failure stops after one retry', async t => {
  let attempts = 0;
  process.env.RECOVERY_TEST_SMTP_HOST = 'localhost';
  process.env.NODE_ENV = 'development';
  t.after(() => { delete process.env.RECOVERY_TEST_SMTP_HOST; });
  t.mock.method(nodemailer, 'createTransport', () => ({
    async sendMail() { attempts++; throw Object.assign(new Error('Disconnected'), { code: 'ECONNRESET' }); },
    close() {},
  }));
  await assert.rejects(sendAccountEmail('recovery@example.test', 'Sign-in link', 'Link'), /Disconnected/);
  assert.equal(attempts, 2);
});
