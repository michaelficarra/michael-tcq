import { describe, it, expect } from 'vitest';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { toString as treeToString } from 'mdast-util-to-string';
import {
  cleanInlineMarkdown,
  cleanBlockMarkdown,
  validateInlineMarkdown,
  validateBlockMarkdown,
  sanitiseInlineMarkdown,
  sanitiseBlockMarkdown,
  stripUnsupportedMarkdown,
  extractPlainText,
  extractTextWithoutAsides,
  parseForDisplay,
  inlineToHast,
  blockToHast,
  plainTextOf,
  ALLOWED_HTML_TAGS,
  ALLOWED_BLOCK_HTML_TAGS,
  ALLOWED_URL_SCHEMES,
  AgendaAddPayloadSchema,
  AgendaEditPayloadSchema,
  AgendaSetProloguePayloadSchema,
  AgendaSetEpiloguePayloadSchema,
  AgendaSetSavedQueuePayloadSchema,
  QueueAddPayloadSchema,
  QueueEditPayloadSchema,
  QueueRestorePayloadSchema,
  SessionAddPayloadSchema,
  ConclusionEditPayloadSchema,
  NextAgendaItemPayloadSchema,
  MAX_MARKDOWN_DEPTH,
  MAX_MARKDOWN_FORMATTING,
  MAX_MARKDOWN_WORD_PUNCTUATION,
  MAX_PROLOGUE_EPILOGUE_LENGTH,
} from '@tcq/shared';

/**
 * The shared markdown module is consumed by both packages, but only the
 * server workspace runs vitest in this repo, so the unit tests live here.
 */

describe('validateInlineMarkdown', () => {
  describe('accepts every supported inline construct', () => {
    const cases: Array<[string, string]> = [
      ['plain text', 'just words'],
      ['bold (asterisk)', '**bold**'],
      ['bold (underscore)', '__bold__'],
      ['italic (asterisk)', '*italic*'],
      ['italic (underscore)', '_italic_'],
      ['strikethrough (GFM)', '~~strike~~'],
      ['inline code', '`code`'],
      ['markdown link with https', '[ok](https://example.com)'],
      ['markdown link with http', '[ok](http://example.com)'],
      ['markdown link with mailto', '[ok](mailto:a@example.com)'],
      ['markdown link with relative URL', '[ok](./page.html)'],
      ['autolink (GFM)', 'https://example.com'],
      ['mixed inline formatting', '**bold** and *italic* and `code` with [a link](https://x.example)'],
      ['empty input', ''],
    ];
    it.each(cases)('%s', (_label, input) => {
      expect(validateInlineMarkdown(input)).toEqual({ ok: true });
    });
  });

  describe('accepts every allow-listed HTML tag', () => {
    it.each(ALLOWED_HTML_TAGS.map((t) => [t]))('<%s>', (tag) => {
      const input = tag === 'a' ? `<a href="https://x.example">x</a>` : `<${tag}>x</${tag}>`;
      expect(validateInlineMarkdown(input)).toEqual({ ok: true });
    });
  });

  describe('rejects every block-level construct with a specific reason', () => {
    const cases: Array<[string, string, RegExp]> = [
      ['heading', '# heading', /Headings/],
      ['list (ordered)', '1. one\n2. two', /Lists/],
      ['list (unordered)', '- one\n- two', /Lists/],
      ['table (GFM)', '| a | b |\n|---|---|\n| 1 | 2 |', /Tables/],
      ['blockquote', '> quote', /Blockquotes/],
      ['thematic break', '---', /Horizontal rules/],
      ['fenced code block', '```\ncode\n```', /Code blocks/],
      ['indented code block', '    code', /Code blocks/],
      ['multiple paragraphs', 'first\n\nsecond', /Multiple paragraphs/],
      ['image (markdown)', '![alt](x.png)', /Images/],
    ];
    it.each(cases)('%s', (_label, input, expected) => {
      const r = validateInlineMarkdown(input);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toMatch(expected);
    });
  });

  describe('rejects disallowed HTML tags', () => {
    const cases = [
      ['script', '<script>alert(1)</script>'],
      ['iframe', '<iframe src="x"></iframe>'],
      ['style', '<style>body{}</style>'],
      ['div', '<div>x</div>'],
      ['img', '<img src="x" />'],
    ];
    it.each(cases)('rejects <%s>', (tag, input) => {
      const r = validateInlineMarkdown(input);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toMatch(new RegExp(`<${tag}>`));
    });
  });

  describe('rejects disallowed HTML attributes', () => {
    const cases: Array<[string, string, RegExp]> = [
      ['onclick handler', '<a href="https://x.example" onclick="x">x</a>', /onclick/i],
      ['style attribute', '<b style="color: red">x</b>', /style/],
      ['class attribute', '<b class="big">x</b>', /class/i],
      ['target on link', '<a href="https://x.example" target="_blank">x</a>', /target/],
    ];
    it.each(cases)('%s', (_label, input, expected) => {
      const r = validateInlineMarkdown(input);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toMatch(expected);
    });
  });

  describe('rejects disallowed URL schemes', () => {
    const cases = [
      ['javascript: in markdown link', '[click](javascript:alert(1))'],
      ['data: in markdown link', '[click](data:text/html,<script>1</script>)'],
      ['javascript: in <a href>', '<a href="javascript:alert(1)">x</a>'],
      ['JAVASCRIPT: case-insensitive', '<a href="JAVASCRIPT:alert(1)">x</a>'],
      ['file: scheme', '<a href="file:///etc/passwd">x</a>'],
      // Browsers ignore tabs and line breaks anywhere in a URL, and control
      // characters before it.
      ['a tab within the scheme of a markdown link', '[click](<java\tscript:alert(1)>)'],
      ['an escaped tab within the scheme of a markdown link', '[click](java&#9;script:alert(1))'],
      ['a tab within the scheme in <a href>', '<a href="java\tscript:alert(1)">x</a>'],
      ['an escaped line break within the scheme in <a href>', '<a href="java&#10;script:alert(1)">x</a>'],
      ['a control character before the scheme', '<a href="&#1;javascript:alert(1)">x</a>'],
    ];
    it.each(cases)('%s', (_label, input) => {
      const r = validateInlineMarkdown(input);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toContain(ALLOWED_URL_SCHEMES.join(', '));
    });
  });

  it.each(['https://x.example/a?b=c#d', 'HTTP://x.example', 'mailto:a@x.example', '/help', '#part', '?tab=queue'])(
    'accepts a link to %s',
    (url) => {
      expect(validateInlineMarkdown(`[link](${url})`)).toEqual({ ok: true });
      expect(validateInlineMarkdown(`<a href="${url}">link</a>`)).toEqual({ ok: true });
    },
  );
});

describe('stripUnsupportedMarkdown', () => {
  it('preserves a plain inline document verbatim', () => {
    const input = '**bold** and *italic*';
    expect(stripUnsupportedMarkdown(input)).toBe(input);
  });

  it('flattens a heading to its text content', () => {
    expect(stripUnsupportedMarkdown('A heading\n=========')).toBe('A heading');
  });

  it('flattens a list to a single line of text', () => {
    expect(stripUnsupportedMarkdown('- one\n- two\n- three')).toContain('one');
  });

  it('escapes a disallowed HTML tag as literal text so it appears as written', () => {
    // mdast emits `<script>` `x` `</script>` as separate inline tokens.
    // The opening/closing tags are escaped to text — the inner `x`
    // survives. The result re-parses as text, never as an html node.
    const out = stripUnsupportedMarkdown('hi <script>x</script>');
    // Stringify escapes `<` with a leading backslash, so the raw
    // unescaped `<script>` (as a regex match without backslash) must
    // not appear adjacent in the output.
    expect(out).not.toMatch(/(^|[^\\])<script>/);
    expect(out).toContain('<script>');
    expect(out).toContain('</script>');
    expect(out).toContain('hi');
    expect(out).toContain('x');
  });

  it('keeps an allow-listed HTML tag', () => {
    const out = stripUnsupportedMarkdown('hi <sub>2</sub>');
    expect(out).toContain('<sub>');
    expect(out).toContain('</sub>');
  });

  it('escapes a link with a disallowed URL scheme as literal source', () => {
    const out = stripUnsupportedMarkdown('[ok](javascript:alert(1))');
    // The whole link source survives as visible text — the dangerous
    // URL is no longer silently hidden behind the link text.
    expect(out).toContain('javascript:alert(1)');
    expect(out).toContain('ok');
  });

  it('escapes a markdown image as literal source so the original `![alt](url)` survives', () => {
    const out = stripUnsupportedMarkdown('![alt](x.png)');
    expect(out).toContain('alt');
    expect(out).toContain('x.png');
  });

  it('escapes the closing tag of a disallowed inline element so both angle-bracket pairs appear', () => {
    // Bug: mdast emits inline `<unknown>` and `</unknown>` as separate
    // html nodes. The closing tag would otherwise pass `checkHtml`
    // (parse5 drops stray ends, so the for-loop sees nothing) and
    // survive into the render pipeline, where parse5 drops it a second
    // time — so the closing angle brackets vanish from the rendered DOM.
    const out = stripUnsupportedMarkdown('hello <unknown>x</unknown> world');
    expect(out).toMatch(/\\<unknown>/);
    expect(out).toMatch(/\\<\/unknown>/);
    expect(out).toContain('x');
  });

  it('escapes the closing tag when the matching opener was escaped for a disallowed attribute', () => {
    // Even though `u` is on the inline allowlist, the opener fails the
    // attribute check. With pairing, the orphan `</u>` is also escaped so
    // the closing angle brackets show up rather than being dropped at
    // render time as a stray end tag.
    const out = stripUnsupportedMarkdown('<u onclick="x">foo</u>');
    expect(out).toMatch(/\\<u onclick="x">/);
    expect(out).toMatch(/\\<\/u>/);
  });
});

describe('sanitiseInlineMarkdown — HTML closing-tag pairing', () => {
  it('escapes the closing tag of a disallowed inline element so it appears as written', () => {
    const out = sanitiseInlineMarkdown('hello <unknown>x</unknown> world');
    expect(out).toMatch(/\\<unknown>/);
    expect(out).toMatch(/\\<\/unknown>/);
    expect(out).toContain('hello');
    expect(out).toContain('x');
    expect(out).toContain('world');
  });

  it('escapes the closing tag when the matching opener was escaped for a disallowed attribute', () => {
    const out = sanitiseInlineMarkdown('<u onclick="x">foo</u>');
    expect(out).toMatch(/\\<u onclick="x">/);
    expect(out).toMatch(/\\<\/u>/);
    expect(out).toContain('foo');
  });

  it('escapes a standalone orphan close tag', () => {
    const out = sanitiseInlineMarkdown('hi </orphan> there');
    expect(out).toMatch(/\\<\/orphan>/);
  });

  it('preserves an allowed open/close pair raw (no escape)', () => {
    const out = sanitiseInlineMarkdown('hi <b>foo</b> there');
    // Raw, unescaped — re-renders as a real <b> element.
    expect(out).toMatch(/(?<!\\)<b>/);
    expect(out).toMatch(/(?<!\\)<\/b>/);
  });

  it('escapes the first pair and preserves the second in a mixed run', () => {
    const out = sanitiseInlineMarkdown('<u onclick="x">a</u> <b>b</b>');
    expect(out).toMatch(/\\<u onclick="x">/);
    expect(out).toMatch(/\\<\/u>/);
    expect(out).toMatch(/(?<!\\)<b>/);
    expect(out).toMatch(/(?<!\\)<\/b>/);
  });
});

describe('sanitiseBlockMarkdown — HTML closing-tag pairing', () => {
  it('escapes a disallowed inline tag pair within a block paragraph', () => {
    const out = sanitiseBlockMarkdown('hello <unknown>x</unknown> world');
    expect(out).toMatch(/\\<unknown>/);
    expect(out).toMatch(/\\<\/unknown>/);
  });

  it('walks past optional-end-tag elements when pairing (`<ul><li>foo<li>bar</ul>`)', () => {
    // `<li>` has an optional end tag in HTML — without walk-down pairing,
    // the unclosed `<li>` would sit on the stack and the `</ul>` would
    // fail to find its match and get escaped. The walk-down approach
    // looks deeper in the stack so the legitimate `</ul>` survives.
    const out = sanitiseBlockMarkdown('Some text <ul><li>foo<li>bar</ul> after.');
    expect(out).toMatch(/(?<!\\)<ul>/);
    expect(out).toMatch(/(?<!\\)<li>/);
    expect(out).toMatch(/(?<!\\)<\/ul>/);
    expect(out).toContain('foo');
    expect(out).toContain('bar');
  });

  // Markdown takes tags on neighbouring lines as a single block of HTML, so the
  // element that a later block closes can be any of several in this one.
  it.each([
    ['on the line before another element', '<details>\n<summary>more</summary>\n\n**hidden**\n\n</details>\n\nafter'],
    ['on the same line as another element', '<details><summary>more</summary>\n\n**hidden**\n\n</details>\n\nafter'],
    ['within another that is also left open', '<blockquote><details>\n\nhidden\n\n</details>\n\n</blockquote>'],
  ])('keeps the closing tag of an element opened %s', (_label, source) => {
    expect(sanitiseBlockMarkdown(source)).toBe(source);
  });

  it('escapes a closing tag whose element the same block of HTML has already closed', () => {
    expect(sanitiseBlockMarkdown('<details>\n<summary>more</summary></details>\n\n</details>')).toBe(
      '<details>\n<summary>more</summary></details>\n\n\\</details>',
    );
  });
});

describe('sanitiseBlockMarkdown — disallowed HTML in a block of its own', () => {
  it.each([
    ['a comment', '<!-- c -->', '\\<!-- c -->'],
    ['a disallowed element', '<div>x</div>', '\\<div>x\\</div>'],
    ['an element with a disallowed attribute', '<p onclick="x">y</p>', '\\<p onclick="x">y\\</p>'],
    ['a closing tag without its opening tag', '</details>', '\\</details>'],
  ])('escapes only %s, keeping the blocks around it apart', (_label, html, escaped) => {
    const around = (block: string) => `# heading\n\nfirst\n\n${block}\n\nlast\n\n- one\n- two`;
    const stored = around(escaped);
    expect(sanitiseBlockMarkdown(around(html))).toBe(stored);
    expect(validateBlockMarkdown(stored)).toEqual({ ok: true });
    // Saving the field again, unedited, changes nothing.
    expect(sanitiseBlockMarkdown(stored)).toBe(stored);
  });

  it('keeps 2 of them in a row apart', () => {
    expect(sanitiseBlockMarkdown('<!-- a -->\n\n<!-- b -->')).toBe('\\<!-- a -->\n\n\\<!-- b -->');
  });
});

describe('sanitiseInlineMarkdown — keeps the author’s text as typed', () => {
  // Re-serialising the parsed tree would backslash-escape markdown-significant
  // characters in plain text and renormalise emphasis delimiters, which an
  // edit form, Copy queue, and the log export would all show as `\` escapes
  // the author never typed. (Block fields are re-serialised regardless; see
  // the sparse-table cost tests below.)
  const untouchedInline: Array<[string, string]> = [
    ['an underscore between words', 'array.prototype.flat_map'],
    ['square brackets that are not a link', 'see a[0] and a[1]'],
    ['a tilde', 'cost ~50% more'],
    ['underscore emphasis, not rewritten to asterisks', '_italic_'],
    ['a bracketed IANA time zone', 'Day 1 2026-12-08T10:00[America/New_York]'],
    ['allowed formatting beside bare punctuation', '**bold** then a_b and [x](https://example.com)'],
  ];
  it.each(untouchedInline)('keeps %s', (_label, input) => {
    expect(sanitiseInlineMarkdown(input)).toBe(input);
  });

  // Only what must be neutralised is rewritten, so the same text is stored
  // the same way whatever else the value holds.
  it.each([
    ['a disallowed tag pair', 'a_b <script>x</script>', 'a_b \\<script>x\\</script>'],
    ['a tag with a disallowed attribute', 'x_y <u onclick="x">a</u> <b>b</b>', 'x_y \\<u onclick="x">a\\</u> <b>b</b>'],
    ['a link with a disallowed scheme', 'a[0]: [go](javascript:alert(1))', 'a[0]: \\[go]\\(javascript:alert(1))'],
    ['an autolink with a disallowed scheme', 'a_b <javascript:alert(1)>', 'a_b \\<javascript:alert(1)>'],
    ['an image', 'a_b ![alt](x.png)', 'a_b !\\[alt]\\(x.png)'],
  ])('escapes only %s, keeping the text around it as typed', (_label, input, stored) => {
    expect(sanitiseInlineMarkdown(input)).toBe(stored);
    expect(validateInlineMarkdown(stored)).toEqual({ ok: true });
  });

  it('marks out a link that would otherwise take in the tag escaped straight after it', () => {
    // As typed, the link ends where the tag starts. Once the tag is escaped, only the brackets end it there.
    const stored = '<http://example.com>\\<script>';
    expect(sanitiseInlineMarkdown('http://example.com<script>')).toBe(stored);
    expect(validateInlineMarkdown(stored)).toEqual({ ok: true });
  });
});

// These do both steps while parsing less, so must come to the same result.
describe('cleaning a field', () => {
  const sources = [
    'plain text',
    '# of attendees',
    '![a](b) and <script>alert(1)</script>',
    '1. [a](javascript:b) *c*',
    '<b>a</b> </i> <u onclick="a">b</u>',
    '- a\n- b',
    '| a | b |\n| - | - |\n| ![a](b) |',
    '<b>'.repeat(200),
    '>'.repeat(200),
    '[a] '.repeat(800),
  ];

  it.each([
    ['inline', cleanInlineMarkdown, sanitiseInlineMarkdown, validateInlineMarkdown],
    ['block', cleanBlockMarkdown, sanitiseBlockMarkdown, validateBlockMarkdown],
  ])('gives what sanitising and then validating it would: %s', (_, clean, sanitise, validate) => {
    for (const source of sources) {
      const value = sanitise(source);
      const result = validate(value);
      expect(clean(source)).toEqual(result.ok ? { ok: true, value } : result);
    }
  });
});

describe('Zod schema integration', () => {
  it('AgendaAddPayloadSchema accepts inline markdown in `name`', () => {
    const r = AgendaAddPayloadSchema.safeParse({
      name: '**Temporal** for [Stage 4](https://github.com/tc39/proposal-temporal)',
      presenters: [{ handle: 'alice' }],
    });
    expect(r.success).toBe(true);
  });

  it('AgendaAddPayloadSchema rejects a heading in `name` with the validator reason', () => {
    const r = AgendaAddPayloadSchema.safeParse({
      name: 'A heading\n=========',
      presenters: [{ handle: 'alice' }],
    });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues[0].message).toMatch(/Headings/);
      // The label prefix from `markdownString('Agenda item name')` is included.
      expect(r.error.issues[0].message).toMatch(/Agenda item name/);
    }
  });

  it('AgendaAddPayloadSchema sanitises a javascript: link through to literal source', () => {
    // Bad-URL links are now escaped at the write boundary rather than
    // rejected — the dangerous URL becomes visible text in the stored
    // value, which is much more informative than a save failure.
    const r = AgendaAddPayloadSchema.safeParse({
      name: '[click](javascript:alert(1))',
      presenters: [{ handle: 'alice' }],
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.name).toContain('javascript:alert(1)');
      expect(r.data.name).toContain('click');
    }
  });

  it('SessionAddPayloadSchema stores a name with bare punctuation verbatim', () => {
    // Regression for a session named with a bracketed time zone: the stored
    // value must not gain `\[` / `\_` escapes that then surface in the Edit form.
    const name = 'Day 1 2026-12-08T10:00[America/New_York]';
    const r = SessionAddPayloadSchema.safeParse({ name, capacity: 60 });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.name).toBe(name);
  });

  it('QueueAddPayloadSchema stores a topic with bare punctuation verbatim', () => {
    const topic = 'approved for stage_2; see a[1] and _notes_';
    const r = QueueAddPayloadSchema.safeParse({ type: 'topic', topic });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.topic).toBe(topic);
  });

  it('AgendaEditPayloadSchema (optional name) rejects a heading when provided', () => {
    const r = AgendaEditPayloadSchema.safeParse({ id: 'x', name: 'A heading\n=========' });
    expect(r.success).toBe(false);
  });

  it('QueueAddPayloadSchema accepts a topic that starts like a heading, as text', () => {
    const r = QueueAddPayloadSchema.safeParse({ type: 'topic', topic: '# of attendees' });
    expect(r.success).toBe(true);
    if (r.success) expect(extractPlainText(r.data.topic!)).toBe('# of attendees');
  });

  it('AgendaEditPayloadSchema (optional name) accepts an omitted name', () => {
    const r = AgendaEditPayloadSchema.safeParse({ id: 'x' });
    expect(r.success).toBe(true);
  });

  it('AgendaEditPayloadSchema rejects a list in `name`', () => {
    const r = AgendaEditPayloadSchema.safeParse({ id: 'x', name: '- one\n- two' });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0].message).toMatch(/Lists/);
  });

  // The text of a queue has an entry on each line, so a topic of 2 lines would
  // be read back as 2 entries.
  describe('a queue entry’s topic is 1 line of text', () => {
    const LINE_BREAKS = ['\n', '\r\n', '\r', '\n\n', '\u2028', '\u2029'];
    it.each<[name: string, send: (topic: string) => string | undefined]>([
      ['added', (topic) => QueueAddPayloadSchema.parse({ type: 'topic', topic }).topic],
      ['edited', (topic) => QueueEditPayloadSchema.parse({ id: 'x', topic }).topic],
      [
        'restored',
        (topic) => QueueRestorePayloadSchema.parse({ entries: [{ type: 'topic', topic }] }).entries[0].topic,
      ],
      [
        'saved with an agenda item',
        (topic) =>
          AgendaSetSavedQueuePayloadSchema.parse({ id: 'x', entries: [{ type: 'topic', topic }] }).entries[0].topic,
      ],
    ])('when it is %s', (_name, send) => {
      for (const lineBreak of LINE_BREAKS) expect(send(`One${lineBreak}two${lineBreak}`)).toBe('One two');
      expect(extractPlainText(send('- one\n- two')!)).toBe('- one - two');
    });
  });

  it('NextAgendaItemPayloadSchema accepts an empty conclusion (used to clear)', () => {
    const r = NextAgendaItemPayloadSchema.safeParse({ currentAgendaItemId: 'x', conclusion: '' });
    expect(r.success).toBe(true);
  });

  it('ConclusionEditPayloadSchema takes an empty conclusion, to remove it, but not a missing one', () => {
    const ids = { finishedId: 'x', latestId: 'x' };
    expect(ConclusionEditPayloadSchema.safeParse({ ...ids, conclusion: ' ' }).data?.conclusion).toBe('');
    expect(ConclusionEditPayloadSchema.safeParse(ids).success).toBe(false);
  });

  it('NextAgendaItemPayloadSchema sanitises a disallowed-HTML conclusion through to literal text', () => {
    const r = NextAgendaItemPayloadSchema.safeParse({
      currentAgendaItemId: 'x',
      conclusion: '<script>x</script>',
    });
    expect(r.success).toBe(true);
    if (r.success) {
      // The script tag survives as visible source rather than being
      // rejected — and the stored value re-parses to text, so the
      // renderer never produces an actual <script> element.
      expect(r.data.conclusion).toContain('<script>');
      expect(r.data.conclusion).toContain('</script>');
    }
  });
});

describe('sanitiseInlineMarkdown — a single line that markdown would read as a block', () => {
  // An inline field can't show a heading, list, or quote, so a line that starts
  // like one is the text its author typed: "# of attendees" counts attendees,
  // and "2026. A year in review" is no list.
  it.each([
    '# of attendees',
    '## agenda',
    '- 1 is lonely',
    '* an action item',
    '+ item',
    '1. introductions',
    '2) second',
    '2026. A year in review',
    '> redirect stderr',
    '>>>a',
    '---',
    '* * *',
    '___',
    '```js',
    '~~~',
    '#',
    '-',
    '1.',
    '- [ ] task',
    '[ref]: https://example.com',
    '[^1]: see note',
  ])('keeps %j as the text it is', (typed) => {
    const stored = sanitiseInlineMarkdown(typed);
    expect(validateInlineMarkdown(stored)).toEqual({ ok: true });
    expect(treeToString(inlineToHast(parseForDisplay(stored)))).toBe(typed);
    expect(extractPlainText(stored)).toBe(typed);
    // An imported agenda's names can be stored without having been sanitised.
    expect(treeToString(inlineToHast(parseForDisplay(typed)))).toBe(typed);
    expect(extractPlainText(typed)).toBe(typed);
    expect(extractPlainText(stripUnsupportedMarkdown(typed))).toBe(typed);
    expect(extractTextWithoutAsides(typed)).toBe(typed);
  });

  it('escapes only the marker, keeping the formatting after it', () => {
    expect(sanitiseInlineMarkdown('# of **attendees**')).toBe('\\# of **attendees**');
    expect(sanitiseInlineMarkdown('1. introductions')).toBe('1\\. introductions');
  });

  // Over several lines, the same markers make a structure the field can't show.
  it.each([
    ['a list', '- one\n- two', 'Lists are not supported.'],
    ['a setext heading', 'A heading\n=========', 'Headings are not supported.'],
    ['a quote of 2 paragraphs', '> one\n>\n> two', 'Blockquotes are not supported.'],
    ['a table', '| a | b |\n|---|---|', 'Tables are not supported.'],
  ])('still refuses %s', (_label, typed, reason) => {
    expect(validateInlineMarkdown(sanitiseInlineMarkdown(typed))).toEqual({ ok: false, reason });
  });
});

describe('validateBlockMarkdown', () => {
  // Each names what its author wrote, in words that they would know it by.
  const referenceLinks =
    'Reference links are not supported. Write each link’s address beside its text, as in [text](https://example.com).';
  it.each([
    ['a link definition', '[docs]: https://example.com\n\nSee the [docs].', referenceLinks],
    ['a link that refers to one', 'See the [docs].\n\n[docs]: https://example.com', referenceLinks],
    ['an image that refers to one', '![logo]\n\n[logo]: https://example.com/logo.png', 'Images are not supported.'],
    ['a footnote', '[^1]: See the notes.\n\nAgreed.[^1]', 'Footnotes are not supported.'],
    ['a reference to a footnote', 'Agreed.[^1]\n\n[^1]: See the notes.', 'Footnotes are not supported.'],
  ])('refuses %s, saying so', (_, input, reason) => {
    expect(validateBlockMarkdown(input)).toEqual({ ok: false, reason });
    expect(cleanBlockMarkdown(input)).toEqual({ ok: false, reason });
  });

  describe('accepts every supported block construct', () => {
    const cases: Array<[string, string]> = [
      ['empty input', ''],
      ['single paragraph', 'hello world'],
      ['multiple paragraphs', 'first paragraph\n\nsecond paragraph'],
      ['heading h1', '# h1'],
      ['heading h6', '###### h6'],
      ['unordered list', '- a\n- b\n- c'],
      ['ordered list', '1. a\n2. b'],
      ['nested list', '- outer\n  - inner'],
      ['thematic break', '---'],
      ['blockquote', '> a quote'],
      ['fenced code block (no lang)', '```\nx = 1\n```'],
      ['fenced code block (with lang)', '```js\nconst x = 1;\n```'],
      ['GFM table', '| a | b |\n|---|---|\n| 1 | 2 |'],
      ['inline subset inside paragraph', 'a **bold** and *italic* and [link](https://x.example)'],
      ['inline subset inside heading', '# bold **inside** heading'],
      ['inline subset inside list item', '- a [link](https://x.example) here'],
      ['<details>/<summary>', '<details><summary>more</summary>hidden content</details>'],
      ['<br>', 'line one<br>line two'],
      ['<hr>', '<hr>'],
      ['raw <h2>', '<h2>via raw HTML</h2>'],
      ['raw <ul>/<li>', '<ul><li>one</li><li>two</li></ul>'],
    ];
    it.each(cases)('%s', (_label, input) => {
      expect(validateBlockMarkdown(input)).toEqual({ ok: true });
    });
  });

  describe('accepts every block-allowlisted HTML tag', () => {
    // Limited to elements where a bare `<tag></tag>` construct is sensible
    // to validate; nested structural tags (thead, tbody, tr) are exercised
    // via the GFM-table case above.
    const standalone = ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'details', 'summary', 'hr', 'br'];
    it.each(standalone.map((t) => [t]))('<%s>', (tag) => {
      const input = tag === 'br' || tag === 'hr' ? `<${tag}>` : `<${tag}>x</${tag}>`;
      expect(validateBlockMarkdown(input)).toEqual({ ok: true });
    });
    it('exhaustive block allowlist names match BLOCK_HTML_TAGS', () => {
      // Sanity: every newly-added block tag is on the allowlist.
      for (const t of [
        'p',
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
        'ul',
        'ol',
        'li',
        'hr',
        'blockquote',
        'pre',
        'table',
        'thead',
        'tbody',
        'tr',
        'th',
        'td',
        'details',
        'summary',
      ]) {
        expect(ALLOWED_BLOCK_HTML_TAGS).toContain(t);
      }
    });
  });

  describe('rejects still-disallowed constructs', () => {
    const cases: Array<[string, string, RegExp]> = [
      ['image (markdown)', '![alt](https://x.example/img.png)', /Images/],
      ['raw <img>', '<img src="x">', /<img>/],
      ['<script>', '<script>alert(1)</script>', /<script>/],
      ['<iframe>', '<iframe src="x"></iframe>', /<iframe>/],
      ['<style>', '<style>body{}</style>', /<style>/],
      ['<div>', '<div>x</div>', /<div>/],
      ['<form>', '<form></form>', /<form>/],
      ['javascript: in link', '[click](javascript:alert(1))', new RegExp(ALLOWED_URL_SCHEMES.join(', '))],
      ['data: in link', '[click](data:text/html,xx)', new RegExp(ALLOWED_URL_SCHEMES.join(', '))],
      ['onclick handler', '<a href="https://x.example" onclick="x">x</a>', /onclick/i],
      ['style attribute', '<p style="color: red">x</p>', /style/],
      ['class attribute', '<h1 class="big">x</h1>', /class/i],
      // Markdown takes a whole block of HTML as 1 piece, nested elements and all.
      ['onclick handler on a nested element', '<p><b onclick="x">x</b></p>', /onclick/i],
      [
        'onclick handler on a deeply nested element',
        '<details><summary><b><i onclick="x">x</i></b></summary></details>',
        /onclick/i,
      ],
      ['nested disallowed element', '<p><b><button>x</button></b></p>', /<button>/],
      ['javascript: in a nested link', '<p><a href="javascript:alert(1)">x</a></p>', /<a href> must use/],
      ['nested comment', '<p>x<!-- hidden --></p>', /comment/],
    ];
    it.each(cases)('%s', (_label, input, expected) => {
      const r = validateBlockMarkdown(input);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toMatch(expected);
    });
  });
});

describe('blockToHast', () => {
  const draw = (source: string) => blockToHast(parseForDisplay(source, true));
  /** The names of the elements at the top of what is drawn. */
  const blocks = (source: string) =>
    draw(source).children.flatMap((node) => (node.type === 'element' ? [node.tagName] : []));

  it('keeps paragraphs, headings, lists, and blockquotes', () => {
    expect(blocks('# heading\n\nfirst\n\nsecond\n\n- one\n- two\n\n> a quote')).toEqual([
      'h1',
      'p',
      'p',
      'ul',
      'blockquote',
    ]);
  });

  it.each([
    ['a markdown image', 'one ![alt](x.png) two'],
    ['a disallowed tag', 'one <img src="x"> two'],
    ['a pair of disallowed tags', 'one <unknown>x</unknown> two'],
    ['a link with a disallowed URL scheme', 'one [ok](javascript:alert) two'],
  ])('shows %s as written, within its paragraph', (_, source) => {
    expect(draw(source).children).toMatchObject([{ tagName: 'p', children: [{ type: 'text', value: source }] }]);
  });
});

describe('parseForDisplay', () => {
  it('reads a single line as a block only for a block field', () => {
    const source = '# Welcome';
    expect(inlineToHast(parseForDisplay(source)).children).toMatchObject([{ tagName: 'p' }]);
    expect(plainTextOf(parseForDisplay(source))).toBe(source);
    expect(blockToHast(parseForDisplay(source, true)).children).toMatchObject([{ tagName: 'h1' }]);
  });

  // The client keeps each parse to draw it again elsewhere.
  it('gives a tree that drawing it, or taking its text, leaves as it was', () => {
    const source = '# One ![alt](x.png)\n\n- <img src="x"> **two** [three](javascript:alert) [four](url)\n\n<b>five';
    const parsed = parseForDisplay(source);
    inlineToHast(parsed);
    blockToHast(parsed);
    plainTextOf(parsed, { mapText: (text) => text.toUpperCase(), mapLink: (url) => url });
    expect(parsed).toEqual(parseForDisplay(source));
  });
});

describe('Prologue / epilogue schema integration', () => {
  it('AgendaSetProloguePayloadSchema accepts block markdown', () => {
    const r = AgendaSetProloguePayloadSchema.safeParse({
      prologue: '# welcome\n\n- agenda link: <https://example.com>',
    });
    expect(r.success).toBe(true);
  });

  it('AgendaSetProloguePayloadSchema accepts empty string (clears the value)', () => {
    const r = AgendaSetProloguePayloadSchema.safeParse({ prologue: '' });
    expect(r.success).toBe(true);
  });

  it('AgendaSetProloguePayloadSchema accepts an omitted prologue field', () => {
    const r = AgendaSetProloguePayloadSchema.safeParse({});
    expect(r.success).toBe(true);
  });

  it('AgendaSetProloguePayloadSchema sanitises an image to literal source', () => {
    const r = AgendaSetProloguePayloadSchema.safeParse({
      prologue: '![alt](https://x.example/img.png)',
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.prologue).toContain('alt');
      expect(r.data.prologue).toContain('x.example/img.png');
    }
  });

  it('AgendaSetEpiloguePayloadSchema sanitises a <script> tag to literal text', () => {
    const r = AgendaSetEpiloguePayloadSchema.safeParse({
      epilogue: '<script>alert(1)</script>',
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.epilogue).toContain('<script>');
      expect(r.data.epilogue).toContain('</script>');
    }
  });
});

describe('nesting limit', () => {
  // Everything that walks a parsed document recurses, so before there was a
  // limit, each of these exhausted the stack within the length limits.
  const tooDeep: Array<[string, string]> = [
    ['blockquotes', '>'.repeat(5000) + 'a'],
    ['lists', '1. '.repeat(1500) + 'a'],
    ['lists on lines of their own', Array.from({ length: 60 }, (_, i) => `${' '.repeat(2 * i)}- a`).join('\n')],
    ['lists within blockquotes', '> - '.repeat(1500) + 'a'],
    ['emphasis', '*a '.repeat(700) + 'a' + ' a*'.repeat(700)],
    ['bold text', '*'.repeat(700) + 'a' + '*'.repeat(700)],
    ['footnotes', '[^a]: '.repeat(700) + 'a'],
    ['raw HTML elements', '<ul><li>'.repeat(700)],
    ['raw HTML templates', '<details>' + '<template>'.repeat(900)],
  ];

  it.each(tooDeep)('refuses %s nested too deeply, with a specific reason', (_, source) => {
    const inline = validateInlineMarkdown(sanitiseInlineMarkdown(source));
    const block = validateBlockMarkdown(sanitiseBlockMarkdown(source));
    for (const result of [inline, block]) {
      expect(result).toEqual({ ok: false, reason: expect.stringContaining(`${MAX_MARKDOWN_DEPTH} levels`) });
    }
  });

  it.each(tooDeep)('shows stored %s nested too deeply as written', (_, source) => {
    const asWritten = source.replace(/\s+/g, ' ');
    const drawn = (tree: ReturnType<typeof inlineToHast>) => treeToString(tree).replace(/\s+/g, ' ');
    expect(drawn(inlineToHast(parseForDisplay(source)))).toBe(asWritten);
    expect(drawn(blockToHast(parseForDisplay(source, true)))).toBe(asWritten);
    expect(extractPlainText(source)).toBe(asWritten);
    // Stripped, it is source again, so what matters is the text that comes out
    // of that, not how the text was escaped.
    expect(extractPlainText(stripUnsupportedMarkdown(source))).toBe(asWritten);
  });

  it('accepts nesting up to the limit', () => {
    // A paragraph and its text are the 2 levels inside the innermost quote.
    const quoted = (depth: number) => '> '.repeat(depth - 2) + 'a';
    const atLimit = quoted(MAX_MARKDOWN_DEPTH);
    expect(sanitiseBlockMarkdown(atLimit)).toBe(atLimit);
    expect(validateBlockMarkdown(atLimit)).toEqual({ ok: true });
    expect(validateBlockMarkdown(quoted(MAX_MARKDOWN_DEPTH + 1)).ok).toBe(false);
  });

  // Each tag is a node of its own beside the others in the parsed source, and
  // only the rendered document is nested.
  it('refuses inline HTML that nests too deeply once rendered', () => {
    const nested = (depth: number) => `${'<b>'.repeat(depth)}a${'</b>'.repeat(depth)}`;
    const unclosed = '<i>'.repeat(1000);
    const tooDeep = { ok: false, reason: expect.stringContaining(`${MAX_MARKDOWN_DEPTH} levels`) };
    for (const source of [nested(MAX_MARKDOWN_DEPTH), unclosed, `> ${unclosed}`]) {
      expect(validateInlineMarkdown(sanitiseInlineMarkdown(source)).ok).toBe(false);
      expect(validateBlockMarkdown(sanitiseBlockMarkdown(source))).toEqual(tooDeep);
    }
    // A paragraph and its text are 2 more levels.
    expect(validateInlineMarkdown(nested(MAX_MARKDOWN_DEPTH - 2))).toEqual({ ok: true });
    // Tags that close before the next opens don't nest, however many there are.
    expect(validateInlineMarkdown('<b>a</b> '.repeat(400))).toEqual({ ok: true });
  });

  it('renders stored inline HTML that nests too deeply as written', () => {
    const source = '<b>'.repeat(1200) + 'a';
    expect(treeToString(inlineToHast(parseForDisplay(source)))).toBe(source);
    expect(treeToString(blockToHast(parseForDisplay(source, true)))).toBe(source);
  });

  it('keeps long raw HTML that nests within the limit', () => {
    const list = `<ul>${'<li>a</li>'.repeat(500)}</ul>`;
    expect(sanitiseBlockMarkdown(list)).toBe(list);
    expect(validateBlockMarkdown(list)).toEqual({ ok: true });
  });
});

/** How many milliseconds `work` takes. Compare two in one test, as machines differ. */
function timeTaken(work: () => unknown): number {
  const began = performance.now();
  work();
  return performance.now() - began;
}

// On meeting some characters, the markdown parser rescans what it has read, so
// its time grows with the square of their number, and a table or quote can be
// far longer once rewritten than as typed. Within the length limits alone, one
// message took the server 40 seconds.
describe('limits on what markdown costs to process', () => {
  const tooDeep = { ok: false, reason: expect.stringContaining(`${MAX_MARKDOWN_DEPTH} levels`) };
  const tooMuchFormatting = { ok: false, reason: expect.stringContaining('1,500 formatting characters') };
  const tooMuchPunctuation = { ok: false, reason: expect.stringContaining('500 punctuation marks') };
  const tooLarge = { ok: false, reason: expect.stringContaining('this large') };

  /** A table whose rows, after its header, leave out every cell but the first. */
  const sparseTable = (columns: number, rows: number) =>
    `${'|a'.repeat(columns)}\n${'|-'.repeat(columns)}\n${'a\n'.repeat(rows)}`;

  it.each(['[', ']', '*', '_', '~', '<', '`', '|', '\n', '\r'])('limits how many %j a document has', (character) => {
    const source = (count: number) => `a ${`${character} a `.repeat(count)}`;
    expect(validateBlockMarkdown(source(MAX_MARKDOWN_FORMATTING + 1))).toEqual(tooMuchFormatting);
    expect(validateBlockMarkdown(source(MAX_MARKDOWN_FORMATTING))).not.toEqual(tooMuchFormatting);
  });

  it('counts a run of blank lines as one line break', () => {
    const paragraphs = 'a\n\n\n'.repeat(MAX_MARKDOWN_FORMATTING);
    expect(validateBlockMarkdown(sanitiseBlockMarkdown(paragraphs))).toEqual({ ok: true });
  });

  it('limits the punctuation in one word', () => {
    const word = (count: number) => `https://example.com/${'?a'.repeat(count)}`;
    // The URL's own `:` and `.` count as well.
    const atLimit = word(MAX_MARKDOWN_WORD_PUNCTUATION - 2);
    expect(validateBlockMarkdown(`${atLimit} ${atLimit}`)).toEqual({ ok: true });
    expect(validateBlockMarkdown(word(MAX_MARKDOWN_WORD_PUNCTUATION - 1))).toEqual(tooMuchPunctuation);
  });

  it('accepts a prologue that is a table of links from end to end', () => {
    const row =
      '| 10:00–10:45 | [Temporal for Stage 4](https://github.com/tc39/proposal-temporal) | **Alice** & _Bob_ | [slides](https://example.com/a_b_c.pdf) |\n';
    const header = '| Time | Topic | Presenters | Links |\n| --- | --- | --- | --- |\n';
    const rows = Math.floor((MAX_PROLOGUE_EPILOGUE_LENGTH - header.length) / row.length);
    const schedule = (header + row.repeat(rows)).trim();
    expect(validateBlockMarkdown(sanitiseBlockMarkdown(schedule))).toEqual({ ok: true });
  });

  it('accepts a prologue that is one URL full of encoded data', () => {
    const bytes = Uint8Array.from({ length: 7000 }, (_, i) => (i * 7919) % 251);
    const url = `https://example.com/play#code/${Buffer.from(bytes).toString('base64url')}`;
    expect(validateBlockMarkdown(sanitiseBlockMarkdown(url))).toEqual({ ok: true });
  });

  it.each([
    ['rows short of cells', sparseTable(200, 700)],
    ['a wide column and many rows', `|a|b|\n|-|-|\n|${'x'.repeat(7000)}|y|\n${'a\n'.repeat(1000)}`],
    ['a list that many lines continue', `${'- '.repeat(20)}a\n${'b\n'.repeat(1400)}`],
  ])('refuses what would be far longer once rewritten: %s', (_, source) => {
    expect(validateBlockMarkdown(source)).toEqual({ ok: true });
    expect([tooMuchFormatting, tooLarge]).toContainEqual(cleanBlockMarkdown(source));
  });

  // Rewriting one first would cost the server its full size, only to refuse it.
  it('leaves a block document in an inline field as typed, for the validator to refuse', () => {
    const table = sparseTable(100, 100);
    expect(sanitiseInlineMarkdown(table)).toBe(table);
    expect(validateInlineMarkdown(table)).toEqual({ ok: false, reason: 'Tables are not supported.' });
  });

  it.each([
    ['formatting', '[a] '.repeat(MAX_MARKDOWN_FORMATTING).trim()],
    ['punctuation', '?'.repeat(MAX_MARKDOWN_WORD_PUNCTUATION + 1)],
  ])('shows stored text with too much %s as written', (_, source) => {
    expect(treeToString(inlineToHast(parseForDisplay(source)))).toBe(source);
    expect(treeToString(blockToHast(parseForDisplay(source, true)))).toBe(source);
    expect(extractPlainText(source)).toBe(source);
  });

  // Each took the server from a quarter of a second to 40 seconds.
  it.each([
    ['closing brackets', tooMuchFormatting, ']'],
    ['unclosed links', tooMuchFormatting, '[a]('],
    ['table rows short of cells', tooMuchFormatting, 'a\n', sparseTable(370, 0)],
    ['lines that continue a nested quote', tooMuchFormatting, 'a\r', '> '.repeat(40)],
    ['URLs joined by underscores', tooMuchFormatting, '_www.'],
    ['punctuation in a URL', tooMuchPunctuation, '?&amp;', 'https://example.com/', 'a'],
    ['list markers', tooDeep, '+ '],
    ['lists within blockquotes', tooDeep, '- >'],
    ['lists within a footnote', tooDeep, '+ ', '[^a]: '],
  ])('refuses a prologue full of %s', (_, refusal, repeated, start = '', end = '') => {
    const room = MAX_PROLOGUE_EPILOGUE_LENGTH - start.length - end.length;
    const prologue = start + repeated.repeat(room).slice(0, room) + end;
    expect(sanitiseBlockMarkdown(prologue)).toBe(prologue);
    expect(validateBlockMarkdown(prologue)).toEqual(refusal);
  });

  // Parsing finds these too deeply nested as well, after half a second.
  it('refuses a line that opens thousands of lists without parsing it', () => {
    const source = '+ '.repeat(5000);
    const parsing = timeTaken(() => unified().use(remarkParse).parse(source));
    expect(timeTaken(() => validateBlockMarkdown(source))).toBeLessThan(parsing / 5);
  });

  it('accepts a thematic break of any length', () => {
    expect(validateBlockMarkdown('- '.repeat(1000))).toEqual({ ok: true });
  });
});

// `remarkQuickAutolinks` only makes the GFM extension faster: what it
// recognises depends on which brackets are open, so that must stay the same.
describe('bare URLs and email addresses around brackets', () => {
  const gfmParser = unified().use(remarkParse).use(remarkGfm);

  it.each([
    ['in a link', '[see www.example.com and a@example.com](https://example.com)'],
    ['in brackets that are not a link', '[see www.example.com and a@example.com] https://example.com'],
    ['in brackets never closed', '[see www.example.com [and] a@example.com https://example.com'],
    ['in an image', '![www.example.com](https://example.com) www.example.com'],
    ['between links', '[a](b) www.example.com [c](d) a@example.com [e'],
    ['in brackets around a link', '[a [b](c) www.example.com] www.example.com'],
    ['in a link around brackets', '[a [b] www.example.com](c) www.example.com'],
    ['after escaped brackets', '\\[www.example.com \\[a@example.com'],
    ['in other paragraphs and cells', '[a\n\nwww.example.com\n\n|[a|www.example.com|\n|-|-|'],
  ])('are found as they are without the plugin: %s', (_, source) => {
    expect(parseForDisplay(source).tree).toEqual(gfmParser.parse(source));
  });

  describe('after an open bracket', () => {
    /**
     * How many steps back through what they have parsed `parse` takes for a
     * text of so many words. Both `remark-gfm` and the plugin look for a mark
     * on the token at each step, so a getter for tokens without one counts
     * them. Unlike the time taken, this is the same however busy the computer.
     */
    function stepsBack(parse: (source: string) => unknown, words: number): number {
      const mark = '_gfmAutolinkLiteralWalkedInto';
      let steps = 0;
      Object.defineProperty(Object.prototype, mark, {
        configurable: true,
        get: () => {
          steps++;
          return undefined;
        },
        set(this: object, value: unknown) {
          Object.defineProperty(this, mark, { value, configurable: true, enumerable: true, writable: true });
        },
      });
      try {
        parse(`[${'a! '.repeat(words)}`);
      } finally {
        delete (Object.prototype as Record<string, unknown>)[mark];
      }
      return steps;
    }

    it('are looked for without stepping back over the text again at every word', () => {
      expect(stepsBack(parseForDisplay, 400)).toBeLessThan(400);
    });

    // Should this fail, `remark-gfm` no longer needs the plugin.
    it('would take 4 times the steps for twice the text without the plugin', () => {
      const parse = (source: string) => gfmParser.parse(source);
      expect(stepsBack(parse, 400)).toBeGreaterThan(3.5 * stepsBack(parse, 200));
    });
  });
});

describe('extractTextWithoutAsides', () => {
  it.each([
    ['1 link', 'Upsert for Stage 4 ([slides](https://example.com/))'],
    ['several links', 'Upsert for Stage 4 ([#14](https://example.com/14), [tests](https://example.com/tests))'],
    ['a bare address', 'Upsert for Stage 4 (https://example.com/slides)'],
    ['formatted links', 'Upsert for **Stage 4** (*[slides](https://example.com/)*)'],
    ['links that aren’t at the end', 'Upsert ([slides](https://example.com/)) for Stage 4'],
    ['a link among other words', 'Upsert for Stage 4 (normative PRs: [#14](https://example.com/14), more to follow)'],
    ['a link whose text has some too', 'Upsert for Stage 4 ([slides (draft)](https://example.com/))'],
    ['a link whose text has only 1 of a pair', 'Upsert for Stage 4 ([a) slides](https://example.com/), draft)'],
    ['a link and others after it', 'Upsert for Stage 4 ([#14](https://example.com/14) (normative), tests (new))'],
    ['others, with a link in those', 'Upsert for Stage 4 (2 PRs (one is [#14](https://example.com/14)))'],
  ])('leaves out parentheses that have %s', (_, source) => {
    expect(extractTextWithoutAsides(source)).toBe('Upsert for Stage 4');
  });

  it.each([
    ['[Upsert](https://example.com/) for Stage 4', 'Upsert for Stage 4'],
    ['Upsert (for Stage 4)', 'Upsert (for Stage 4)'],
    ['[Upsert (slides)](https://example.com/)', 'Upsert (slides)'],
    ['Upsert (`Map`)', 'Upsert (Map)'],
    ['Upsert (for `Map` (only)) ([slides](https://example.com/))', 'Upsert (for Map (only))'],
    ['Upsert (for `Map` ([slides](https://example.com/))', 'Upsert (for Map'],
    ['Upsert) for `Map` ([slides](https://example.com/))', 'Upsert) for Map'],
  ])('keeps what else %s says', (source, text) => {
    expect(extractTextWithoutAsides(source)).toBe(text);
  });

  it('leaves out parentheses that have whatever else it is told of in them', () => {
    expect(extractTextWithoutAsides('Upsert TBD (for Map) (PR (normative) TBD)', /TBD/)).toBe('Upsert TBD (for Map)');
  });
});

describe('extractPlainText', () => {
  it('strips markdown links to their text', () => {
    expect(extractPlainText('[text](https://example.com)')).toBe('text');
  });

  it('strips bold formatting', () => {
    expect(extractPlainText('**bold text**')).toBe('bold text');
  });

  it('strips italic formatting', () => {
    expect(extractPlainText('*italic text*')).toBe('italic text');
  });

  it('strips inline code formatting', () => {
    expect(extractPlainText('`code`')).toBe('code');
  });

  it('strips combined formatting', () => {
    expect(extractPlainText('[**bold link**](url) and *italic*')).toBe('bold link and italic');
  });

  it('collapses whitespace', () => {
    expect(extractPlainText('foo   bar\n\nbaz')).toBe('foo bar baz');
  });
});

describe('plainTextOf', () => {
  it('maps prose text and links, each in its own way, but not code', () => {
    const rewrites = {
      mapText: (text: string) => text.toUpperCase(),
      mapLink: (url: string, text: string) => `${text}→${url}`,
    };
    const parsed = parseForDisplay('**bold** and `code` and [a *link*](url) and <https://example.com>');
    expect(plainTextOf(parsed, rewrites)).toBe(
      'BOLD AND code AND a link→url AND https://example.com→https://example.com',
    );
  });
});
