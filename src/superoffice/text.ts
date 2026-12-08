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

/** Elements whose content is never text for a reader; their content is skipped up to their end tag. */
const RAW_DROPPED = new Set(['script', 'style', 'textarea', 'xmp', 'noscript', 'noembed', 'noframes', 'title']);
/** Elements whose content is not text for a reader, dropped with everything inside them. */
const DROPPED = new Set(['head', 'template', 'svg', 'math', 'object', 'iframe', 'xml', 'select', 'button']);
/** Elements that never have content. */
const VOID = new Set('br img hr input meta link wbr area base col embed source track param'.split(' '));
/** Elements whose start or end is a line break in the text. */
const BLOCK = new Set('p div li tr h1 h2 h3 h4 h5 h6 blockquote table section article ul ol header footer pre dd dt hr'.split(' '));

/** Whether an inline style hides the element: display none, visibility hidden, or a font size or opacity of zero. */
export function styleHides(style: string): boolean {
  const css = style.toLowerCase().replace(/\s+/g, '');
  return (
    /(?:^|;)display:none(?:!important)?(?:;|$)/.test(css) ||
    /(?:^|;)visibility:(?:hidden|collapse)(?:!important)?(?:;|$)/.test(css) ||
    /(?:^|;)font-size:0(?:\.0+)?(?:px|pt|em|rem|%)?(?:!important)?(?:;|$)/.test(css) ||
    /(?:^|;)opacity:0(?:\.0+)?(?:!important)?(?:;|$)/.test(css)
  );
}

type Tag = { name: string; end: boolean; selfClosing: boolean; hidden: boolean; next: number };

/** Reads the tag starting at `<` at index `at`, or null when the `<` does not start a tag. */
function readTag(html: string, at: number): Tag | null {
  let i = at + 1;
  const end = html[i] === '/';
  if (end) i += 1;
  const nameMatch = /^[a-zA-Z][a-zA-Z0-9:-]*/.exec(html.slice(i, i + 64));
  if (!nameMatch) return null;
  const name = nameMatch[0].toLowerCase();
  i += nameMatch[0].length;
  let hidden = false;
  let selfClosing = false;
  while (i < html.length) {
    const c = html[i]!;
    if (c === '>') return { name, end, selfClosing, hidden, next: i + 1 };
    if (c === '/') {
      selfClosing = html[i + 1] === '>';
      i += 1;
      continue;
    }
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    // An attribute: a name, and optionally = and a quoted or unquoted value.
    const attrStart = i;
    while (i < html.length && !/[\s/>=]/.test(html[i]!)) i += 1;
    const attr = html.slice(attrStart, i).toLowerCase();
    if (i === attrStart) {
      i += 1;
      continue;
    }
    while (i < html.length && /\s/.test(html[i]!)) i += 1;
    let value = '';
    if (html[i] === '=') {
      i += 1;
      while (i < html.length && /\s/.test(html[i]!)) i += 1;
      const quote = html[i];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, i + 1);
        value = html.slice(i + 1, close === -1 ? html.length : close);
        i = close === -1 ? html.length : close + 1;
      } else {
        const valueStart = i;
        while (i < html.length && !/[\s>]/.test(html[i]!)) i += 1;
        value = html.slice(valueStart, i);
      }
    }
    if (attr === 'hidden' || (attr === 'style' && styleHides(value))) hidden = true;
  }
  // No closing ">": the rest is an unfinished tag, never text.
  return { name, end, selfClosing, hidden, next: html.length };
}

/**
 * The text a reader sees in HTML: a walk over the tags that keeps a stack of open elements. Everything inside a hidden
 * or dropped element is left out, however deeply nested, until that element's own end tag; an element that is never
 * closed hides the rest. Comments, declarations and unfinished tags are never text. Entities are not decoded here.
 */
function visibleText(html: string): string {
  const out: string[] = [];
  const stack: Array<{ name: string; hides: boolean }> = [];
  const lower = html.toLowerCase();
  let hiddenDepth = 0;
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    const textEnd = lt === -1 ? html.length : lt;
    if (textEnd > i && hiddenDepth === 0) out.push(html.slice(i, textEnd));
    if (lt === -1) break;
    i = lt;
    if (html.startsWith('<!--', i)) {
      const close = html.indexOf('-->', i + 4);
      i = close === -1 ? html.length : close + 3;
      continue;
    }
    if (html[i + 1] === '!' || html[i + 1] === '?') {
      const close = html.indexOf('>', i);
      i = close === -1 ? html.length : close + 1;
      continue;
    }
    const tag = readTag(html, i);
    if (!tag) {
      // A "<" that starts no tag is text.
      if (hiddenDepth === 0) out.push('<');
      i += 1;
      continue;
    }
    i = tag.next;
    if (tag.end) {
      const at = stack.map(entry => entry.name).lastIndexOf(tag.name);
      if (at !== -1) {
        for (const entry of stack.splice(at)) if (entry.hides) hiddenDepth -= 1;
      }
      if (hiddenDepth === 0 && BLOCK.has(tag.name)) out.push('\n');
      continue;
    }
    if (RAW_DROPPED.has(tag.name)) {
      // Raw content: skip to this element's end tag, whatever is inside.
      const close = lower.indexOf(`</${tag.name}`, i);
      if (close === -1) break;
      const gt = html.indexOf('>', close);
      i = gt === -1 ? html.length : gt + 1;
      continue;
    }
    if (hiddenDepth === 0) {
      if (tag.name === 'br') out.push('\n');
      else if (tag.name === 'li') out.push('\n- ');
      else if (BLOCK.has(tag.name)) out.push('\n');
    }
    if (VOID.has(tag.name) || tag.selfClosing) continue;
    const hides = tag.hidden || DROPPED.has(tag.name);
    stack.push({ name: tag.name, hides });
    if (hides) hiddenDepth += 1;
  }
  return out.join('');
}

/** Characters that change how text is shown without being text: zero-width and bidirectional controls. */
// eslint-disable-next-line no-misleading-character-class
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

/**
 * Plain text of an HTML (or plain) message: hidden parts, scripts, styles and comments removed, blocks as line
 * breaks, tags dropped, entities decoded, invisible and control characters removed, blank runs collapsed, and cut to
 * MAX_MESSAGE_TEXT characters (with a note when cut).
 */
export function messageText(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  let text = visibleText(value.replace(/\r\n?/g, '\n'));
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
