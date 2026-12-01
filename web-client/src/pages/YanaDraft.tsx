import { useRef, useState } from 'react';
import { emailAPI, encodeFile, newMessageId, type Attachment, type ComposeRequest, type MailboxFile } from '../services/api';

export interface CurrentMail {
  to?: string; cc?: string; bcc?: string; subject?: string; body?: string; files?: File[]; forwarded?: Attachment[];
}
export interface AssistantDraft {
  id: string; to: string; cc: string; bcc: string; subject: string; body: string;
  files: File[]; candidates: MailboxFile[]; selected: string[]; choices: string[]; needsFile: boolean;
  schedule: boolean; localTime: string; replyToEmailId?: string;
}

export function prepareDraft(request: ComposeRequest, previous: AssistantDraft | null, current: CurrentMail): AssistantDraft {
  if (request.kind === 'schedule' && previous) return { ...previous, schedule: true, localTime: request.localTime };
  if (request.kind === 'new' && request.extendDraft && previous) {
    const to = request.target ? (request.recipients.length === 1 ? request.recipients[0] : '') : previous.to;
    return {
      ...previous, id: newMessageId(), to, choices: request.recipients, needsFile: true,
      cc: to === previous.to ? previous.cc : '', bcc: to === previous.to ? previous.bcc : '',
      replyToEmailId: to === previous.to ? previous.replyToEmailId : undefined
    };
  }
  const schedule = request.kind === 'schedule';
  const candidates = request.kind === 'new' ? request.files : (current.forwarded || []).map(f => ({ ...f, subject: '', date: '', emailId: '' }));
  return {
    id: newMessageId(), schedule, localTime: request.kind === 'schedule' ? request.localTime : '',
    to: request.kind === 'new' ? (request.recipients.length === 1 ? request.recipients[0] : '') : current.to || '',
    cc: schedule ? current.cc || '' : '', bcc: schedule ? current.bcc || '' : '',
    subject: request.kind === 'new' ? request.subject : current.subject || '', body: request.kind === 'new' ? request.body : current.body || '',
    choices: request.kind === 'new' ? request.recipients : [], replyToEmailId: request.kind === 'new' ? request.replyToEmailId : undefined, needsFile: request.kind === 'new' && request.needsFile,
    files: schedule ? current.files || [] : [], candidates, selected: schedule || candidates.length === 1 ? candidates.map(f => f.id) : []
  };
}

const addresses = (value: string) => value.split(/[,;]/).map(s => s.trim()).filter(Boolean);

export function YanaDraft({ draft, change, finish, lock, disabled }: {
  draft: AssistantDraft; disabled: boolean; change: (d: AssistantDraft) => void;
  finish: (message: string) => void; lock: (busy: boolean) => void
}) {
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const pending = useRef(false);
  const update = (patch: Partial<AssistantDraft>) => { setError(''); change({ ...draft, ...patch, id: newMessageId() }); };
  async function submit() {
    if (pending.current) return;
    const [to, cc, bcc] = [draft.to, draft.cc, draft.bcc].map(addresses);
    if (!to.length || [...to, ...cc, ...bcc].some(s => !/^\S+@[^\s@]+$/.test(s))) { setError('Enter a valid recipient email address.'); return; }
    const selected = draft.candidates.filter(f => draft.selected.includes(f.id));
    const count = selected.length + draft.files.length;
    if (draft.needsFile && !count) { setError('Choose a file to attach.'); return; }
    if (count > 5 || selected.reduce((n, f) => n + f.size_bytes, 0) + draft.files.reduce((n, f) => n + f.size, 0) > 3 * 1024 * 1024) {
      setError('Choose up to 5 files totaling 3 MiB or less.'); return;
    }
    if (!draft.body.trim() && !count) { setError('Enter a message or attach a file.'); return; }
    const when = new Date(draft.localTime);
    if (draft.schedule && (!Number.isFinite(when.getTime()) || when.getTime() <= Date.now())) { setError('Choose a future delivery time.'); return; }
    pending.current = true; setSending(true); lock(true); setError('');
    try {
      const attachments = [...selected.map(f => ({ id: f.id })), ...await Promise.all(draft.files.map(encodeFile))];
      const mail = { clientMessageId: draft.id, to, cc, bcc, subject: draft.subject, body: draft.body, attachments, replyToEmailId: draft.replyToEmailId };
      if (draft.schedule) {
        const { data } = await emailAPI.scheduleEmail(mail, when.toISOString());
        finish(data.status === 'queued' ? 'Scheduled for ' + new Date(data.sendAt).toLocaleString() + '.' : 'Scheduled mail status: ' + data.status + '.');
      } else { await emailAPI.sendEmail(mail); finish('Email sent to ' + to.join(', ') + '.'); }
    } catch (e: any) { setError(e.response?.data?.error || 'Delivery could not be confirmed. Retry this draft.'); }
    finally { pending.current = false; setSending(false); lock(false); }
  }
  return <form className="yana-draft" aria-label="Email draft" onSubmit={e => { e.preventDefault(); void submit(); }}>
    <fieldset disabled={sending || disabled}>
      <legend>{draft.schedule ? 'Schedule email' : 'Email draft'}</legend>
      {draft.choices.length > 1 && <label>Matching contacts<select value={draft.choices.includes(draft.to) ? draft.to : ''} onChange={e => update({ to: e.target.value })}>
        <option value="">Choose a contact</option>{draft.choices.map(c => <option key={c}>{c}</option>)}</select></label>}
      <label>To<input required value={draft.to} placeholder="Email addresses, separated by commas" onChange={e => update({ to: e.target.value, replyToEmailId: undefined })} /></label>
      <details open={draft.cc || draft.bcc ? true : undefined}><summary>Cc / Bcc</summary>
        <label>Cc<input value={draft.cc} onChange={e => update({ cc: e.target.value })} /></label>
        <label>Bcc<input value={draft.bcc} onChange={e => update({ bcc: e.target.value })} /></label></details>
      <label>Subject<input maxLength={500} value={draft.subject} onChange={e => update({ subject: e.target.value })} /></label>
      <label>Message<textarea aria-label="Message body" rows={4} value={draft.body} onChange={e => update({ body: e.target.value })} /></label>
      {draft.candidates.map(f => <label className="yana-file" key={f.id}><input type="checkbox" checked={draft.selected.includes(f.id)}
        onChange={e => update({ selected: e.target.checked ? [...draft.selected, f.id] : draft.selected.filter(id => id !== f.id) })} />
        {f.filename}{f.subject ? ' · ' + f.subject : ''}{f.date ? ' · ' + new Date(f.date).toLocaleDateString() : ''}</label>)}
      <label>Attach files<input type="file" multiple onChange={e => { update({ files: [...draft.files, ...Array.from(e.target.files || [])] }); e.target.value = ''; }} /></label>
      {draft.files.map((f, i) => <button type="button" key={i} onClick={() => update({ files: draft.files.filter((_, n) => n !== i) })}>Remove {f.name}</button>)}
      {draft.schedule && <label>Send at ({Intl.DateTimeFormat().resolvedOptions().timeZone})<input type="datetime-local" required
        value={draft.localTime} onChange={e => update({ localTime: e.target.value })} /></label>}
      {error && <p role="alert">{error}</p>}
      <div><button type="submit">{sending ? 'Submitting…' : draft.schedule ? 'Schedule email' : 'Send email'}</button>
        <button type="button" onClick={() => finish('Draft discarded.')}>Discard</button></div>
    </fieldset>
  </form>;
}
