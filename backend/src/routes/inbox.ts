import { Router } from 'express';
import { AuthRequest, authMiddleware } from '../middleware/auth';
import { searchInbox } from '../services/inboxSearch';
import { askYana, type ChatTurn } from '../services/inboxAnswer';

const router = Router();
router.use(authMiddleware);
router.post('/query', async (req: AuthRequest, res) => {
  const { query, mode = 'ask', timeZone = 'UTC', history = [] } = req.body || {};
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
  try { new Intl.DateTimeFormat('en', { timeZone }); }
  catch { res.status(400).json({ error: 'Unrecognized time zone.' }); return; }
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  res.set('Cache-Control', 'private, no-store');
  try {
    const args = [query.trim(), timeZone, req.userId!, req.userEmail!] as const;
    const result = mode === 'ask' ? await askYana(...args, history, abort.signal) :
      { ...await searchInbox(...args), answer: null };
    if (!abort.signal.aborted) res.json(result);
  } catch {
    if (!abort.signal.aborted) res.status(500).json({ error: 'Mailbox search failed. Please try again.' });
  }
});
export default router;
