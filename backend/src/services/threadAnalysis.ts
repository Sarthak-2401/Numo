// The prompt must request a check. Keywords inside pasted mail are evidence only.
function parseInstruction(instruction: string, pasted?: string) {
  if (/^(?:draft|write|compose|send|schedule|reply|forward|email|find|search)\b/i.test(instruction)) return;
  const chat = /\b(?:threads?|conversations?|chats?)\b/i.test(instruction);
  const selected = /\b(?:this|these|that|given|selected|current|open|latest|following|above|below|it)\b/i.test(instruction);
  const actions = /\b(?:action items?|next steps?|to-dos?)\b/i.test(instruction);
  const summary = /\b(?:summari[sz]e|summary|recap)\b/i.test(instruction);
  const scan = !summary && /\b(?:phish(?:ing)?|scam|fraud(?:ulent)?)\b/i.test(instruction) &&
    (chat || selected || Boolean(pasted) || /^(?:check|scan|analy[sz]e|is the (?:e-?mail|message))\b/i.test(instruction));
  const focus = selected && !/\bfrom\b/i.test(instruction) && /\b(?:messages?|e-?mails?|mail|this$|these$|it$)\b/i.test(instruction);
  if (!scan && !((summary || actions) && (chat || pasted || focus))) return;
  const target = !pasted && chat ? /\b(?:chats?|conversations?|threads?) (?:with|from) (.+?)(?= (?:in|as|for|is|a phishing)\b|$)/i.exec(instruction)?.[1] : undefined;
  return { instruction, pasted, scan, actions, chat, target };
}

export function threadRequest(question: string) {
  const parts = /^([^:\n?]+)(?:[:\n?]+\s*([\s\S]+))?$/.exec(question);
  const first = parseInstruction((parts?.[1] || question).trim(), parts?.[2]?.trim());
  if (first || !question.includes('\n')) return first;
  const split = question.lastIndexOf('\n');
  const last = question.slice(split + 1).trim();
  if (/^(?:is|does|check|scan|summari[sz]e|recap)\b/i.test(last)) return parseInstruction(last, question.slice(0, split).trim());
}

// Assess messages independently so that an urgent email and an unrelated
// security notice in the same conversation cannot combine into one warning.
export function phishing(text: string, html = '') {
  const content = (text + '\n' + html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  const signs: string[] = [];
  const sensitive = /\b(?:passwords?|OTPs?|one[- ]time (?:code|password)|verification code|login credentials|bank details|card (?:number|details)|CVV|(?:UPI |ATM )?PIN)\b/i;
  const pressure = /\b(?:act now|immediately|urgent(?: action)?|suspend(?:ed)?|block(?:ed)?|deactivat(?:e|ed)|within \d+ (?:hours?|minutes?))\b/i;
  const click = /\b(?:click (?:here|the link|this link)|verify (?:your )?(?:account|identity|KYC)|update (?:your )?KYC|claim (?:your )?(?:prize|reward))\b/i;
  const request = /\b(?:send|tell|share|enter|submit|confirm|provide|reply with|verify)\b/i;
  const asksForSecret = content.split(/[.!?]/).some(line => sensitive.test(line) && request.test(line) &&
    !/\b(?:never|do not|don't|don’t|will not|won't|won’t)\b/i.test(line));
  const secret = sensitive.exec(content)?.[0];
  const urgent = pressure.exec(content)?.[0];
  const lure = click.exec(content)?.[0];
  if (asksForSecret || (secret && (urgent || lure))) signs.push('“' + secret + '” refers to sensitive sign-in or financial details.');
  if (urgent) signs.push('“' + urgent + '” suggests pressure to act quickly.');
  if (lure) signs.push('“' + lure + '” prompts you to take action.');
  if (/https?:\/\/(?:\d+\.\d+\.\d+\.\d+|bit\.ly\b|tinyurl\.com\b|t\.co\b|xn--)/i.test(html + text))
    signs.push('A link uses a shortener, numeric host or encoded domain.');
  let mismatch = false;
  for (const link of html.matchAll(/<a\b[^>]*?href\s*=\s*["'](https?:\/\/[^"']+)["'][^>]*>\s*(https?:\/\/[^<\s]+)\s*<\/a>/gi)) {
    try {
      if (new URL(link[1]).hostname !== new URL(link[2]).hostname) {
        mismatch = true;
        signs.push('A displayed web address points to a different host.');
        break;
      }
    } catch { /* Ignore malformed web addresses. */ }
  }
  const risk = asksForSecret || mismatch || signs.length >= 2 ? 2 : signs.length;
  const verdict = risk === 2 ? 'Likely phishing. Avoid the links and verify the request independently.' :
    risk === 1 ? 'Possibly phishing. Check the sender independently before acting.' :
    'No obvious phishing indicators in the text or links I checked. This does not verify the sender.';
  return { risk, text: [verdict, ...signs.map(s => '• ' + s)].join('\n') };
}

export function shortPoint(input: string) {
  const point = input.replace(/\s+/g, ' ').trim().replace(/^(?:[-•*]|\d+[.)])\s+/, '');
  if (point.length <= 140) return point;
  return point.slice(0, 139).replace(/\s+\S*$/, '') + '…';
}
