import { Router } from 'express';
import { AuthRequest, authMiddleware } from '../middleware/auth';
import { searchInbox } from '../services/inboxSearch';
import { askYana, type ChatTurn } from '../services/inboxAnswer';
import type { ContactContext } from '../services/lastContact';
import { ensureMailTools } from '../services/scheduledMail';
import { ensureAttachmentStorage } from '../services/attachments';

const router = Router();
router.use(authMiddleware);
router.use((_req, _res, next) => { Promise.all([ensureMailTools(), ensureAttachmentStorage()]).then(() => next(), next); });
router.post('/query', async (req: AuthRequest, res) => {
  const { query, mode = 'ask', timeZone = 'UTC', history = [], contacts = {} } = req.body || {};
  const limit = mode === 'ask' ? 6000 : 500;
  if (typeof query !== 'string' || !query.trim() || query.length > limit || !['ask', 'search'].includes(mode)) {
    res.status(400).json({ error: 'Enter a question or search of up to ' + limit + ' characters.' }); return;
  }
  if (!Array.isArray(history) || history.length > 3 || !history.every((turn: ChatTurn) =>
    typeof turn?.question === 'string' && turn.question.length <= 1600 &&
    typeof turn.reply === 'string' && turn.reply.length <= 1200 &&
    Array.isArray(turn.sourceIds) && turn.sourceIds.length <= 6 && turn.sourceIds.every(id =>
      typeof id === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)))) {
    res.status(400).json({ error: 'Invalid conversation context.' }); return;
  }
  if (typeof timeZone !== 'string' || timeZone.length > 80) { res.sendStatus(400); return; }
  const address = (value: unknown) => typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(value);
  if (!contacts || typeof contacts !== 'object' || Array.isArray(contacts) ||
      (contacts.active !== undefined && !address(contacts.active)) ||
      (contacts.messageId !== undefined && (typeof contacts.messageId !== 'string' ||
        !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(contacts.messageId))) ||
      (contacts.names !== undefined && (!Array.isArray(contacts.names) || contacts.names.length > 20 ||
        !contacts.names.every((c: { name: string; email: string }) => typeof c?.name === 'string' && c.name.length <= 160 && address(c.email))))) {
    res.status(400).json({ error: 'Invalid contact context.' }); return;
  }
  try { new Intl.DateTimeFormat('en', { timeZone }); }
  catch { res.status(400).json({ error: 'Unrecognized time zone.' }); return; }
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  res.set('Cache-Control', 'private, no-store');
  try {
    const args = [query.trim(), timeZone, req.userId!, req.userEmail!] as const;
    const result = mode === 'ask' ? await askYana(...args, history, abort.signal, contacts as ContactContext) :
      { ...await searchInbox(...args), answer: null };
    if (!abort.signal.aborted) res.json(result);
  } catch {
    if (!abort.signal.aborted) res.status(500).json({ error: 'Mailbox search failed. Please try again.' });
  }
});
export default router;
