import type { Attachment } from '../services/api';

export const demoUser = {
  id: 'numo-demo', displayName: 'Aarav Mehta', phone: '+1 202 555 0142', email: 'aarav@numo.example', language: 'en',
};

const ajay = 'ajay@numo.example';
const maya = 'maya@numo.example';
const shop = 'receipts@freshbasket.example';
const alert = 'alert@verify-now.example';
const tara = 'tara@fieldnotes.example';
const dev = 'dev@numo.example';
const studio = 'events@paperstudio.example';

export const demoNames: Record<string, string> = {
  [ajay]: 'Ajay', [maya]: 'Maya', [shop]: 'Fresh Basket', [alert]: 'Account Alerts',
  [tara]: 'Tara Bose', [dev]: 'Dev Shah', [studio]: 'Paper Studio',
};

export interface DemoMail {
  id: string;
  conversation_id: string;
  sender_email: string;
  sender_name: string;
  subject: string;
  body: string;
  summary?: string;
  created_at: string;
  is_read: boolean;
  is_urgent: boolean;
  recipients: { recipient_email: string; recipient_type: string; is_read: boolean }[];
  attachments: Attachment[];
}

// A small, downloadable Markdown slide deck. It can also be forwarded in the demo.
export const deck = new Blob([[
  '# Orbit / Launch review', '', 'Friday release · Design and engineering', '', '---', '',
  '## What changed', '', 'The dashboard now opens on the next deadline. The mobile toolbar stays within reach.', '', '---', '',
  '## Before release', '', '- Aarav reviews the final screens by 4 PM.', '- Ajay checks the mobile build.',
  '- Maya shares the launch announcement on Friday.', '',
].join('\n')], { type: 'text/markdown' });

export function seedMessages(): DemoMail[] {
  const now = Date.now();
  const messages: DemoMail[] = [];
  function note(peer: string, minutesAgo: number, subject: string, body: string,
    options: { sent?: boolean; unread?: boolean; urgent?: boolean; file?: boolean; summary?: string } = {}) {
    const from = options.sent ? demoUser.email : peer;
    messages.push({
      id: 'sample-' + messages.length, conversation_id: peer, sender_email: from,
      sender_name: options.sent ? demoUser.displayName : demoNames[peer], subject, body, summary: options.summary,
      created_at: new Date(now - minutesAgo * 60_000).toISOString(), is_read: !options.unread, is_urgent: !!options.urgent,
      recipients: [{ recipient_email: options.sent ? peer : demoUser.email, recipient_type: 'to', is_read: !options.unread }],
      attachments: options.file ? [{ id: 'orbit-deck', filename: 'Orbit meeting deck.md', size_bytes: deck.size, available: true }] : [],
    });
  }

  note(ajay, 0, 'Orbit launch', 'Can you approve the final screens by 4 PM today? The Orbit launch is set for Friday.',
    { unread: true, urgent: true, summary: 'Orbit launches Friday. Approve the final screens by 4 PM today.' });
  note(maya, 8, 'Launch review', 'Here’s the Orbit meeting deck. Slide three has everyone’s next steps.',
    { unread: true, file: true, summary: 'Maya shared the meeting deck with assignments on slide three.' });
  note(ajay, 16, 'Numo Message', 'The toolbar is in the right place now. I’ll check the dashboard after lunch.', { sent: true });
  note(shop, 24, 'Your grocery receipt', 'Daily essentials\nRice ₹50\nGroceries ₹400\nOil ₹79\nSoap ₹40', { unread: true });
  note(tara, 41, 'Saturday photo walk', 'Meet at the clock tower at 7 AM? We can get breakfast at the market afterwards.');
  note(ajay, 48, 'Numo Message', 'I moved the toolbar down on mobile and put the next deadline at the top of the dashboard.');
  note(alert, 68, 'Verify your account', 'Urgent! Your account will be suspended in 30 minutes. Click here to verify your account and share your OTP.', { unread: true });
  note(maya, 90, 'Numo Message', 'Could you send the slides from our meeting? I want to check who’s handling the announcement.', { sent: true });
  note(dev, 117, 'Weekend plans', 'I saved two seats for the 6 PM show. You’re in charge of popcorn!');
  note(ajay, 125, 'Numo Message', 'Could we try the controls at the bottom? They’re hard to reach on a phone.', { sent: true });
  note(studio, 180, 'Screen printing workshop', 'Your place is confirmed for Sunday at 11 AM. Bring a plain cotton tote and we’ll supply the ink.');
  note(ajay, 205, 'Orbit design review', 'The new Orbit dashboard is ready to test. How does it feel on your phone?',
    { summary: 'The new Orbit dashboard is ready for mobile testing.' });
  note(dev, 235, 'Numo Message', 'Any chance you can get tickets for Saturday?', { sent: true });
  note(tara, 1480, 'Numo Message', 'I finally got my camera back. Are we still on for the old town walk?', { sent: true });
  note(maya, 1600, 'Orbit project kickoff', 'I’ll write the launch announcement. Can you review the slides with Ajay?');
  return messages;
}
