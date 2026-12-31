const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseSchedule, scheduledLocalTime, stripSchedule } = require('../dist/services/yanaTime');

// The browser and UTC still see December 30. In India it's Thursday, December 31, 1:30 AM.
const now = new Date('2026-12-30T20:00:00Z');
const time = prompt => scheduledLocalTime(prompt, 'America/Los_Angeles', now);

test('Yana resolves relative dates and 12-hour delivery times against the IST calendar', () => {
  assert.equal(time('today at 12 PM'), '2026-12-31T12:00');
  assert.equal(time('tomorrow at 12:05 a.m. IST'), '2027-01-01T00:05');
  assert.equal(time('at 1 AM'), '2027-01-01T01:00');
  assert.equal(time('at 7:30pm IST on Friday'), '2027-01-01T19:30');
  assert.equal(time('next Thursday at noon'), '2027-01-07T12:00');
  assert.equal(time('day after tomorrow at midnight'), '2027-01-02T00:00');
});

test('Yana accepts Indian day-first dates, month names, and ISO dates', () => {
  for (const date of ['05/02/2027', '5-2-2027', '5th of February', 'Feb 5, 2027', '2027-02-05']) {
    assert.equal(time('Schedule this message on ' + date + ' at 6:15 PM IST'), '2027-02-05T18:15', date);
  }
  assert.equal(time('2028-02-29 at 19:15'), '2028-02-29T19:15');
});

test('Yana leaves impossible, ambiguous, past or missing times for the user to resolve', () => {
  for (const value of ['today at 1 AM', 'yesterday at 6 PM', '31 April 2027 at 9 AM', '2027-02-29 at 10 PM',
    'tomorrow at 13 PM', 'tomorrow at 0 AM', 'tomorrow at 9:65 AM', 'tomorrow at 9', '9 AM or 10 AM', '3 PM PST',
    '2027/44/10 at 9 AM', '31/02/27 at 10 PM']) {
    const result = parseSchedule('Schedule this email for ' + value, now);
    assert.equal(result.requested, true, value);
    assert.equal(result.localTime, null, value);
  }
});

test('Yana separates delivery instructions from recipients and dictated content', () => {
  for (const [input, prompt, localTime] of [
    ['Draft and schedule an email to Ajay saying I will be late tomorrow at 9 AM IST',
      'Draft an email to Ajay saying I will be late', '2027-01-01T09:00'],
    ['Send a mail to Ajay tomorrow at 9 am saying hello', 'Send a mail to Ajay saying hello', '2027-01-01T09:00'],
    ['Draft an email to Ajay about lunch and schedule it for 5:30 PM IST tomorrow',
      'Draft an email to Ajay about lunch', '2027-01-01T17:30'],
    ['Send it at 7 PM', 'Send it', '2026-12-31T19:00'],
    ['Draft and schedule a mail to Ajay saying "See you at 7 PM" tomorrow at 3 PM',
      'Draft a mail to Ajay saying "See you at 7 PM"', '2027-01-01T15:00'],
    ['Draft an email to Ajay saying see you at 6 PM and schedule it for tomorrow at noon',
      'Draft an email to Ajay saying see you at 6 PM', '2027-01-01T12:00'],
  ]) {
    assert.deepEqual(parseSchedule(input, now), { requested: true, prompt, localTime });
    assert.equal(stripSchedule(input), prompt);
  }
  for (const input of ['Send Ajay: Meet me tomorrow at 5 PM', 'Send Ajay a mail saying meet me at 9 AM',
    'Draft an email to Ajay about our meeting at 5 PM', 'Draft a reply to Ajay asking him to arrive by 7 PM',
    'Email Ajay\nPlease call at 9 AM']) {
    assert.deepEqual(parseSchedule(input, now), { requested: false, prompt: input, localTime: null });
  }
});
