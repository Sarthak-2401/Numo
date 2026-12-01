import pool from '../config/database';
import { mailAccess } from './attachments';

export interface SearchSource {
  id: string;
  conversationId: string | null;
  sender: string;
  senderEmail: string;
  subject: string;
  excerpt: string;
  date: Date;
}

const filler = new Set(('a an the and or of for on in at to as by with about regarding related ' +
  'i me my our we you can could would please tell show give find get list search any all ' +
  'mail mails email emails messages message inbox conversations conversation sent received ' +
  'what when where which who why how is was were are do did does have has had say says said ' +
  'summarize summary latest recent').split(' '));

// Compute calendar dates in the reader's timezone. PostgreSQL converts each boundary
// to a timestamp separately so the range also works across daylight-saving changes.
export function parseInboxQuery(input: string, zone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now);
  const part = (type: string) => Number(parts.find(p => p.type === type)?.value);
  const today = new Date(Date.UTC(part('year'), part('month') - 1, part('day')));
  const day = (offset: number) => new Date(today.getTime() + offset * 86400000).toISOString().slice(0, 10);
  const month = (offset: number) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + offset, 1)).toISOString().slice(0, 10);
  let start: string | null = null;
  let end: string | null = null;
  let remaining = input.replace(/\b(today|yesterday|(?:this|last) (?:week|month)|(?:past|last) (\d{1,3}) days?)\b/i, (match, _label, count) => {
    const label = match.toLowerCase();
    const monday = -((today.getUTCDay() + 6) % 7);
    if (count) { start = day(1 - Math.max(1, Number(count))); end = day(1); }
    else if (label.endsWith('month')) {
      const offset = label.startsWith('last') ? -1 : 0;
      start = month(offset); end = month(offset + 1);
    } else if (label.endsWith('week')) {
      const offset = monday + (label.startsWith('last') ? -7 : 0);
      start = day(offset); end = day(offset + 7);
    } else {
      const offset = label === 'yesterday' ? -1 : 0;
      start = day(offset); end = day(offset + 1);
    }
    return ' ';
  });
  const unread = /\bunread\b/i.test(remaining);
  const urgent = /\b(?:flagged (?:as )?urgent|marked (?:as )?urgent|urgent (?:emails?|mail|messages?))\b/i.test(remaining);
  if (unread) remaining = remaining.replace(/\bunread\b/gi, ' ');
  if (urgent) remaining = remaining.replace(/\b(?:(?:flagged|marked) (?:as )?)?urgent\b/gi, ' ');
  remaining = remaining.replace(/\bfrom\s*[?.!]?\s*$/i, '');
  let sender: string | null = null;
  remaining = remaining.replace(/\bfrom\s+(?:"([^"]+)"|(.+?))(?=\s+(?:about|regarding|with|containing|on the subject of)\b|[?!,;]|$)/i,
    (_match, quoted, name) => { sender = (quoted || name).trim().replace(/[.?!]+$/, ''); return ' '; });
  const words = remaining.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const terms = [...new Set(words.filter(word => !filler.has(word)))].slice(0, 20);
  return { sender, start, end, terms, unread, urgent };
}

export async function searchInbox(question: string, zone: string, userId: string, email: string, previousIds?: string[]) {
  const filters = parseInboxQuery(question, zone);
  const words = [...filters.terms];
  if (words.includes('deadline')) words.push('due');
  else if (words.includes('due')) words.push('deadline');
  const { rows } = await pool.query<SearchSource>(`
    WITH query AS (SELECT websearch_to_tsquery('english', $1) AS q),
    matches AS (
      SELECT e.id, e.conversation_id AS "conversationId", e.sender_email AS "senderEmail",
        coalesce(nullif(c.contact_name, ''), nullif(u.display_name, ''), e.sender_email) AS sender,
        coalesce(e.subject, '') AS subject, coalesce(e.body, '') AS body, e.created_at AS date,
        setweight(to_tsvector('english', coalesce(e.subject,'')), 'A') ||
        setweight(to_tsvector('english', coalesce(e.body,'')), 'B') ||
        to_tsvector('simple', concat_ws(' ', e.sender_email, u.display_name, c.contact_name)) AS document
      FROM emails e LEFT JOIN users u ON u.id = e.sender_id
      LEFT JOIN LATERAL (SELECT contact_name FROM contacts WHERE user_id = $2 AND contact_email = e.sender_email
                         ORDER BY updated_at DESC LIMIT 1) c ON true
      WHERE ${mailAccess} AND NOT (e.is_spam OR e.is_trash OR e.is_draft)
        AND (NOT ($9::boolean OR $10::boolean) OR EXISTS (SELECT 1 FROM email_recipients r
          WHERE r.email_id=e.id AND r.recipient_email=$3 AND (NOT $9 OR NOT r.is_read) AND (NOT $10 OR r.is_urgent)))
        AND ($8::uuid[] IS NULL OR e.id = ANY($8::uuid[]))
        AND ($4::text IS NULL OR strpos(lower(concat_ws(' ', e.sender_email, u.display_name, c.contact_name)), lower($4)) > 0)
        AND ($5::date IS NULL OR e.created_at >= ($5::date::timestamp AT TIME ZONE $7))
        AND ($6::date IS NULL OR e.created_at < ($6::date::timestamp AT TIME ZONE $7))
    ),
    ranked AS (
      SELECT matches.*, q FROM matches CROSS JOIN query
      WHERE $8::uuid[] IS NOT NULL OR $1 = '' OR document @@ q
      ORDER BY ts_rank_cd(document, q) DESC, date DESC, id LIMIT 20
    )
    SELECT id, "conversationId", "senderEmail", sender, subject, date,
      CASE WHEN char_length(body) <= 2000 THEN body WHEN $1 = '' THEN left(body, 2000) ELSE
        left(ts_headline('english', body, q, 'StartSel="", StopSel="", MaxFragments=2, MinWords=18, MaxWords=55, FragmentDelimiter=" … "'), 1400)
      END AS excerpt
    FROM ranked ORDER BY ts_rank_cd(document, q) DESC, date DESC, id`,
    [words.join(' OR '), userId, email, filters.sender, filters.start, filters.end, zone, previousIds ?? null, filters.unread, filters.urgent]);
  return { filters, sources: rows };
}
