import type { InboxResult, InboxSource, YanaTurn } from '../services/api';
import { demoNames, demoUser, getDemoMail, getDemoUser, getScheduled, type DemoMail as Mail } from './mailbox';

interface DemoQuery {
  query: string;
  mode: 'ask' | 'search';
  history: YanaTurn[];
  contacts?: { active?: string; messageId?: string; names: { name: string; email: string }[] };
}

const source = (m: Mail): InboxSource => ({
  id: m.id, conversationId: m.conversation_id, senderEmail: m.sender_email,
  sender: m.sender_name || m.sender_email, date: m.created_at, subject: m.subject, excerpt: m.body.slice(0, 500),
});
const reply = (text: string, mail: Mail[] = []): InboxResult => ({
  filters: { terms: [], sender: null, start: null, end: null }, sources: mail.map(source),
  answer: { status: 'answered', text, claims: [] },
});

// Demo scheduling supports today and tomorrow. Other dates use the same IST picker as live mail.
function demoTime(instruction: string) {
  const times = [...instruction.matchAll(/\b(\d{1,2})(?::(\d\d))?\s*(am|pm)\b/gi)];
  const match = times[0];
  if (times.length !== 1 || +match[1] < 1 || +match[1] > 12 || +match[2] > 59) return '';
  const remainder = instruction.replace(match[0], '').replace(/today/gi, '');
  if (/\b(?:next|yesterday|\w+day|after tomorrow|\d+[/-]\d+|\d+(?:th|st|nd|rd)? \w{3,}|\w{3,} \d+)\b/i.test(remainder)) return '';
  const now = new Date(Date.now() + 330 * 60_000);
  const time = new Date(now);
  time.setUTCHours(+match[1] % 12 + (/pm/i.test(match[3]) ? 12 : 0), Number(match[2] || 0), 0, 0);
  if (/tomorrow/i.test(instruction) || (time <= now && !/today/i.test(instruction))) time.setUTCDate(time.getUTCDate() + 1);
  return time > now ? time.toISOString().slice(0, 16) : '';
}

function draft(q: string, names: Record<string, string>, active: string | undefined, mail: Mail[]): InboxResult {
  const tail = /\s+(?:and (?:schedule|send) it (?:for )?)?(?:today|tomorrow) (?:at )?\d{1,2}(?::\d\d)?\s*[ap]m(?: ist)?[.?!]?$/i.exec(q);
  const request = tail && /\bschedule\b/i.test(q) ? q.slice(0, tail.index) : q;
  const content = /(?:\s+(saying|that|about|regarding)\s+|:\s+)([\s\S]+)$/i.exec(request);
  const header = request.slice(0, content?.index);
  const message = content?.[2];
  const timing = header + q.slice(request.length);
  const scheduled = /\b(?:schedule|today|tomorrow|\d{1,2}\s*[ap]m)\b/i.test(timing);
  const localTime = scheduled ? demoTime(timing) : undefined;
  const result = reply('Review the draft below. Delivery stays in this demo.');
  if (scheduled && /^(?:schedule|send) (?:it|this|the draft)\b/i.test(header) && !/\bto (?!go out)/i.test(header)) {
    result.compose = { kind: 'schedule', localTime: localTime || '' };
    return result;
  }
  const target = (header.match(/\bto (.+?)(?= (?:today|tomorrow|at|on|for|with)\b|$)/i)?.[1] ||
    header.match(/^(?:send|email|message|write) (?!(?:the|a|an|this)\s)(\S+)/i)?.[1] || '').replace(/[.,!?]+$/, '');
  const recipients = target.includes('@') ? [target] : !target || /^(?:him|her|them)$/i.test(target) ? (active ? [active] : []) :
    Object.keys(names).filter(email => names[email].toLowerCase() === target.toLowerCase());
  const greeting = 'Hi ' + (names[recipients[0]] || target || 'there') + ',\n\n';
  const deck = /\b(?:deck|slides|presentation)\b/i.test(header);
  const files = deck ? mail.flatMap(m => m.attachments.filter(f => f.available && /deck|slides|presentation/i.test(f.filename))
    .map(f => ({ ...f, emailId: m.id, date: m.created_at, subject: m.subject }))) : [];
  const topic = /^(?:about|regarding)$/i.test(content?.[1]) ? message?.replace(/[.?!]+$/, '') : '';
  const body = deck ? 'I’ve attached the meeting deck for your review.' : topic ?
    'Could you confirm the next steps for ' + topic + ' and let me know if anything is still pending?' : message || '';
  result.compose = {
    kind: 'new', recipients, target, localTime, files, needsFile: deck || /\battach(?:ment)?\b/i.test(header),
    subject: deck ? 'Meeting deck' : topic ? 'Follow-up on ' + topic : 'Quick update',
    body: body ? greeting + body + '\n\nThanks,\n' + getDemoUser().displayName : '',
  };
  return result;
}

function total(text: string, mail?: Mail): InboxResult {
  const lines = text.split(/[\n;]|,\s+/).map(line => line.trim()).filter(line => /\d/.test(line));
  const amounts = lines.map(line => /^[^\d%]*?(\d+)(?:\.(\d{1,2}))?$/.exec(line));
  if (!amounts.length || amounts.some(a => !a) || /[$€£%-]|\b(?:total|subtotal|tax id|phone|otp)\b/i.test(text)) {
    return reply('Open the grocery receipt or paste items with one price per line.');
  }
  const cents = amounts.map(a => Number(a[1] + (a[2] || '').padEnd(2, '0')));
  const sum = cents.reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(sum)) return reply('Choose a list with smaller amounts.');
  const result = reply('', mail ? [mail] : []);
  result.answer.calculation = {
    label: text.includes('₹') ? 'Total (₹)' : 'Total', equation: cents.map(c => c / 100).join(' + ') + ' = ' + sum / 100,
    inputs: lines.map(quote => ({ quote, sourceId: mail?.id || null })),
  };
  return result;
}

// The portfolio build answers from the current tab's messages, including edits and deletions.
export function demoQuery({ query, mode, history, contacts }: DemoQuery): InboxResult {
  const mail = getDemoMail();
  const q = query.trim().replace(/^(?:(?:can|could|would) you |please )+/i, '');
  const names = { ...demoNames, ...Object.fromEntries((contacts?.names || []).map(c => [c.email, c.name])) };
  const selected = mail.find(m => m.id === contacts?.messageId);
  const prior = history?.at(-1)?.sourceIds || [];
  const named = Object.keys(names).find(email => q.toLowerCase().includes(names[email].toLowerCase()));
  const active = named || selected?.conversation_id || contacts?.active;
  const thread = active ? mail.filter(m => m.conversation_id === active) : mail.filter(m => prior.includes(m.id));
  if (mode === 'ask') {
    if (/^(?:draft|schedule|send|write|compose|email|reply|message)\b/i.test(q)) return draft(q, names, selected?.conversation_id || contacts?.active, mail);
    if (/\bscheduled\b/i.test(q)) {
      const jobs = getScheduled().map(job => [job.subject, job.status, new Date(job.sendAt).toLocaleString('en-US',
        { timeZone: 'Asia/Kolkata', hour12: true }) + ' IST'].join(' · '));
      return reply(jobs.join('\n') || 'You have no scheduled demo emails.');
    }
    const pasted = q.match(/(?:[:?]\s*|\n+)([\s\S]+)/)?.[1];
    if (/\b(?:sum|total|add|spent|spend|how much)\b/i.test(q)) {
      if (pasted) return total(pasted);
      const receipt = /\b(?:receipts?|grocer\w*)\b/i.test(q) ? mail.find(m => /grocery receipt/i.test(m.subject)) :
        selected || thread[0] || mail.find(m => /receipt/i.test(m.subject));
      return total(receipt?.body || '', receipt);
    }
    if (/\b(?:phishing|scam|suspicious)\b/i.test(q)) {
      const scan = /^check for phishing[?.!]*$/i.test(q) || !thread.length ? mail : selected ? [selected] : thread;
      const suspicious = /\b(?:otp|password|click here|verify your account|suspended)\b/gi;
      const suspect = !pasted && scan.find(m => m.body.search(suspicious) >= 0);
      const signs = (pasted || suspect?.body || '').match(suspicious);
      if (!signs) return reply('No obvious warning signs in the text checked. This cannot verify the sender.');
      const result = reply('Possible phishing. Verify the request independently before following links or sharing codes.', suspect ? [suspect] : []);
      const warning = 'Warning signs include ' + [...new Set(signs)].slice(0, 4).map(s => '“' + s + '”').join(', ') + '.';
      if (suspect) result.answer.claims.push({ sourceId: suspect.id, text: warning, quote: suspect.subject });
      else result.answer.text += '\n' + warning;
      return result;
    }
    if (/\b(?:summari[sz]e|summary|recap|action items?)\b/i.test(q)) {
      const rows = /\b(?:launch|orbit)\b/i.test(q) ? mail.filter(m => /launch|orbit/i.test(m.subject + ' ' + m.body)) : thread;
      if (!rows.length) return reply('Open a conversation or ask me to summarize the design launch.');
      const highlights = rows.slice(0, 3);
      const result = reply('', highlights);
      result.answer.claims = highlights.map(m => {
        const point = (m.summary || m.body).replace(/\s+/g, ' ').trim();
        const short = point.length > 115 ? point.slice(0, 114).replace(/\s+\S*$/, '') + '…' : point;
        return { sourceId: m.id, text: '• ' + (short || m.subject || 'Attachment'), quote: m.sender_name + ' · ' + m.subject };
      });
      return result;
    }
    if (/\blast\b/i.test(q) && /\bwhen\b/i.test(q) && thread.length) {
      return reply('Last exchange with ' + (names[active] || thread[0].conversation_id) + ' on ' + new Date(thread[0].created_at).toLocaleString(), [thread[0]]);
    }
    if (!/\b(?:show|find|list|search|unread|urgent|mail|emails?|messages?|flagged|deck|attachments?)\b/i.test(q)) {
      return reply('I’m Yana. In this demo I can find urgent mail, summarize the design launch, total your receipt, check for phishing and draft a note to Ajay.');
    }
  }
  const terms = q.toLowerCase().replace(/\b(?:show|me|find|list|search|for|which|are|my|all|the|from|about|mail|emails?|messages?|flagged|unread|urgent|today|with|attachments?)\b/g, ' ').match(/[\p{L}\p{N}]+/gu) || [];
  const hits = mail.filter(m => {
    if (/\bunread\b/i.test(q) && (m.is_read || m.sender_email === demoUser.email)) return false;
    if (/\burgent\b/i.test(q) && !m.is_urgent) return false;
    if (/\btoday\b/i.test(q) && new Date(m.created_at).toDateString() !== new Date().toDateString()) return false;
    if (/\battachments?\b/i.test(q) && !m.attachments.length) return false;
    if (/\bfrom\b/i.test(q) && m.sender_email === demoUser.email) return false;
    const haystack = [names[m.conversation_id], m.conversation_id, m.sender_name, m.subject, m.body, ...m.attachments.map(f => f.filename)].join(' ').toLowerCase();
    return terms.every(term => haystack.includes(term));
  });
  return { filters: { terms, sender: null, start: null, end: null }, sources: hits.map(source), answer: null };
}
