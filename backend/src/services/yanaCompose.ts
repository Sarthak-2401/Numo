import { parseSchedule } from './yanaTime';

// Only interpret the header as a delivery instruction. A name or a file
// mentioned inside the message must not become a recipient or an attachment.
export function outgoingRequest(question: string) {
  const request = question.replace(/^help me (?:to )?/i, '');
  if (!/^(?:draft|write|compose|reply|follow[ -]?up|send|schedule|e-?mail|message|forward|share|attach|add)\b/i.test(request)) return;
  if (/^(?:add|attach|forward|share)\b/i.test(request) && !/\b(?:attachments?|files?|decks?|slides?|presentation)\b/i.test(request)) return;
  const { prompt, requested, localTime } = parseSchedule(request);
  const schedule = requested || /^schedule\b/i.test(request);
  const content = /(?:\s+(saying|that|asking|telling|about|regarding|to (?:ask|tell|remind|inform)|with (?:the )?(?:message|body))\b\s*:?\s*|\s*:\s+|\n+)([\s\S]+)$/i.exec(prompt);
  const header = prompt.slice(0, content?.index).trim().replace(/[,;.!?]+$/, '').trim().replace(/\s+to go out$/i, '');
  const attach = /\b(?:attachments?|files?|decks?|slides?|presentation)\b/i.test(header) && /^(?:send|e-?mail|forward|share|attach|add|schedule)\b/i.test(header);
  const writing = /^(?:draft|write|compose|reply|follow[ -]?up)\b/i.test(header) && /\b(?:reply|follow[ -]?up|e-?mail|mail|message)\b/i.test(header);
  if (!writing && !attach && !/^(?:schedule|send|e-?mail|message)\b/i.test(header)) return;

  // Both “send a mail to Ajay” and “send Ajay a mail” are common.
  const directed = /\bto\s+(.+?)(?=\s+(?:with|and attach|to go out)\b|$)/i.exec(header);
  const indirect = /^(?:send|e-?mail|forward|share|write|draft|schedule)\s+(?!(?:the|an?|my|this|that)\s)(.+?)\s+(?:the |an? |my )?(?:deck|slides?|presentation|file|attachment|e-?mail|mail|message)\b/i.exec(header);
  const direct = /^(?:send|e-?mail|message)\s+(.+)$/i.exec(header);
  let target = (directed?.[1] || indirect?.[1] || direct?.[1] || '').trim().replace(/[,;]+$/, '').replace(/^[“"](.*)[”"]$/, '$1');
  if (/^(?:it|this|that|(?:this |that |an? |the |my )?(?:mail|e-?mail|message|draft))$/i.test(target)) target = '';
  const existing = /^(?:schedule|send)(?:\s+(?:it|this|that|the draft|my draft)\b|$)/i.test(header);
  if (schedule && !target && !content && !attach && !writing) return { kind: 'schedule' as const, localTime: localTime || '' };

  const marker = content?.[1] || '';
  const text = content?.[2]?.trim() || '';
  const topic = /^(?:about|regarding)$/i.test(marker) ? text : '';
  const literal = !marker || /^(?:saying|that|with )/i.test(marker);
  const instruction = literal ? text.replace(/^[“"]|[”"]$/g, '') : '';
  const deck = attach && /\b(decks?|slides?|presentation)\b/i.test(header);
  return {
    kind: 'new' as const, prompt, target, topic, instruction, attach, deck,
    generate: writing || (!attach && !!text && !literal),
    extendDraft: /^(?:add|attach)\b/i.test(header) || (existing && !content),
    localTime: schedule ? localTime || '' : undefined,
    fallback: !literal && !topic ? text.replace(/^(?:him|her|them) (?:to )?/i, 'Please ') : '',
  };
}
