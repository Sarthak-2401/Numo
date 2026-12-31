import type { SearchSource } from './inboxSearch';

export interface Evidence { sourceId: string | null; quote: string }
export interface Calculation { label: string; equation: string; inputs: Evidence[] }

// Evaluate ordinary arithmetic only. Model-generated formulas can reference the
// verified operands by letter, plus the constants used for percentages and means.
function arithmetic(formula: string, lookup: (token: string) => number) {
  const tokens = formula.match(/\d+(?:\.\d+)?|[A-Za-z]+|[^\s]/g) || [];
  if (!tokens.length || tokens.length > 100) throw new Error('Invalid formula');
  let index = 0;
  function factor(): number {
    const token = tokens[index++];
    if (token === '-') return -factor();
    if (token === '(') {
      const value = sum();
      if (tokens[index++] !== ')') throw new Error('Missing parenthesis');
      return value;
    }
    if (!token || !/^(?:\d+(?:\.\d+)?|[A-Za-z]+)$/.test(token)) throw new Error('Missing operand');
    return lookup(token);
  }
  function product() {
    let value = factor();
    while (tokens[index] === '*' || tokens[index] === '/') {
      const operator = tokens[index++];
      const next = factor();
      value = operator === '*' ? value * next : value / next;
    }
    return value;
  }
  function sum() {
    let value = product();
    while (tokens[index] === '+' || tokens[index] === '-') {
      const operator = tokens[index++];
      const next = product();
      value = operator === '+' ? value + next : value - next;
    }
    return value;
  }
  const result = sum();
  if (index !== tokens.length || !Number.isFinite(result) || Math.abs(result) > Number.MAX_SAFE_INTEGER) throw new Error('Invalid result');
  if (Number.isSafeInteger(result)) return String(result);
  return new Intl.NumberFormat('en', { maximumSignificantDigits: 15, useGrouping: false }).format(result);
}

export function simpleArithmetic(question: string): Calculation | undefined {
  const formula = question.trim().replace(/^(?:what is|what's|calculate|evaluate)\s+/i, '').replace(/[?=]$/, '').trim()
    .replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
  if (!/^[\d.\s()+*/-]+$/.test(formula) || !/[+*/-]/.test(formula)) return;
  try {
    return { label: 'Result', equation: formula + ' = ' + arithmetic(formula, Number), inputs: [] };
  } catch { return; }
}

// Keep ordinary itemized totals independent of the model. Only explicit references
// to a single message may use the open mail when no list was pasted.
export function totalRequest(question: string): { pasted: string } | { selected: true } | undefined {
  const request = /^(?:(?:hey )?yana,?\s+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:sum|total|add(?: up)?|(?:what(?:'s| is)|calculate|find|give me|tell me) (?:the )?(?:sum|total))\b/i;
  const lastLine = question.lastIndexOf('\n');
  const tail = question.slice(lastLine + 1).trim();
  if (lastLine > 0 && request.test(tail) && !/\d/.test(tail) && /\d/.test(question.slice(0, lastLine))) {
    return { pasted: question.slice(0, lastLine) };
  }
  const intent = request.exec(question);
  if (!intent || /\b(?:attach(?:ment)?|draft|schedule|send|recipient|average|percent|excluding|except)\b/i.test(question)) return;
  const rest = question.slice(intent[0].length).trim();
  if (/\d/.test(rest)) {
    const pasted = rest.replace(/^[^\d\n:?!]*[:\n?!]/, '').replace(/^(?:the )?total\b/i, '').trim();
    return { pasted };
  }
  if (/\badd$/i.test(intent[0]) && !/\b(?:amounts?|numbers?|costs?|prices?|expenses?|values?)\b/i.test(rest)) return;
  if (/\b(?:this|that|selected|open|latest|last|given|following) (?:e-?mail|mail|message|chat)[.?!]*$/i.test(rest)) return { selected: true };
}

// Accept one price per item. Leave quantities, dates, mixed currencies and
// existing totals out of this shortcut rather than reporting a partial sum.
export function itemizedTotal(text: string, sourceId: string | null = null): Calculation | undefined {
  const inputs: Evidence[] = [];
  const values: string[] = [];
  let currency = '';
  let cents = 0n;
  for (const row of text.split(/[\n\\;]|,\s+|\s+and\s+/i)) {
    const quote = row.trim();
    if (!/\d/.test(quote)) continue;
    if (/\b(?:subtotal|total|date|phone|tel|id|ref|account|order|invoice|otp|pin|code|year)\b|[#%]/i.test(quote)) return;
    // A detached hyphen is a list marker or separator. Keep signs attached to the price.
    const line = normalize(quote).replace(/(?:^| )- /g, ' ');
    const match = /(?:^|[ :=])([+−-]?)(₹|INR|Rs\.?|\$|USD|£|GBP|€|EUR)? ?([+−-]?)([\d,]+)(?:\.(\d{1,2}))?[.?!]?$/i.exec(line);
    if (!match || /\d/.test(line.slice(0, match.index))) return;
    const [, sign, unit, afterCurrency, whole, fraction = ''] = match;
    if (sign && afterCurrency || !/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})$/.test(whole)) return;
    if (unit) {
      const code = /^(?:₹|inr|rs)/i.test(unit) ? 'INR' : /^(?:\$|usd)/i.test(unit) ? 'USD' : /^(?:£|gbp)/i.test(unit) ? 'GBP' : 'EUR';
      if (currency && currency !== code) return;
      currency = code;
    }
    const negative = /[-−]/.test(sign + afterCurrency);
    const digits = whole.replace(/,/g, '');
    if (digits.length > 18 || inputs.length >= 100) return;
    cents += BigInt(digits + fraction.padEnd(2, '0')) * (negative ? -1n : 1n);
    const value = digits + (fraction ? '.' + fraction : '');
    values.push(negative ? '(-' + value + ')' : value);
    inputs.push({ sourceId, quote });
  }
  if (inputs.length < 2) return;
  const total = (cents < 0n ? -cents : cents).toString().padStart(3, '0');
  const result = (cents < 0n ? '-' : '') + total.slice(0, -2) + (total.endsWith('00') ? '' : '.' + total.slice(-2));
  return { label: currency ? 'Total (' + currency + ')' : 'Total', equation: values.join(' + ') + ' = ' + result, inputs };
}

const normalize = (s: string) => s.replace(/\s+/g, ' ').trim();
function containsQuote(text: string, quote: string) {
  const full = normalize(text);
  const part = normalize(quote);
  if (!part) return false;
  for (let i = full.indexOf(part); i !== -1; i = full.indexOf(part, i + 1)) {
    // A substring like "12" inside "1200" cannot ground an operand.
    const before = full.slice(Math.max(0, i - 3), i);
    const after = full.slice(i + part.length, i + part.length + 2);
    if (/^\d/.test(part) && /(?:[\d+−-]|\d[.,]|[-−][$€£₹])$/.test(before)) continue;
    if (/\d$/.test(part) && /^(?:\d|[.,]\d)/.test(after)) continue;
    return true;
  }
  return false;
}

export function supportingQuote(source: SearchSource, quote: string) {
  return [source.subject, source.excerpt, source.sender, source.senderEmail, new Date(source.date).toISOString()]
    .some(text => containsQuote(text, quote));
}

export function groundedCalculation(plan: any, sources: SearchSource[], userTexts: string[]): Calculation | undefined {
  if (typeof plan?.formula !== 'string' || plan.formula.length > 200 || !Array.isArray(plan.inputs) ||
      !plan.inputs.length || plan.inputs.length > 16) return;
  const values: number[] = [];
  const inputs: Evidence[] = [];
  for (const item of plan.inputs) {
    if (!Number.isInteger(item?.source) || typeof item.quote !== 'string' || typeof item.value !== 'string') return;
    const quote = normalize(item.quote);
    if (!quote || quote.length > 600) return;
    const source = sources[item.source - 1];
    if (item.source === 0 ? !userTexts.some(t => containsQuote(t, quote)) : !source || !supportingQuote(source, quote)) return;
    // Match the complete number, including its sign, decimals and grouping.
    const numericTokens = quote.replace(/−/g, '-').replace(/([-+])\s*([$€£₹])\s*/g, '$2$1')
      .match(/[+-]?(?:\d[\d,]*\d|\d)(?:\.\d+)?/g) || [];
    const literal = item.value.replace(/,/g, '');
    if (!numericTokens.some(n => n.replace(/,/g, '') === literal)) return;
    const value = Number(literal);
    if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) return;
    values.push(value);
    inputs.push({ sourceId: source?.id ?? null, quote });
  }
  try {
    const used = new Set<string>();
    function lookup(token: string) {
      if (token === 'COUNT') return values.length;
      if (token === '1' || token === '100') return Number(token);
      const index = token.charCodeAt(0) - 65;
      if (!/^[A-P]$/.test(token) || index >= values.length) throw new Error('Unknown operand');
      used.add(token);
      return values[index];
    }
    const result = arithmetic(plan.formula, lookup);
    if (used.size !== values.length) return;
    const formula = plan.formula.replace(/[A-Z]+/g, (token: string) => String(lookup(token)));
    const label = typeof plan.label === 'string' && plan.label.trim() ? plan.label.trim().slice(0, 100) : 'Result';
    return { label, equation: formula + ' = ' + result, inputs };
  } catch { return; }
}
