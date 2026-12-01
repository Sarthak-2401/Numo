import type { PoolClient } from 'pg';
import { sendExternalEmail } from './mailer';
import { attachmentFields, mailAccess, readAttachments } from './attachments';

const SMTP_DOMAIN = process.env.SMTP_DOMAIN || 'numo.local';
export class DeliveryError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export interface MailOwner { id: string; email: string; phone?: string }
export interface OutgoingMail {
  to: string[]; cc?: string[]; bcc?: string[]; subject?: string; body?: string; htmlBody?: string;
  isDraft?: boolean; replyToEmailId?: string; clientMessageId?: string; attachments?: unknown[];
}
export function validateMail(payload: OutgoingMail) {
  if (!payload || typeof payload !== 'object') throw new DeliveryError(400, 'Invalid message');
  if (payload.clientMessageId !== undefined && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(payload.clientMessageId))
    throw new DeliveryError(400, 'Invalid message identifier');
  for (const list of [payload.to ?? [], payload.cc ?? [], payload.bcc ?? []]) {
    if (!Array.isArray(list) || list.some(r => typeof r !== 'string' || !r.trim() || /[\r\n,;]/.test(r))) throw new DeliveryError(400, 'Invalid recipient');
  }
  if (!payload.isDraft && !payload.to?.length) throw new DeliveryError(400, 'At least one recipient is required');
}
export async function validateLocalRecipients(client: PoolClient, mail: OutgoingMail) {
  for (const recipient of new Set([...mail.to, ...(mail.cc || []), ...(mail.bcc || [])])) {
    const address = recipient.includes('@') ? recipient : recipient.replace(/[^0-9]/g, '').slice(-10) + '@' + SMTP_DOMAIN;
    if (address.endsWith('@' + SMTP_DOMAIN)) {
      const user = await client.query('SELECT 1 FROM users WHERE email=$1', [address]);
      if (!user.rowCount) throw new DeliveryError(400, 'This number/email (' + recipient + ') is not registered with numo');
    }
  }
}

// Immediate and scheduled delivery share one transaction owned by the caller.
export async function deliverMail(client: PoolClient, owner: MailOwner, payload: OutgoingMail) {
  validateMail(payload);
  const { to, cc = [], bcc = [], subject, body, htmlBody, isDraft = false, replyToEmailId, clientMessageId } = payload;
  if (clientMessageId) {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [clientMessageId]);
    const previous = await client.query(
      'SELECT id, sender_id, conversation_id, subject, created_at FROM emails WHERE id = $1', [clientMessageId]
    );
    if (previous.rows.length) {
      const email = previous.rows[0];
      if (email.sender_id !== owner.id) {
        throw new DeliveryError(409, 'Message identifier unavailable');
      }
      const acceptedFiles = await client.query(`SELECT ${attachmentFields} FROM attachments WHERE email_id=$1`, [email.id]);
      return {
        repeated: true, email: {
          id: email.id, conversationId: email.conversation_id, subject: email.subject, createdAt: email.created_at,
          attachments: acceptedFiles.rows
        }
      };
    }
  }
  if (!isDraft) await validateLocalRecipients(client, payload);

  const files = await readAttachments(client, payload.attachments ?? [], owner.id, owner.email);
  // Determine if this is a reply
  const isReply = !!replyToEmailId;
  let conversationId: string | null = null;

  if (isReply && replyToEmailId) {
    // Check if original email has been replied to
    const originalEmail = await client.query(
      `SELECT conversation_id, has_been_replied FROM emails e WHERE e.id = $1 AND ${mailAccess} FOR UPDATE`,
      [replyToEmailId, owner.id, owner.email]
    );

    if (!originalEmail.rowCount) throw new DeliveryError(404, 'Original email unavailable');
    if (originalEmail.rows.length > 0) {
      if (originalEmail.rows[0].has_been_replied) {
        throw new DeliveryError(400, 'This message has already been replied to');
      }
      conversationId = originalEmail.rows[0].conversation_id;

      // Mark original as replied
      await client.query(
        'UPDATE emails SET has_been_replied = TRUE WHERE id = $1',
        [replyToEmailId]
      );
    }
  }

  if (!conversationId && !isDraft) {
    // Find or create conversation
    const allRecipients = [...to, ...(cc || [])];

    if (allRecipients.length === 1) {
      // 1-to-1: find existing conversation
      const recipientEmail = allRecipients[0].includes('@')
        ? allRecipients[0]
        : `${allRecipients[0].replace(/[^0-9]/g, '').slice(-10)}@${SMTP_DOMAIN}`;

      const existingConv = await client.query(
        `SELECT c.id FROM conversations c
         JOIN conversation_participants cp1 ON c.id = cp1.conversation_id
         JOIN conversation_participants cp2 ON c.id = cp2.conversation_id
         WHERE cp1.user_id = (SELECT id FROM users WHERE email = $1)
         AND cp2.user_id = (SELECT id FROM users WHERE email = $2)
         AND c.is_group = FALSE
         LIMIT 1`,
        [owner.email, recipientEmail]
      );

      if (existingConv.rows.length > 0) {
        conversationId = existingConv.rows[0].id;
      }
    }

    if (!conversationId) {
      // Create new conversation
      const isGroup = allRecipients.length > 1;
      const convResult = await client.query(
        `INSERT INTO conversations (is_group, last_message_at) VALUES ($1, NOW()) RETURNING id`,
        [isGroup]
      );
      conversationId = convResult.rows[0].id;

      // Add sender as participant
      await client.query(
        `INSERT INTO conversation_participants (conversation_id, user_id)
         VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [conversationId, owner.id]
      );

      // Add recipients as participants
      for (const recipient of allRecipients) {
        const recipientEmail = recipient.includes('@')
          ? recipient
          : `${recipient.replace(/[^0-9]/g, '').slice(-10)}@${SMTP_DOMAIN}`;

        const recipientUser = await client.query(
          'SELECT id FROM users WHERE email = $1',
          [recipientEmail]
        );

        if (recipientUser.rows.length > 0) {
          await client.query(
            `INSERT INTO conversation_participants (conversation_id, user_id)
             VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [conversationId, recipientUser.rows[0].id]
          );
        }
      }
    }
  }

  // Update conversation last_message_at
  if (conversationId) {
    await client.query(
      'UPDATE conversations SET last_message_at = NOW() WHERE id = $1',
      [conversationId]
    );
  }

  // Insert email
  const emailResult = await client.query(
    `INSERT INTO emails (id, conversation_id, sender_id, sender_email, subject, body, html_body,
                         is_reply, reply_to_email_id, is_draft, has_attachments)
     VALUES (COALESCE($10::uuid, gen_random_uuid()), $1, $2, $3, $4, $5, $6, $7, $8, $9, $11) RETURNING *`,
    [conversationId, owner.id, owner.email, subject, body, htmlBody || body,
      isReply, replyToEmailId || null, isDraft, clientMessageId || null, files.length > 0]
  );

  const email = emailResult.rows[0];
  const acceptedFiles = [];
  for (const file of files) {
    const stored = await client.query(`INSERT INTO attachments (email_id, filename, mime_type, size_bytes, content, storage_path)
      VALUES ($1, $2, $3, $4, $5, 'database') RETURNING ${attachmentFields}`,
      [email.id, file.filename, file.contentType, file.content.length, file.content]);
    acceptedFiles.push(stored.rows[0]);
  }

  // Insert recipients
  const allRecipientEntries = [
    ...(to || []).map((r: string) => ({ email: r, type: 'to' })),
    ...(cc || []).map((r: string) => ({ email: r, type: 'cc' })),
    ...(bcc || []).map((r: string) => ({ email: r, type: 'bcc' })),
  ];

  for (const recipient of allRecipientEntries) {
    const recipientEmail = recipient.email.includes('@')
      ? recipient.email
      : `${recipient.email.replace(/[^0-9]/g, '').slice(-10)}@${SMTP_DOMAIN}`;

    await client.query(
      `INSERT INTO email_recipients (email_id, recipient_email, recipient_type)
       VALUES ($1, $2, $3)`,
      [email.id, recipientEmail, recipient.type]
    );
  }

  const externalRecipients = allRecipientEntries.filter(r =>
    r.email.includes('@') && !r.email.endsWith(`@${SMTP_DOMAIN}`));
  if (!isDraft && externalRecipients.length) {
    const relayAccepted = await sendExternalEmail(
      externalRecipients, subject || '(No Subject)', body || '', htmlBody || body || '',
      owner.phone || 'Numo user', owner.email || '', email.id, files
    );
    if (!relayAccepted) {
      throw new DeliveryError(502, 'The outgoing mail service could not accept this message.');
    }
  }
  return {
    repeated: false, email: {
      id: email.id, attachments: acceptedFiles, conversationId: email.conversation_id,
      subject: email.subject, createdAt: email.created_at
    }
  };
}
