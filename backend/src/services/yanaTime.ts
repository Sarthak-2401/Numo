const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const month = '(?:' + months.flatMap(m => [m, m.slice(0, 3)]).concat('sept').join('|') + ')';
const ordinal = '\\d{1,2}(?:st|nd|rd|th)?';
const namedDate = '(?:' + ordinal + '\\s+(?:of\\s+)?' + month + '|' + month + '\\s+' + ordinal + ')(?:,?\\s+\\d{4})?';
const date = new RegExp('(?<![\\w@.])(?:(?:on|for)\\s+)?(?:the\\s+)?(' + [
  'day after tomorrow', 'today', 'tomorrow', 'yesterday', '(?:(?:this|next) )?(?:' + weekdays.join('|') + ')',
  '\\d{4}-\\d{1,2}-\\d{1,2}', '\\d{1,2}[/-]\\d{1,2}[/-]\\d{4}', namedDate,
].join('|') + ')\\b(?![@.\\/-]\\w)(?:\\s+(?:morning|afternoon|evening|night)\\b)?', 'gi');
const clock = /(?<![\w@.:])(?:(?:at|for)\s+)?(noon\b|midnight\b|\d{1,2}(?::\d{2})?\s*[ap]\.?\s*m\b\.?|\d{1,2}:\d{2}\b)(?:\s*(?:IST|Indian? Standard Time)\b)?(?![@.:]\w)/gi;

function readClock(input: string) {
  if (input === 'noon') return 12 * 60;
  if (input === 'midnight') return 0;
  const parts = /^(\d{1,2})(?::(\d\d))?\s*([ap])?/.exec(input)!;
  const hour = Number(parts[1]), minute = Number(parts[2] || 0), period = parts[3];
  if (minute > 59 || (period ? hour < 1 || hour > 12 : hour > 23)) return null;
  return (period ? hour % 12 + (period === 'p' ? 12 : 0) : hour) * 60 + minute;
}

function deliveryTime(day: string, time: string, now: Date) {
  const minutes = readClock(time);
  if (minutes === null || day === 'yesterday') return null;
  // Work on the IST wall clock throughout, independent of both browser and server zones.
  const current = new Date(now.getTime() + 330 * 60_000);
  const when = new Date(current);
  when.setUTCHours(0, minutes, 0, 0);
  const weekday = weekdays.indexOf(day.split(' ').pop()!);
  if (!day) {
    if (when <= current) when.setUTCDate(when.getUTCDate() + 1);
  } else if (day.endsWith('tomorrow')) {
    when.setUTCDate(when.getUTCDate() + (day === 'tomorrow' ? 1 : 2));
  } else if (weekday >= 0) {
    const delta = (weekday - current.getUTCDay() + 7) % 7;
    when.setUTCDate(when.getUTCDate() + (delta || (day.startsWith('next') || when <= current ? 7 : 0)));
  } else if (day !== 'today') {
    const numbers = day.match(/\d+/g)!.map(Number);
    const name = day.match(/[a-z]{3,}/)?.[0];
    const [d, m, year] = name ? [numbers[0], months.findIndex(s => s.startsWith(name)) + 1, numbers[1]] :
      /^\d{4}-/.test(day) ? numbers.reverse() : numbers;
    when.setUTCFullYear(year ?? current.getUTCFullYear(), m - 1, d);
    if (year === undefined && when <= current) when.setUTCFullYear(current.getUTCFullYear() + 1, m - 1, d);
    // Date normalizes impossible dates, e.g. 31 April, into the following month.
    if (when.getUTCMonth() !== m - 1 || when.getUTCDate() !== d) return null;
  }
  return when > current ? when.toISOString().slice(0, 16) : null;
}

/** Parse only delivery instructions. Keep dates inside the dictated message intact. */
export function parseSchedule(input: string, now = new Date()) {
  const tail = /(?:\band\s+|[,;]\s*|\bthen\s+)(?:then\s+)?(?:schedule|send)(?:\s+(?:it|this|the (?:e-?mail|message)))?(?:\s+to go out)?(?=\s+(?:at|on|for|today|tomorrow|\d)|$)/i.exec(input);
  const split = tail?.index ?? 0;
  const command = input.slice(split);
  const body = /\b(?:saying|that|telling|asking|about|regarding|to (?:ask|tell|remind|inform)|with (?:the )?(?:message|body|subject))\b|:\s+|\n/i.exec(command);
  const instructions = command.slice(0, body?.index);
  const explicit = /(?:^|\s)schedule(?:\s|$)/i.test(instructions);
  let range = instructions, prefix = '';
  if (body && explicit && instructions.search(clock) < 0 && instructions.search(date) < 0) {
    // “Draft and schedule an email to Ajay saying hello tomorrow at 9 PM.”
    const quoted = /^\s*:?\s*[“"][^”"]*[”"]/.exec(command.slice(body.index + body[0].length));
    const start = quoted ? body.index + body[0].length + quoted[0].length : 0;
    const suffix = command.slice(start);
    if (suffix.search(clock) >= 0) {
      prefix = command.slice(0, start);
      range = suffix;
    }
  }
  const days = [...range.matchAll(date)];
  const times = [...range.matchAll(clock)];
  const requested = explicit || times.length > 0 || (days.length > 0 && range === instructions);
  if (!requested) return { requested, prompt: input, localTime: null };
  const remainder = range.replace(date, '').replace(clock, '');
  const ambiguous = days.length > 1 || times.length !== 1 ||
    /\b(?:UTC|GMT|[PECM][SD]T|BST|CET|\d{1,4}[/-]\d{1,2}[/-]\d{1,4})\b/i.test(remainder);
  const localTime = ambiguous ? null : deliveryTime(days[0]?.[1].toLowerCase() || '', times[0][1].toLowerCase(), now);
  const cleaned = remainder.replace(/\s+,/g, ',').replace(/[ \t]{2,}/g, ' ');
  const draft = ambiguous && range !== instructions ? command : prefix + cleaned + command.slice(prefix.length + range.length);
  const prompt = (tail ? input.slice(0, split) : draft
    .replace(/^(draft|write|compose) and schedule\b/i, '$1')).trim().replace(/[,;]\s*$/, '');
  return { requested, prompt, localTime };
}

export function stripSchedule(prompt: string) {
  return parseSchedule(prompt).prompt;
}

export function scheduledLocalTime(prompt: string, _zone: string, now = new Date()) {
  return parseSchedule(prompt, now).localTime;
}
