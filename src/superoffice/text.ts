/**
 * Text written outside the company (an e-mail a customer sent into a request) reaches the AI as plain text only: no
 * markup, no hidden parts, no scripts or styles, and no more than a set length. What is left is still the sender's
 * words and is marked as such by the tool that returns it.
 */

/** Longest text kept of one message, in characters. */
export const MAX_MESSAGE_TEXT = 20_000;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  shy: '',
  zwnj: '',
  zwj: '',
  aelig: 'æ',
  AElig: 'Æ',
  oslash: 'ø',
  Oslash: 'Ø',
  aring: 'å',
  Aring: 'Å',
  auml: 'ä',
  Auml: 'Ä',
  ouml: 'ö',
  Ouml: 'Ö',
  uuml: 'ü',
  Uuml: 'Ü',
  eacute: 'é',
  Eacute: 'É',
  szlig: 'ß',
  euro: '€',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  laquo: '«',
  raquo: '»',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
};

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z]{2,8});/g, (whole, entity: string) => {
    if (entity.startsWith('#')) {
      const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return Object.hasOwn(NAMED_ENTITIES, entity) ? NAMED_ENTITIES[entity]! : whole;
  });
}

/** Elements whose content is never text for a reader. */
const DROPPED_ELEMENTS = /<(script|style|head|title|template|noscript|svg|object|iframe|xml)\b[\s\S]*?<\/\1\s*>/gi;
/**
 * An element hidden from the reader by its style or the hidden attribute: a common way to put instructions for an AI
 * into an e-mail. Removed with its content (the innermost such element whose end tag is found).
 */
const HIDDEN_ELEMENT =
  /<([a-z][a-z0-9]*)\b(?=[^>]*(?:\bhidden\b|style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![.\d])|opacity\s*:\s*0(?![.\d]))))[^>]*>[\s\S]*?<\/\1\s*>/gi;
/** Characters that change how text is shown without being text: zero-width and bidirectional controls. */
// eslint-disable-next-line no-misleading-character-class
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

/**
 * Plain text of an HTML (or plain) message: hidden parts, scripts, styles and comments removed, block ends as line
 * breaks, tags dropped, entities decoded, invisible and control characters removed, blank runs collapsed, and cut to
 * MAX_MESSAGE_TEXT characters (with a note when cut).
 */
export function messageText(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  let text = value.replace(/\r\n?/g, '\n');
  text = text.replace(/<!--[\s\S]*?-->/g, '');
  text = text.replace(DROPPED_ELEMENTS, '');
  // Hidden elements may nest; a few rounds reach the outer ones.
  for (let round = 0; round < 5; round += 1) {
    const next = text.replace(HIDDEN_ELEMENT, '');
    if (next === text) break;
    text = next;
  }
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/(p|div|li|tr|h[1-6]|blockquote|table|section|article)\s*>/gi, '\n');
  text = text.replace(/<li\b[^>]*>/gi, '- ');
  text = text.replace(/<[^>]*>/g, '');
  // A stray "<" that opened no tag is kept as text; anything left that looks like a tag start is removed.
  text = text.replace(/<[a-zA-Z/!?][^\n]*$/gm, '');
  text = decodeEntities(text);
  text = text.replace(INVISIBLE, '').replace(CONTROL, '');
  text = text
    .split('\n')
    .map(line => line.replace(/[ \t ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (text === '') return null;
  if (text.length > MAX_MESSAGE_TEXT) {
    return `${text.slice(0, MAX_MESSAGE_TEXT)}\n[cut: the message is longer; read the rest in SuperOffice]`;
  }
  return text;
}
