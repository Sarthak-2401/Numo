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
