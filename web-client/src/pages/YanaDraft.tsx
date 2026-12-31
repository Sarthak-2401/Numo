import { useRef, useState } from 'react';
import { isDemo } from '../demo/mode';
import { emailAPI, encodeFile, newMessageId, type Attachment, type ComposeRequest, type MailboxFile } from '../services/api';

export interface CurrentMail {
  to?: string; cc?: string; bcc?: string; subject?: string; body?: string; files?: File[]; forwarded?: Attachment[];
}
export interface AssistantDraft {
  id: string; to: string; cc: string; bcc: string; subject: string; body: string;
  files: File[]; candidates: MailboxFile[]; selected: string[]; choices: string[]; needsFile: boolean;
  delivery: ReturnType<typeof deliveryFields> | null; replyToEmailId?: string;
}

// The API supplies an IST wall clock. Native datetime-local controls depend on
// the device's 12/24-hour preference, so show the period explicitly instead.
function deliveryFields(localTime: string) {
  const [date, time] = localTime.split('T');
  const [hour, minute] = time?.split(':') || ['', '00'];
  return { date, hour: hour ? String(Number(hour) % 12 || 12) : '', minute, period: Number(hour) >= 12 ? 'PM' : 'AM' };
}

function deliveryDate(fields: NonNullable<AssistantDraft['delivery']>) {
  const hour = Number(fields.hour) % 12 + (fields.period === 'PM' ? 12 : 0);
  return new Date(fields.date + 'T' + String(hour).padStart(2, '0') + ':' + fields.minute + ':00+05:30');
}

const displayIST = (date: Date) => date.toLocaleString('en-US', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
}) + ' IST';

export function prepareDraft(request: ComposeRequest, previous: AssistantDraft | null, current: CurrentMail): AssistantDraft {
  const delivery = request.localTime === undefined ? null : deliveryFields(request.localTime);
  if (request.kind === 'schedule' && previous) return { ...previous, id: newMessageId(), delivery };
  if (request.kind === 'new' && request.extendDraft && previous) {
    const to = request.target ? (request.recipients.length === 1 ? request.recipients[0] : '') : previous.to;
    return {
      ...previous, id: newMessageId(), to, choices: request.target ? request.recipients : previous.choices,
      delivery: delivery ?? previous.delivery, needsFile: previous.needsFile || request.needsFile,
      cc: to === previous.to ? previous.cc : '', bcc: to === previous.to ? previous.bcc : '',
      replyToEmailId: to === previous.to ? previous.replyToEmailId : undefined
    };
  }
  const useCurrent = request.kind === 'schedule' || (request.extendDraft && !request.needsFile);
  const candidates = useCurrent ? (current.forwarded || []).map(f => ({ ...f, subject: '', date: '', emailId: '' })) : request.files;
  return {
    id: newMessageId(), delivery,
    to: request.kind === 'new' ? (request.recipients.length === 1 ? request.recipients[0] : '') : current.to || '',
    cc: request.kind === 'schedule' ? current.cc || '' : '', bcc: request.kind === 'schedule' ? current.bcc || '' : '',
    subject: useCurrent ? current.subject || '' : request.subject, body: useCurrent ? current.body || '' : request.body,
    choices: request.kind === 'new' ? request.recipients : [], replyToEmailId: request.kind === 'new' ? request.replyToEmailId : undefined, needsFile: request.kind === 'new' && request.needsFile,
    files: useCurrent ? current.files || [] : [], candidates, selected: useCurrent || candidates.length === 1 ? candidates.map(f => f.id) : []
  };
}

const addresses = (value: string) => value.split(/[,;]/).map(s => s.trim()).filter(Boolean);

export function YanaDraft({ draft, names, change, finish, lock, disabled }: {
  names: Record<string, string>;
  draft: AssistantDraft; disabled: boolean; change: (d: AssistantDraft) => void;
  finish: (message: string) => void; lock: (busy: boolean) => void
}) {
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const pending = useRef(false);
  const update = (patch: Partial<AssistantDraft>) => { setError(''); change({ ...draft, ...patch, id: newMessageId() }); };
  const { delivery } = draft;
  const when = delivery && delivery.date && delivery.hour ? deliveryDate(delivery) : null;
  const contact = names[draft.to.trim()]?.trim();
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
    if (delivery && (!when || !Number.isFinite(when.getTime()) || when.getTime() <= Date.now())) { setError('Choose a future delivery time in IST.'); return; }
    pending.current = true; setSending(true); lock(true); setError('');
    try {
      const attachments = [...selected.map(f => ({ id: f.id })), ...await Promise.all(draft.files.map(encodeFile))];
      const mail = { clientMessageId: draft.id, to, cc, bcc, subject: draft.subject, body: draft.body, attachments, replyToEmailId: draft.replyToEmailId };
      if (when) {
        const { data } = await emailAPI.scheduleEmail(mail, when.toISOString());
        finish(data.status === 'queued' ? 'Scheduled for ' + displayIST(new Date(data.sendAt)) + '.' : 'Scheduled mail status: ' + data.status + '.');
      } else { await emailAPI.sendEmail(mail); finish((isDemo ? 'Demo email saved for ' : 'Email sent to ') + to.join(', ') + '.'); }
    } catch (e: any) { setError(e.response?.data?.error || 'Delivery could not be confirmed. Retry this draft.'); }
    finally { pending.current = false; setSending(false); lock(false); }
  }
  return <form className="yana-draft" aria-label="Email draft" onSubmit={e => e.preventDefault()}>
    <fieldset disabled={sending || disabled}>
      <legend>{delivery ? 'Schedule email' : 'Email draft'}</legend>
      {draft.choices.length > 1 && <label>Matching contacts<select value={draft.choices.includes(draft.to) ? draft.to : ''} onChange={e => update({ to: e.target.value })}>
        <option value="">Choose a contact</option>{draft.choices.map(c => <option key={c}>{c}</option>)}</select></label>}
      <label>To{contact ? ' · ' + contact : ''}<input aria-label="To" required value={draft.to} placeholder="Email addresses, separated by commas" onChange={e => update({ to: e.target.value, replyToEmailId: undefined })} /></label>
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
      {delivery && <div className="yana-delivery" role="group" aria-label="Delivery time in India">
        <label>Delivery date (IST)<input type="date" required value={delivery.date}
          onChange={e => update({ delivery: { ...delivery, date: e.target.value } })} /></label>
        <div className="yana-clock">
          <select aria-label="Hour" required value={delivery.hour} onChange={e => update({ delivery: { ...delivery, hour: e.target.value } })}>
            <option disabled value="">Hour</option>{Array.from({ length: 12 }, (_, i) => <option key={i}>{i + 1}</option>)}
          </select>:
          <select aria-label="Minute" value={delivery.minute} onChange={e => update({ delivery: { ...delivery, minute: e.target.value } })}>
            {Array.from({ length: 60 }, (_, i) => <option key={i}>{String(i).padStart(2, '0')}</option>)}
          </select>
          <select aria-label="AM or PM" value={delivery.period} onChange={e => update({ delivery: { ...delivery, period: e.target.value } })}>
            <option>AM</option><option>PM</option>
          </select>
        </div>
        {when && Number.isFinite(when.getTime()) && <strong>{displayIST(when)}</strong>}
      </div>}
      {error && <p role="alert">{error}</p>}
      <div><button type="button" className="yana-approve" onClick={e => { if (e.currentTarget.form?.reportValidity()) void submit(); }}>
        {sending ? 'Submitting…' : delivery ? 'Approve and schedule' : 'Approve and send'}</button>
        <button type="button" onClick={() => finish('Draft discarded.')}>Discard</button></div>
    </fieldset>
  </form>;
}
