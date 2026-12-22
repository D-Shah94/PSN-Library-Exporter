/**
 * Double-pass PII redaction & spreadsheet formula-injection protection.
 * Mirrors and hardens both PSNLX-8.6.0.user.js and build_spreadsheet.py redaction.
 */

const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const CARD_RE = /\(\s*\*{2,}\s*\d{2,4}\s*\)/g;
const ACCOUNT_LINE_RE = /(ACCOUNT\s*\|\s*)[^|]*/gi;

export function str(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' && Number.isNaN(v)) return '';
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return v.toISOString().slice(0, 10);
  }
  const t = String(v).trim();
  return /^(nan|nat|none|undefined|null)$/i.test(t) ? '' : t;
}

/**
 * Removes email addresses, masked card digits, and ACCOUNT identifier lines
 * from expanded PlayStation order detail text.
 */
export function redactPii(text: unknown): string {
  let t = str(text);
  if (!t) return '';
  t = t.replace(ACCOUNT_LINE_RE, '$1[removed] ');
  t = t.replace(EMAIL_RE, '[email]');
  t = t.replace(CARD_RE, '(****)');
  return t;
}

/**
 * Cleans expanded order DOM text inside the browser before storing it.
 * Keeps payment + item lines, drops ACCOUNT/email header lines and card digits.
 */
export function cleanOrderDetails(text: string): string {
  let lines = String(text || '')
    .split('\n')
    .map((x) => x.replace(/\u00a0/g, ' ').trim())
    .filter(Boolean);
  const idx = lines.findIndex((l) => /^payment method$/i.test(l));
  if (idx >= 0) lines = lines.slice(idx);
  return redactPii(lines.join(' | ')).slice(0, 3000);
}

/**
 * Neutralizes spreadsheet formula injection for untrusted text cells
 * when writing literal strings into CSV or Excel cells.
 */
export function safeCellText(text: string): string {
  if (!text) return text;
  if (/^[=+\-@\t\r]/.test(text)) return `'${text}`;
  return text;
}

/**
 * Escapes double quotes inside an Excel formula string literal.
 */
export function escapeFormulaString(value: string): string {
  return value.replace(/"/g, '""');
}
