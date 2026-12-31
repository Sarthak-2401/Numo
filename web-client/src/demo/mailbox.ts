import type { Attachment, OutgoingMail } from '../services/api';
import { deck, demoUser, seedMessages, type DemoMail } from './seed';

export { demoNames, demoUser, type DemoMail } from './seed';

interface DemoMailbox {
  profile: typeof demoUser;
  aliases: { id: string; alias_email: string }[];
  messages: DemoMail[];
  jobs: { message: DemoMail; status: 'queued' | 'sent' }[];
}

const key = 'numo_demo_mailbox_v1';
let state: DemoMailbox | undefined;
// Visitor-provided files stay in page memory. Only the sample deck survives a reload.
const files = new Map<string, Blob>([['orbit-deck', deck]]);
const id = () => crypto.getRandomValues(new Uint32Array(4)).join('-');

function save(box: DemoMailbox) {
  try { sessionStorage.setItem(key, JSON.stringify(box)); }
  catch { /* A tab with storage blocked or full can still use its in-memory mailbox. */ }
}

function load(): DemoMailbox {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null') as DemoMailbox;
    if (saved?.profile.id === demoUser.id) {
      for (const message of [...saved.messages, ...saved.jobs.map(job => job.message)]) {
        for (const file of message.attachments) file.available = files.has(file.id);
      }
      return saved;
    }
  } catch { /* Start afresh when session storage is unavailable or damaged. */ }
  const box = { profile: { ...demoUser }, aliases: [], messages: seedMessages(), jobs: [] };
  save(box);
  return box;
}

export function resetDemo() {
  state = undefined;
  files.clear();
  files.set('orbit-deck', deck);
  try { sessionStorage.removeItem(key); } catch { /* In-memory mode. */ }
}

// The inbox already polls for updates. Deliver due messages locally on the next
// read, including when this tab is restored after the scheduled time.
function mailbox() {
  const box = state ??= load();
  const due = box.jobs.filter(job => job.status === 'queued' && Date.parse(job.message.created_at) <= Date.now());
  if (due.length) {
    for (const job of due) {
      job.status = 'sent';
      box.messages.push(job.message);
    }
    box.messages.sort((a, b) => b.created_at.localeCompare(a.created_at));
    save(box);
  }
  return box;
}

export function getDemoMail() { return mailbox().messages; }
export function getDemoUser() { return mailbox().profile; }
export function getScheduled() {
  return mailbox().jobs.map(({ message, status }) => ({
    id: message.id, subject: message.subject, sendAt: message.created_at, status,
    to: message.recipients.filter(r => r.recipient_type === 'to').map(r => r.recipient_email),
  }));
}

function compose(box: DemoMailbox, mail: OutgoingMail, when: Date): DemoMail {
  if (!mail.to?.[0]) throw new Error('Choose a recipient.');
  const attachments: Attachment[] = (mail.attachments || []).map(file => {
    if ('id' in file) {
      const original = box.messages.flatMap(m => m.attachments).find(f => f.id === file.id);
      if (!original?.available) throw new Error('Choose the file again to attach it.');
      return { ...original };
    }
    const content = new Blob([Uint8Array.from(atob(file.content), ch => ch.charCodeAt(0))], { type: file.contentType });
    const fileId = id();
    files.set(fileId, content);
    return { id: fileId, filename: file.filename, size_bytes: content.size, available: true };
  });
  return {
    id: mail.clientMessageId || id(), conversation_id: mail.to[0], sender_email: box.profile.email,
    sender_name: box.profile.displayName, subject: mail.subject || '', body: mail.body || '',
    created_at: when.toISOString(), is_read: true, is_urgent: false, attachments,
    recipients: (['to', 'cc', 'bcc'] as const).flatMap(recipient_type => (mail[recipient_type] || []).map(recipient_email =>
      ({ recipient_type, recipient_email, is_read: false }))),
  };
}

// Allow only the operations exposed by the demo UI. Unknown routes fail locally.
export function handleDemoRequest(method: string, url: string, data: any): unknown {
  const { pathname, searchParams } = new URL(url, 'https://numo.example');
  const path = pathname.replace(/^\/api\//, '/');
  const verb = method.toUpperCase();
  const payload = typeof data === 'string' ? JSON.parse(data) : data;
  const box = mailbox();
  if (verb === 'GET' && path === '/emails') {
    const sent = searchParams.get('folder') === 'sent';
    return { emails: box.messages.filter(m => (m.sender_email === demoUser.email) === sent) };
  }
  if (verb === 'POST' && (path === '/emails/send' || path === '/emails/schedule')) {
    const scheduled = path === '/emails/schedule';
    const when = scheduled ? new Date(payload.sendAt) : new Date();
    if (scheduled && !(when.getTime() > Date.now())) throw new Error('Choose a future delivery time.');
    const prior = box.jobs.find(job => job.message.id === payload.clientMessageId);
    if (prior) return { id: prior.message.id, status: prior.status, sendAt: prior.message.created_at };
    const existing = box.messages.find(m => m.id === payload.clientMessageId);
    if (existing) return { email: existing };
    const message = compose(box, payload, when);
    if (scheduled) box.jobs.unshift({ message, status: 'queued' });
    else box.messages.unshift(message);
    save(box);
    return scheduled ? { id: message.id, status: 'queued', sendAt: message.created_at } : { email: message };
  }
  const [, resource, emailId, action, fileId] = path.split('/');
  if (resource === 'emails' && emailId) {
    const email = box.messages.find(m => m.id === emailId);
    if (!email) throw new Error('This demo message is unavailable.');
    if (verb === 'GET' && !action) return { email };
    if (verb === 'GET' && action === 'attachments' && email.attachments.some(f => f.id === fileId && f.available)) {
      return files.get(fileId);
    }
    if (verb === 'DELETE' && !action) box.messages = box.messages.filter(m => m !== email);
    else if (verb === 'PUT' && action === 'urgent') email.is_urgent = Boolean(payload.urgent);
    else if (verb === 'PUT' && action === 'read') email.is_read = true;
    else throw new Error('This action is unavailable in the demo.');
    save(box);
    return { success: true };
  }
  if (path === '/settings' && verb === 'GET') {
    return { settings: { display_name: box.profile.displayName, language: box.profile.language, aliases: box.aliases } };
  }
  if (path === '/settings' && verb === 'PUT') {
    box.profile = { ...box.profile, displayName: payload.displayName ?? box.profile.displayName, language: payload.language ?? box.profile.language };
    save(box);
    return { success: true };
  }
  if (path === '/settings/aliases' && verb === 'POST') {
    const name = payload.aliasName.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)) throw new Error('Enter a valid alias name.');
    const alias = { id: id(), alias_email: name + '@numo.example' };
    if (alias.alias_email === demoUser.email || box.aliases.some(a => a.alias_email === alias.alias_email)) {
      throw new Error('That alias is already in use.');
    }
    box.aliases = [...box.aliases, alias];
    save(box);
    return { alias };
  }
  if (path.startsWith('/settings/aliases/') && verb === 'DELETE') {
    box.aliases = box.aliases.filter(a => a.id !== action);
    save(box);
    return { success: true };
  }
  throw new Error('This action is unavailable in the demo.');
}
