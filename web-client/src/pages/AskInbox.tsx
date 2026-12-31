import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Link, useMatch, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, ChevronDown, Mail, Minus, Search, Sparkles, X } from 'lucide-react';
import { emailAPI, queryInbox, type InboxResult, type InboxSource } from '../services/api';
import { YanaDraft, prepareDraft, type CurrentMail, type AssistantDraft } from './YanaDraft';
import { inboxPath, isDemo } from '../demo/mode';

const examples = ['Summarize the design launch', 'Total my receipt', 'Check for phishing',
  'Schedule an email to Ajay tomorrow at 9 AM about the launch', 'Show urgent emails', 'Show my scheduled emails'];

type Mode = 'ask' | 'search';
interface Turn {
  id: number;
  question: string;
  mode: Mode;
  result?: InboxResult;
  error?: string;
  outcome?: string;
}

function Highlight({ text, terms }: { text: string; terms: Set<string> }) {
  return <>{text.split(/([\p{L}\p{N}]+)/u).map((word, i) => terms.has(word.toLowerCase())
    ? <mark key={i}>{word}</mark> : word)}</>;
}

function SourceMessage({ id }: { id: string }) {
  const [mail, setMail] = useState<{ subject: string; sender_email: string; body: string; created_at: string }>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    emailAPI.getEmail(id).then(({ data }) => { if (active) setMail(data.email); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [id]);
  if (error) return <p role="alert">This message is unavailable.</p>;
  if (!mail) return <p role="status">Opening email…</p>;
  return <article className="ask-original">
    <h3>{mail.subject || '(No subject)'}</h3>
    <p>{mail.sender_email} · {new Date(mail.created_at).toLocaleString()}</p>
    <div>{mail.body || 'This email has no plain-text body.'}</div>
  </article>;
}

function Reply({ result }: { result: InboxResult }) {
  const groups = new Map<string, InboxSource[]>();
  for (const source of result.sources) {
    const id = source.conversationId || source.id;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(source);
  }
  const terms = new Set([...result.filters.terms, ...(result.filters.sender?.split(/\s+/) || [])].map(t => t.toLowerCase()));
  const sourceUrl = (id: string) => '/ask?message=' + encodeURIComponent(id);
  const answer = result.answer;
  const calculation = answer?.calculation;
  if (!groups.size && !answer) return <p>No matching emails. Try another sender, date range, or topic.</p>;
  return <>
    {answer?.text && <p className="yana-text">{answer.text}</p>}
    {calculation && <div className="ask-claim yana-calculation">
      <strong>{calculation.label}</strong><p>{calculation.equation}</p>
      {calculation.inputs.map((input, i) => <div key={i}>{input.sourceId
        ? <Link to={sourceUrl(input.sourceId)}><Mail size={14} /><span>“{input.quote}”</span></Link>
        : <small>“{input.quote}”</small>}</div>)}
    </div>}
    {result.answer?.claims.map((claim, i) => <div key={i} className="ask-claim">
      <p>{claim.text}</p>
      <Link to={sourceUrl(claim.sourceId)}><Mail size={14} /><span>“{claim.quote}”</span></Link>
    </div>)}
    {answer?.status === 'unavailable' && <p>Yana couldn’t reach the local model. Check that Ollama and your model are running, then try again.</p>}
    {answer?.status === 'insufficient' && <p>I need more information to answer that reliably. Try naming the sender or pasting the relevant text.</p>}
    {answer?.sourceLimit && <small>This answer uses the first {answer.sourceLimit} matching emails.</small>}
    {groups.size > 0 && <details className="ask-matches" open={answer?.status !== 'answered'}>
      <summary>Matching conversations ({groups.size})</summary>
      {[...groups.entries()].map(([id, messages]) => <article key={id}>
        <h3><Highlight text={messages[0].subject || '(No subject)'} terms={terms} /></h3>
        {messages.map(source => <Link key={source.id} to={sourceUrl(source.id)} className="ask-source">
          <span><strong><Highlight text={source.sender} terms={terms} /></strong> · {new Date(source.date).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
          {source.subject !== messages[0].subject && <strong><Highlight text={source.subject} terms={terms} /></strong>}
          <span><Highlight text={source.excerpt || source.subject} terms={terms} /></span>
          <small>Open original email</small>
        </Link>)}
      </article>)}
    </details>}
  </>;
}

interface Props {
  contactQuery: string;
  onContactQuery: (value: string) => void;
  searchInput: RefObject<HTMLInputElement | null>;
  activeAddress?: string;
  customNames: Record<string, string>;
  currentMail: CurrentMail;
  focusedId?: string;
}

export default function AskInbox({ contactQuery, onContactQuery, searchInput, activeAddress, customNames, currentMail, focusedId }: Props) {
  const navigate = useNavigate();
  const open = Boolean(useMatch('/ask'));
  const [params] = useSearchParams();
  const sourceId = params.get('message');
  const [draft, setDraft] = useState('');
  const [mode, setMode] = useState<Mode>('ask');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [outgoing, setOutgoing] = useState<AssistantDraft | null>(null);
  const [draftTurn, setDraftTurn] = useState<number>();
  const [submitting, setSubmitting] = useState(false);
  const openedEmail = useRef<string>(undefined);
  useEffect(() => { openedEmail.current = undefined; }, [activeAddress]);
  useEffect(() => { if (sourceId) openedEmail.current = sourceId; }, [sourceId]);
  const sequence = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const goBack = useRef<HTMLButtonElement>(null);
  const history = useRef<HTMLDivElement>(null);
  const lastTurn = useRef<HTMLDivElement>(null);
  const scrollOnReply = useRef(true);
  const last = turns[turns.length - 1];
  const busy = submitting || Boolean(last && !last.result && !last.error);

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (open) (sourceId ? goBack.current : composer.current)?.focus({ preventScroll: true });
  }, [open, sourceId]);
  useLayoutEffect(() => {
    const list = history.current;
    if (!open || sourceId || !list || !lastTurn.current || !scrollOnReply.current) return;
    // Keep the newest question and the beginning of its answer together in view.
    list.scrollTop += lastTurn.current.getBoundingClientRect().top - list.getBoundingClientRect().top - 12;
  }, [open, sourceId, last]);

  function show(trigger: HTMLElement) {
    opener.current = trigger;
    if (!open || sourceId) navigate('/ask');
    else composer.current?.focus();
  }
  function minimize() {
    navigate(inboxPath, { replace: true });
    const target = opener.current?.getClientRects().length ? opener.current : launcher.current;
    target?.focus({ preventScroll: true });
  }
  async function submit(text: string, action: Mode) {
    const question = text.trim();
    if (submitting || !question || (action === 'search' && question.length > 500)) return;
    const controller = new AbortController();
    pending.current?.abort();
    pending.current = controller;
    const id = ++sequence.current;
    scrollOnReply.current = true;
    setTurns(previous => [...previous.map(t => t.result || t.error ? t : { ...t, error: 'Search interrupted.' }), { id, question, mode: action }]);
    setDraft('');
    try {
      const chatContext = action === 'search' ? [] : turns.filter(t => t.result).slice(-3).map(t => {
        const { answer, sources } = t.result!;
        const reply = [answer?.text, ...(answer?.claims.map(c => c.text) ?? []),
          answer?.calculation && answer.calculation.label + ': ' + answer.calculation.equation].filter(Boolean).join('\n');
        const cited = [...(answer?.claims.map(c => c.sourceId) ?? []),
          ...(answer?.calculation?.inputs.flatMap(input => input.sourceId ? [input.sourceId] : []) ?? [])];
        return { question: t.question.slice(0, 1600), reply: reply.slice(0, 1200),
          sourceIds: [...new Set(cited.length ? cited : sources.map(s => s.id))].slice(0, 6) };
      });
      const lower = question.toLowerCase();
      const usableAddress = (address: string) => address.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(address);
      const names = Object.entries(customNames)
        .filter(([address, name]) => usableAddress(address) && name.trim() && (address === activeAddress || lower.includes(name.trim().toLowerCase())))
        .slice(0, 20).map(([email, name]) => ({ email, name: name.trim().slice(0, 160) }));
      const contacts = action === 'ask' ? { active: activeAddress && usableAddress(activeAddress) ? activeAddress : undefined,
        messageId: focusedId || openedEmail.current, names } : undefined;
      const { data } = await queryInbox(question, action, controller.signal, chatContext, contacts);
      if (!controller.signal.aborted) {
        setTurns(previous => previous.map(t => t.id === id ? { ...t, result: data } : t));
        if (data.compose) {
          const request = data.compose;
          setOutgoing(old => prepareDraft(request,old,currentMail)); setDraftTurn(id);
        }
      }
    } catch {
      if (!controller.signal.aborted) setTurns(previous => previous.map(t => t.id === id ? { ...t, error: 'Could not complete the request. Please try again.' } : t));
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  const status = busy ? (last.mode === 'ask' ? 'Thinking…' : 'Searching your mail…') : isDemo ? 'Demo · Simulated replies' : 'Your local AI assistant';
  return <>
    <button className="ask-entry" aria-haspopup="dialog" aria-expanded={open} aria-controls="ask-panel"
      onClick={e => { if (!draft && contactQuery) setDraft(contactQuery); show(e.currentTarget); }}>
      <Sparkles size={16} /> Ask Yana
    </button>
    <div className="inbox-search"><div>
      <Search size={16} color="var(--text-tertiary)" />
      <input type="text" ref={searchInput} placeholder="Search conversations" aria-label="Search conversations" maxLength={500}
        value={contactQuery} onChange={e => onContactQuery(e.target.value)}
        onKeyDown={e => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing || !contactQuery.trim()) return;
          e.preventDefault(); show(e.currentTarget); setMode('search'); void submit(contactQuery, 'search');
        }} />
      {contactQuery && <button type="button" aria-label="Clear search" onClick={() => onContactQuery('')}><X size={14} /></button>}
    </div></div>
    {createPortal(<div className={'ask-widget' + (activeAddress ? ' above-composer' : '')}
      onKeyDown={e => {
        if (e.key !== 'Escape' || !open) return;
        e.preventDefault(); e.stopPropagation();
        if (sourceId) navigate('/ask', { replace: true }); else minimize();
      }}>
      {open && <section id="ask-panel" className={turns.length || sourceId ? 'ask-panel' : 'ask-panel ask-intro'} role="dialog" aria-labelledby="ask-title">
        <header className="ask-header">
          <span className="ask-avatar"><Sparkles size={20} aria-hidden="true" /></span>
          <div><h2 id="ask-title">Yana</h2><p role="status">{status}</p></div>
          <button type="button" className="ask-minimize" aria-label="Minimize Yana" title="Minimize"
            onClick={minimize}><Minus size={18} /></button>
        </header>
        <div className="ask-history" ref={history} hidden={Boolean(sourceId)} role="log" aria-label="Assistant conversation"
          aria-live="polite" onScroll={e => {
            const el = e.currentTarget;
            scrollOnReply.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          }}>
          {isDemo ? <div className="demo-questions">
            <p>Hi, I’m Yana. Try a question about the sample inbox.</p>
            {examples.map(q => <button key={q} disabled={busy} onClick={() => { setMode('ask'); void submit(q, 'ask'); }}>{q}</button>)}
          </div> : <p className="ask-bubble ask-greeting">Hi, I’m Yana. Ask me about your mail or paste text to work with. Try “What’s the total on my travel receipts?”</p>}
          {turns.map(turn => <div className="ask-turn" key={turn.id} ref={turn === last ? lastTurn : undefined}>
            <p className="ask-bubble ask-question">{turn.question}</p>
            <div className="ask-bubble ask-reply">{turn.result ? <Reply result={turn.result} />
              : <p>{turn.error || (turn.mode === 'ask' ? 'Looking for an answer…' : 'Finding emails…')}</p>}</div>
            {turn.outcome && <p className="ask-bubble" role="status">{turn.outcome}</p>}
            {turn.id === draftTurn && outgoing && <YanaDraft draft={outgoing} names={customNames} change={setOutgoing} lock={setSubmitting} disabled={busy}
              finish={message=>{setOutgoing(null);setTurns(all=>all.map(t=>t.id===turn.id ? {...t,outcome:message} : t));}}/>}
          </div>)}
        </div>
        {sourceId ? <div className="ask-reader">
          <button type="button" className="ask-back" ref={goBack} onClick={() => navigate('/ask', { replace: true })}>
            <ArrowLeft size={15} /> Back to chat
          </button>
          <SourceMessage id={sourceId} key={sourceId} />
        </div> : <form className="ask-compose" onSubmit={e => { e.preventDefault(); if (!busy) void submit(draft, mode); }}>
          <div className="ask-modes" role="group" aria-label="Query mode">
            <button type="button" aria-pressed={mode === 'ask'} onClick={() => { setMode('ask'); composer.current?.focus(); }}><Sparkles size={13} />Ask a question</button>
            <button type="button" aria-pressed={mode === 'search'} onClick={() => { setMode('search'); composer.current?.focus(); }}><Search size={13} />Search mail</button>
          </div>
          {mode === 'search' && draft.length > 500 && <small role="status">Shorten the search to 500 characters.</small>}
          <div className="ask-input-row">
            <textarea ref={composer} rows={Math.min(4, draft.split('\n').length)} aria-label={mode === 'ask' ? 'Message Yana' : 'Search your emails'}
              title="Enter to send · Shift+Enter for a new line" placeholder={mode === 'ask' ? 'Message Yana…' : 'Search your emails…'}
              value={draft} maxLength={mode === 'ask' ? 6000 : 500} onChange={e => setDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                e.preventDefault();
                if (!e.repeat) e.currentTarget.form?.requestSubmit();
              }} />
            <button type="submit" className="ask-send" disabled={!draft.trim() || busy || (mode === 'search' && draft.length > 500)}
              aria-label={mode === 'ask' ? 'Send question' : 'Search emails'}><ArrowRight size={18} /></button>
          </div>
        </form>}
      </section>}
      <button type="button" ref={launcher} className="ask-launcher" aria-haspopup="dialog" aria-expanded={open} aria-controls="ask-panel"
        aria-label={open ? 'Hide Yana' : 'Open Yana'} title={open ? 'Hide Yana' : 'Ask Yana'}
        onClick={e => open ? minimize() : show(e.currentTarget)}>
        {open ? <ChevronDown size={24} /> : <Sparkles size={24} />}
      </button>
    </div>, document.body)}
  </>;
}
