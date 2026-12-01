import type { PoolClient } from 'pg';
import pool from '../config/database';
import { ensureAttachmentStorage, readAttachments } from './attachments';
import { deliverMail, DeliveryError, validateLocalRecipients, validateMail, type MailOwner, type OutgoingMail } from './delivery';

export async function inTransaction<T>(f: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const value = await f(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

let ready: Promise<void> | undefined;
export function ensureMailTools() {
  return ready ??= inTransaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(572034022)');
    await client.query(`ALTER TABLE email_recipients ADD COLUMN IF NOT EXISTS is_urgent boolean NOT NULL DEFAULT false;
      CREATE TABLE IF NOT EXISTS numo_scheduled_mail (
        id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        send_at timestamptz NOT NULL, next_attempt timestamptz NOT NULL, payload jsonb NOT NULL,
        status text NOT NULL DEFAULT 'queued', attempts integer NOT NULL DEFAULT 0, error text);
      CREATE INDEX IF NOT EXISTS numo_due_mail ON numo_scheduled_mail(next_attempt) WHERE status='queued'`);
  }).catch(error => { ready = undefined; throw error; });
}

export async function scheduleMail(owner: MailOwner, mail: OutgoingMail, when: unknown) {
  validateMail(mail);
  if (!mail.clientMessageId || mail.isDraft || typeof when !== 'string' || !Number.isFinite(Date.parse(when)))
    throw new DeliveryError(400, 'Choose a date and time for this message.');
  return inTransaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [mail.clientMessageId]);
    const existing = await client.query('SELECT user_id, status, send_at FROM numo_scheduled_mail WHERE id=$1', [mail.clientMessageId]);
    if (existing.rowCount) {
      const row = existing.rows[0];
      if (row.user_id !== owner.id) throw new DeliveryError(409, 'Message identifier unavailable');
      return { id: mail.clientMessageId, status: row.status, sendAt: row.send_at };
    }
    if (Date.parse(when) <= Date.now()) throw new DeliveryError(400, 'Choose a future delivery time.');
    const sent = await client.query('SELECT 1 FROM emails WHERE id=$1', [mail.clientMessageId]);
    if (sent.rowCount) throw new DeliveryError(409, 'Message identifier unavailable');
    await validateLocalRecipients(client, mail);
    const files = await readAttachments(client, mail.attachments ?? [], owner.id, owner.email);
    const snapshot = { ...mail, attachments: files.map(f => ({ ...f, content: f.content.toString('base64') })) };
    await client.query(`INSERT INTO numo_scheduled_mail(id,user_id,send_at,next_attempt,payload)
      VALUES ($1,$2,$3,$3,$4)`, [mail.clientMessageId, owner.id, when, snapshot]);
    return { id: mail.clientMessageId, status: 'queued', sendAt: when };
  });
}

export async function deliverNextDue() {
  await Promise.all([ensureMailTools(), ensureAttachmentStorage()]);
  return inTransaction(async client => {
    const { rows } = await client.query(`SELECT s.*, u.email, u.phone FROM numo_scheduled_mail s JOIN users u ON u.id=s.user_id
      WHERE status='queued' AND next_attempt <= now() ORDER BY next_attempt LIMIT 1 FOR UPDATE OF s SKIP LOCKED`);
    const row = rows[0];
    if (!row) return false;
    await client.query('SAVEPOINT delivery');
    try {
      await deliverMail(client, { id: row.user_id, email: row.email, phone: row.phone }, row.payload);
      await client.query("UPDATE numo_scheduled_mail SET status='sent', error=NULL, payload=payload-'attachments' WHERE id=$1", [row.id]);
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT delivery');
      const failed = row.attempts >= 4 || (error instanceof DeliveryError && error.status < 500);
      await client.query(`UPDATE numo_scheduled_mail SET attempts=attempts+1, status=$2, error=$3,
        next_attempt=now()+interval '1 minute'*(attempts+1) WHERE id=$1`,
        [row.id, failed ? 'failed' : 'queued', error instanceof DeliveryError ? error.message : 'Delivery failed']);
    }
    return true;
  });
}

export function startMailWorker() {
  async function poll() {
    try { for (let i = 0; i < 10 && await deliverNextDue(); i++) { /* drain due messages */ } }
    catch { console.error('Scheduled mail check failed. Will retry.'); }
    setTimeout(poll, 10_000).unref();
  }
  void poll();
}
