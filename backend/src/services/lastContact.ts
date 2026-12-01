import pool from '../config/database';
import type { SearchSource } from './inboxSearch';

export type Direction = 'either' | 'sent' | 'received';
export interface TimingRequest { peer: string; direction: Direction }
export interface ContactContext {
  active?: string;
  messageId?: string;
  names?: { name: string; email: string }[];
}

// Recognize simple timestamp requests. Questions with a topic, date restriction
// or another task still go through Yana's normal planning and retrieval.
export function timingRequest(input: string): TimingRequest | undefined {
  const q = input.trim().replace(/[?!.]+$/, '').replace(/\s+/g, ' ')
    .replace(/^(?:hey yana,? |yana,? )/i, '')
    .replace(/^(?:(?:can|could) you |please )?(?:tell me |check |show me )/i, '');
  if (q.length > 240 || !/\b(?:last|latest|most recent)\b/i.test(q) ||
      /\b(?:about|regarding|before|after|yesterday|today|last (?:week|month|year)|and (?:tell|what|when|why|how))\b/i.test(q)) return;
  const who = /^who (?:did i|have i) (?:last |most recently )(talk(?:ed)? to|speak to|chat with|email|message|contact|hear from)$/i.exec(q);
  if (who) return { peer: '', direction: /email|message|contact/i.test(who[1]) ? 'sent' : /from/i.test(who[1]) ? 'received' : 'either' };
  if (/^who was the last person i (?:talked to|spoke to|chatted with)$/i.test(q)) return { peer: '', direction: 'either' };
  if (!/^(?:when\b|(?:what|at what) (?:was |is )?(?:the )?(?:last )?(?:time|date|timing)\b|(?:the )?(?:last time|timing)\b)/i.test(q)) return;
  const text = q.replace(/\s+last$/i, '');
  const incoming = /\b(?:did |time )(.+?) (?:last |most recently )?(?:email(?:ed)?|messag(?:e|ed)|writ(?:e|ten) to|wrote to|contact(?:ed)?) me$/i.exec(text);
  if (incoming) return { peer: incoming[1], direction: 'received' };
  const withPeer = /\b(?:talk(?:ed)?|speak|spoke|spoken|chat(?:ted)?|communicat(?:e|ed)|correspond(?:ed)?|exchang(?:e|ed) (?:emails?|messages?)|conversation|exchange) (?:to|with) (.+)$/i.exec(text);
  if (withPeer) return { peer: withPeer[1], direction: 'either' };
  const messageWith = /\b(?:email|mail|message) with (.+)$/i.exec(text);
  if (messageWith) return { peer: messageWith[1], direction: 'either' };
  const directed = /\b(?:emails?|mail|messages?|hear|heard|reply|response) (from|to) (.+)$/i.exec(text);
  if (directed) return { peer: directed[2], direction: directed[1].toLowerCase() === 'from' ? 'received' : 'sent' };
  const sent = /\bi (?:last |most recently )?(?:email(?:ed)?|messag(?:e|ed)|contact(?:ed)?|writ(?:e|ten) to|wrote to) (.+)$/i.exec(text);
  if (sent) return { peer: sent[1], direction: 'sent' };
  if (/\bwe (?:last )?(?:talk(?:ed)?|speak|spoke|chat(?:ted)?|exchang(?:e|ed) (?:emails?|messages?))$/i.test(text) ||
      /\bour (?:last|latest|most recent) (?:conversation|chat|exchange)$/i.test(text)) return { peer: 'them', direction: 'either' };
  if (/\bmy (?:last|latest|most recent) (?:conversation|chat|exchange)$/i.test(text)) return { peer: '', direction: 'either' };
}

interface Exchange extends SearchSource { address: string; name: string; outgoing: boolean }
const noSources = { filters: { sender: null, start: null, end: null, terms: [] }, sources: [] as SearchSource[] };
const explain = (text: string) => ({ ...noSources, answer: { status: 'answered' as const, claims: [], text } });

export async function lastContact(request: TimingRequest, zone: string, userId: string, email: string, context: ContactContext) {
  let peer = request.peer.trim().replace(/^["“]|["”]$/g, '');
  if (/^(?:them|him|her|this (?:person|contact)|each other)$/i.test(peer)) {
    if (!context.active) return explain('Which contact do you mean? Ask “When did I last talk to” followed by their name or email address.');
    peer = context.active;
  }
  if (/^(?:someone|anyone|somebody|anybody)$/i.test(peer)) peer = '';
  const search = peer.toLowerCase();
  const names = context.names || [];
  const addresses = names.filter(n => n.name.toLowerCase() === search).map(n => n.email.toLowerCase());
  const phone = /^[+\d][\d() -]+$/.test(peer) ? peer.replace(/\D/g, '').slice(-10) : '';
  const { rows } = await pool.query<Exchange>(`
    WITH exchanges AS (
      SELECT e.id, e.created_at AS date, lower(r.recipient_email) AS address, true AS outgoing
      FROM emails e JOIN email_recipients r ON r.email_id = e.id
      WHERE $4 <> 'received' AND e.sender_id = $2 AND NOT (e.is_spam OR e.is_trash OR e.is_draft)
        AND ($7::text IS NULL OR lower(r.recipient_email) = $7)
      UNION ALL
      SELECT e.id, e.created_at, lower(e.sender_email), false
      FROM email_recipients r JOIN emails e ON e.id = r.email_id
      WHERE $4 <> 'sent' AND r.recipient_email = $3 AND e.sender_id IS DISTINCT FROM $2
        AND NOT (e.is_spam OR e.is_trash OR e.is_draft)
        AND ($7::text IS NULL OR lower(e.sender_email) = $7)
    ), latest AS (
      SELECT DISTINCT ON (address) * FROM exchanges
      WHERE address <> lower($3) AND date IS NOT NULL
      ORDER BY address, date DESC, id DESC
    ), candidates AS (
      SELECT l.*, coalesce(nullif(c.contact_name,''), nullif(u.display_name,''), l.address) AS name,
        CASE WHEN $1 = '' OR l.address = $1 THEN 0
          WHEN l.address = ANY($5::text[]) OR lower(c.contact_name) = $1 OR lower(u.display_name) = $1
            OR split_part(l.address, '@', 1) = $1
            OR ($6 <> '' AND $6 IN (right(c.contact_phone,10), right(u.phone,10), split_part(l.address,'@',1))) THEN 1
          WHEN $1 = ANY(regexp_split_to_array(lower(concat_ws(' ', c.contact_name,u.display_name,split_part(l.address,'@',1))), '[[:space:]._-]+')) THEN 2
        END AS priority
      FROM latest l
      LEFT JOIN users u ON lower(u.email) = l.address
      LEFT JOIN LATERAL (SELECT contact_name, contact_phone FROM contacts
        WHERE user_id = $2 AND lower(contact_email) = l.address ORDER BY updated_at DESC, id LIMIT 1) c ON true
    ), ranked AS (
      SELECT *, dense_rank() OVER (ORDER BY priority) AS relevance,
        dense_rank() OVER (ORDER BY date DESC, id DESC) AS recency
      FROM candidates WHERE priority IS NOT NULL
    )
    SELECT r.id, r.date, r.address, r.name, r.outgoing, e.conversation_id AS "conversationId",
      e.sender_email AS "senderEmail", e.sender_email AS sender,
      coalesce(e.subject,'') AS subject, left(coalesce(e.body,''),240) AS excerpt
    FROM ranked r JOIN emails e ON e.id = r.id
    WHERE relevance = 1 AND ($1 <> '' OR recency = 1)
    ORDER BY r.date DESC, r.id DESC, r.address LIMIT 6`,
    [search, userId, email, request.direction, addresses, phone, search.includes('@') ? search : null]);
  if (!rows.length) {
    const detail = request.direction === 'sent' ? 'sent to' : request.direction === 'received' ? 'received from' : 'exchanged with';
    return explain('I couldn’t find an email you ' + detail + ' ' + (peer || 'another contact') + ' in your mailbox.');
  }
  if (peer && rows.length > 1) {
    return explain('Multiple contacts match “' + peer + '”. Ask again with a full email address, such as ' + rows.slice(0, 3).map(r => r.address).join(' or ') + '.');
  }
  const { address, name, outgoing, ...source } = rows[0];
  function label(address: string, name: string) {
    const display = names.find(n => n.email.toLowerCase() === address)?.name || name;
    return display === address ? address : display + ' (' + address + ')';
  }
  const recipients = rows.map(row => label(row.address, row.name));
  const when = new Intl.DateTimeFormat('en-IN', { timeZone: zone, year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true, timeZoneName: 'short' }).format(new Date(source.date));
  const who = outgoing ? (recipients.length === 6 ? 'recipients including ' : '') + recipients.join(', ') : label(address, name);
  const text = 'Your latest email ' + (outgoing ? 'to ' : 'from ') + who + ' was on ' + when + '.';
  return { ...noSources, sources: [source], answer: { status: 'answered' as const,
    claims: [{ text, sourceId: source.id, quote: source.subject || source.excerpt || source.senderEmail }] } };
}
