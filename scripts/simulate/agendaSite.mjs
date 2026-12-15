// The website from which chairs import agendas, with all of the strangeness
// that one can have, and the files that they import instead.
//
// Every document comes with the entries that it should yield, or the reason why
// it can't be imported, so that the simulation never has to read one: it would
// only make the same mistakes as TCQ.

import { createServer } from 'node:http';
import { once } from 'node:events';
import { AGENDA, SESSIONS } from '../lib/sampleContent.mjs';

/** Agendas of this year never arrive in full, so the server is made to give up on them sooner (see `serverPreload.mjs`). */
const UNANSWERED_YEAR = 2099;

// --- What agendas say ---

/** Everything that can be on an agenda. */
const ITEMS = Object.values(AGENDA).flat();

/** What each topic is called. */
const TOPICS = AGENDA.topics.map(({ name }) => name);

/** The reports that agendas nest under others, by what those are called, as in "Task Group Reports: TG3: Security". */
const REPORTS = {};
for (const { name } of AGENDA.opening) {
  const [, parent, child] = /^([^:]* Reports): (.*)$/.exec(name) ?? [];
  if (parent) (REPORTS[parent] ??= []).push(child);
}

const KEY_EMOJI = ['❄️ ', '🔒 ', '⌛️ ', '🔁 '];

/** Whether a name can be written in a list of presenters without being taken for something else. */
const isPlain = (name) => !/[,&*_`[\]()<>|~\\]|\band\b/i.test(name);

/** `names` as an agenda lists them. */
function joined(random, names) {
  if (names.length < 2) return names.join('');
  const last = random.pick([', ', ' & ', ' and ', ', and ']);
  return `${names.slice(0, -1).join(', ')}${last}${names.at(-1)}`;
}

/** What an item says of slides that aren't there yet, and once they are, with what else it has gained by then. */
const SLIDES = {
  promised: ' (slides TBD)',
  linked: ' ([slides](https://example.com/slides.pdf), PR [#14](https://example.com/pull/14) (normative))',
};

/** What names say of slides that are to come. */
const PROMISED = / \(slides (?:TBD|to follow)\)$/;

/** A part of an agenda in whose table 1 item has gained its slides, "as items gain slides in this way shortly before a meeting". */
function withSlides({ source, entries }) {
  const isInTable = ({ name }) => source.includes(`| ${name} |`) && !name.includes('[slides]');
  const at = entries.findIndex(isInTable);
  if (at === -1) return { source, entries };
  const { name } = entries[at];
  const linked = `${name.replace(PROMISED, '')}${SLIDES.linked}`;
  return {
    source: source.replace(`| ${name} |`, () => `| ${linked} |`),
    entries: entries.with(at, { ...entries[at], name: linked }),
  };
}

/** How an agenda that is imported again has changed: the chance that each part has gone, or has gained some slides. */
const CHANGES = { gone: 0.1, slides: 0.5 };

/**
 * An agenda in the form that TC39 writes them, as its `parts`, each with its
 * `source` and the `entries` that it should yield. `names` are people who might
 * present. A new version of one has most of the parts that it had `earlier`.
 */
function writeAgenda(random, names, earlier = []) {
  let entries;
  const plain = names.filter(isPlain);
  const somebody = () => random.pick([random.pick(plain), random.pick(plain), 'Invited Guest', 'Committee Chair']);
  const presenters = () => [...new Set(Array.from({ length: random.weighted([1, 2, 3], (n) => 4 - n) }, somebody))];
  const add = (name, people, duration) => entries.push({ type: 'topic', name, presenters: people, duration });
  const minutes = () => random.pick([5, 10, 15, 20, 30, 45, 60]);
  const topic = () => random.pick(TOPICS);

  /** A numbered item that yields an entry, called `name`, and under `parents` if it's nested. */
  const timed = (name, indent = '', parents = []) => {
    const [people, duration] = [presenters(), minutes()];
    const time = random.pick([`${duration}m`, `${duration}`]);
    const slides = random.chance(0.2) ? ' ([slides](./slides/1.pdf))' : '';
    const meta = random.chance(0.5) ? `${time}, ${joined(random, people)}` : `${joined(random, people)}, ${time}`;
    const emoji = random.chance(0.15) ? random.pick(KEY_EMOJI) : '';
    add([...parents, name].join(': '), people, duration);
    return `${indent}1. ${emoji}${name} (${meta})${slides}\n`;
  };

  const part = {
    timed: () => timed(topic()),
    untimed: () => `1. ${random.pick(['Opening, welcome and roll call', 'Adoption of the agenda', 'Adjournment'])}\n`,
    // Only minutes say how long something takes, and nothing else counts as a time.
    unclear: () => `1. ${topic()} (${random.pick(['TBD', '1h', '30-45m'])}, ${random.pick(plain)})\n`,
    nested: () => {
      const [parent, names] = random.pick([...Object.entries(REPORTS), ['Overflow from previous meeting', TOPICS]]);
      const children = random.shuffle(names).slice(0, random.int(1, 3));
      return `1. ${parent}\n${children.map((name) => timed(name, '    ', [parent])).join('')}`;
    },
    table: () => {
      const hasStage = random.chance(0.6);
      const row = (...cells) => `    | ${(hasStage ? cells : cells.slice(1)).join(' | ')} |\n`;
      const rows = Array.from({ length: random.int(0, 5) }, () => {
        const [name, people, duration] = [topic(), presenters(), minutes()];
        const promised = random.chance(0.15) && !name.includes('slides') ? SLIDES.promised : '';
        const unclear = random.pick(['TBD', '1h', '30-45m', '']);
        const isClear = random.chance(0.75);
        const time = isClear ? random.pick([`${duration}m`, `${duration}`]) : unclear;
        // A link can't have another in it.
        const isPlainText = !/[[<]/.test(name);
        const shown = `${random.chance(0.5) && isPlainText ? `[${name}](https://example.com/proposal)` : name}${promised}`;
        add(shown, people, isClear ? duration : undefined);
        return row(random.pick(['0', '1', '2', '2.7', '3']), time, shown, joined(random, people));
      });
      const head = row('stage', 'timebox', 'topic', 'presenter') + row(':-:', ':-:', '---', '---');
      return `1. Proposals\n\n${head}${rows.join('')}\n`;
    },
  };
  const shares = { timed: 6, untimed: 2, unclear: 1, nested: 2, table: 3 };
  const write = (kind) => {
    entries = [];
    return { source: part[kind](), entries };
  };
  const parts = earlier
    .filter(() => !random.chance(CHANGES.gone))
    .map((one) => (random.chance(CHANGES.slides) ? withSlides(one) : one));
  for (let i = earlier.length > 0 ? random.int(1, 3) : random.int(3, 8); i > 0; i--) {
    const kind = random.weighted(Object.keys(shares), (one) => shares[one]);
    parts.splice(random.int(0, parts.length), 0, write(kind));
  }
  if (parts.every((one) => one.entries.length === 0)) parts.push(write('timed'));
  return parts;
}

/** The whole document that has `parts`, with everything else that such an agenda says. */
const documentOf = (parts) =>
  [
    '# Agenda for the simulated meeting\n\n- **Host**: Example\n',
    '## Agenda topic rules\n\n1. Proposals may be added at any time (15m, Nobody).\n',
    '## Agenda key\n\n| Emoji | Meaning |\n| :-: | :- |\n| ❄️ | hard schedule constraints |\n',
    `## Agenda items\n\n${parts.map(({ source }) => source).join('')}`,
    '## Dates and locations of future meetings\n\n1. Somewhere else (30m, Nobody)\n',
  ].join('\n');

/** An agenda as a file, with the `entries` that it should yield. */
function writeFile(random, names) {
  const entries = Array.from({ length: random.int(1, 12) }, () => {
    if (random.chance(0.2)) return { type: 'session', ...random.pick(SESSIONS) };
    const { name } = random.pick(ITEMS);
    const presenters = random.chance(0.8) ? [random.pick(names)] : undefined;
    // A finished item is exported with exactly how long it took.
    const duration = random.pick([5, 10, 30, undefined, 10.666666666666666]);
    return { type: 'topic', name, presenters, duration };
  });
  return { source: JSON.stringify(entries, null, 2), entries };
}

/** 1 more entry than an agenda may have. */
const MANY = 601;

const CROWDED = [{ type: 'topic', name: 'Panel', presenters: Array.from({ length: 16 }, (_, i) => `Guest ${i + 1}`) }];

/** Files that can't be imported, with the status and the reason that should come back. */
const WRONG_FILES = [
  ['[{ "type": "topic", "name": "Unfinished"', 400, /JSON/i],
  ['{ "type": "topic", "name": "Not a list" }', 400, /array|list/i],
  ['[]', 400, /./],
  ['[{ "type": "topic", "name": "Update", "timebox": 10 }]', 400, /^Entry 1 \(“Update”\): .*timebox/],
  ['[{ "type": "topic", "name": "" }]', 400, /^Entry 1: .*name/i],
  [
    '[{ "type": "session", "name": "Morning" }]',
    400,
    /^Entry 1 \(“Morning”\): Session capacity must be a positive whole number of minutes\.$/,
  ],
  [JSON.stringify(CROWDED), 422, /Entry 1 .*15 presenters/],
  [JSON.stringify(Array(MANY).fill({ type: 'topic', name: 'Break' })), 422, /more than 600 entries/],
  ['[{ "type": "topic", "name": "Without end", "duration": 1e15 }]', 422, /Entry 1 .*longer than/],
  ['[{ "type": "session", "name": "Without end", "capacity": 1e15 }]', 422, /Entry 1 .*longer than/],
];

// --- How the site serves them ---

const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);
const TEXT = { 'content-type': 'text/plain; charset=utf-8' };
const refused = (status, reason) => ({ status, refused: reason });
const FAILED = refused(502, /^Couldn’t read the agenda, as .*\. Check the address, and try again\.$/);
const EMPTY = refused(422, /^Couldn’t find any agenda items at that address/);
const TOO_LARGE = refused(413, /larger than 128 KB/);

/** A document whose entries are `items`, as a numbered list. */
const listOf = (items) => `## Agenda items\n\n${items.map((item) => `1. ${item} (5m, Committee Chair)\n`).join('')}`;

const plainly = ({ res, source }) => res.writeHead(200, TEXT).end(source);

/** Redirect `times` times, by addresses relative to the last, and then serve the document. */
const redirecting = (times) => (request) => {
  const hop = Number(request.url.searchParams.get('hop') ?? 0);
  if (hop >= times) return plainly(request);
  return request.res.writeHead([301, 302, 307, 308][hop % 4], { location: `?hop=${hop + 1}` }).end();
};

/**
 * What can be odd about a document, by name, with how often it is. `serve`
 * answers the requests for it. `outcome` is why it can't be imported, and
 * `firstOutcome` why it can't the first time that somebody tries.
 */
const ODDITIES = {
  'nothing odd': { weight: 20, serve: plainly },
  'a redirect': { weight: 2, serve: redirecting(1) },
  'several redirects': { weight: 1, serve: redirecting(3) },
  'a redirect to another host': {
    weight: 1,
    serve: (request) =>
      request.isElsewhere
        ? plainly(request)
        : request.res.writeHead(302, { location: `${request.site.mirror}${request.url.pathname}` }).end(),
  },
  'redirects without end': { weight: 1, serve: redirecting(Infinity), outcome: FAILED },
  'a redirect to a private address': {
    weight: 1,
    serve: ({ res }) => res.writeHead(302, { location: 'http://10.0.0.1/agenda.md' }).end(),
    outcome: refused(400, /./),
  },
  'an error, and then the document': {
    weight: 2,
    serve: (request) =>
      request.time === 1 ? request.res.writeHead(request.status).end('Try again later') : plainly(request),
    firstOutcome: FAILED,
  },
  'no answer': { weight: 0.5, isUnanswered: true, serve: () => {}, outcome: FAILED },
  'an answer that never ends': {
    weight: 0.5,
    isUnanswered: true,
    serve({ res, source }) {
      res.writeHead(200, TEXT).write(source.slice(0, 100));
      const timer = setInterval(() => res.write(' '), 50);
      res.on('close', () => clearInterval(timer));
    },
    outcome: FAILED,
  },
  'a connection lost midway': {
    weight: 0.5,
    serve({ res, source }) {
      res.writeHead(200, { ...TEXT, 'content-length': Buffer.byteLength(source) });
      res.write(source.slice(0, 100), () => res.destroy());
    },
    outcome: FAILED,
  },
  'too much text, and says so': {
    weight: 0.5,
    serve: ({ res }) => res.writeHead(200, { ...TEXT, 'content-length': 200_000 }).end('x'.repeat(200_000)),
    outcome: TOO_LARGE,
  },
  'too much text, and doesn’t say so': {
    weight: 0.5,
    serve({ res }) {
      res.writeHead(200, TEXT).write('x'.repeat(100_000));
      res.end('x'.repeat(100_000));
    },
    outcome: TOO_LARGE,
  },
  'more items than an agenda can have': {
    weight: 0.5,
    serve: (request) => plainly({ ...request, source: listOf(Array(MANY).fill('Break')) }),
    outcome: refused(422, /more than 600 entries/),
  },
  'items that are too long together': {
    weight: 0.5,
    serve: (request) => plainly({ ...request, source: listOf(Array(40).fill('One thing and another. '.repeat(100))) }),
    outcome: refused(413, /larger than 64 KB/),
  },
  'a web page in its place': {
    weight: 1,
    serve: ({ res }) =>
      res
        .writeHead(200, { 'content-type': 'text/html' })
        .end('<!DOCTYPE html><title>Agenda</title><h2>Agenda items</h2><p>Sign in to see it</p>'),
    outcome: EMPTY,
  },
  'no heading': {
    weight: 1,
    serve: (request) => plainly({ ...request, source: request.source.replace('## Agenda items', '## Programme') }),
    outcome: EMPTY,
  },
  'nothing in it': { weight: 0.5, serve: (request) => plainly({ ...request, source: '' }), outcome: EMPTY },
  'a byte-order mark': {
    weight: 1,
    serve: (request) => plainly({ ...request, source: `${BYTE_ORDER_MARK}${request.source}` }),
  },
  'Windows line endings': {
    weight: 1,
    serve: (request) => plainly({ ...request, source: request.source.replaceAll('\n', '\r\n') }),
  },
  'the wrong content type': {
    weight: 1,
    serve: ({ res, source }) => res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(source),
  },
};

/** How many entries an exported agenda may have for anybody to import it again, so that agendas don't double for ever. */
const MOST_SHARED = 25;

export class AgendaSite {
  /** The requests that wait at the gate with everything else (see `engine.mjs`), which gives each an answer by `release`. */
  waiting = [];
  /** What has been published, by path. */
  #documents = new Map();
  /** What each file should yield, or why it can't be imported, by its text. */
  #files = new Map();
  #servers = [];
  #nextId = 0;

  /** Everything that is published or written is given to `keep`, by name, for the record. */
  static async start({ keep }) {
    const site = new AgendaSite();
    site.keep = keep;
    for (const isElsewhere of [false, true]) {
      const server = createServer((req, res) => site.#answer(req, res, isElsewhere));
      site.#servers.push(server);
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    }
    return site;
  }

  /** The addresses that the server may import from, of which the first stands for GitHub's. */
  get hosts() {
    return this.#servers.map((server) => `127.0.0.1:${server.address().port}`);
  }

  /** The same site at another address. */
  get mirror() {
    return `http://${this.hosts[1]}`;
  }

  /**
   * Publish an agenda, and say where. `names` are people who might present, and
   * `at` is where it was before, for a new version of one.
   */
  publish(random, names, at) {
    // The server is told by the address not to wait long for what never answers,
    // so a document can't become, or stop being, one of those.
    const wasUnanswered = at?.includes(`/${UNANSWERED_YEAR}/`);
    const possible = Object.keys(ODDITIES).filter(
      (name) => at === undefined || Boolean(ODDITIES[name].isUnanswered) === wasUnanswered,
    );
    const oddity = random.weighted(possible, (name) => ODDITIES[name].weight);
    const parts = writeAgenda(random, names, this.#documents.get(at && this.#pathOf(at))?.parts);
    const agenda = { parts, source: documentOf(parts), entries: parts.flatMap(({ entries }) => entries) };
    const { isUnanswered } = ODDITIES[oddity];
    const n = this.#documents.size + 1;
    // The form for importing accepts only addresses like TC39's own.
    const year = isUnanswered ? UNANSWERED_YEAR : 2035 + Math.floor(n / 100);
    const path = at ? this.#pathOf(at) : `${year}/${String(n % 100).padStart(2, '0')}.md`;
    this.#documents.set(path, { ...agenda, oddity, status: random.pick([403, 404, 500, 503]), time: 0 });
    this.keep(`${n}.md`, `<!-- ${path}, with ${oddity} -->\n${agenda.source}`);
    if (at) return at;
    // People copy the address of the page on GitHub about as often as that of the document.
    return random.chance(0.5)
      ? `https://github.com/tc39/agendas/blob/main/${path}`
      : `https://raw.githubusercontent.com/tc39/agendas/refs/heads/main/${path}`;
  }

  /** Write a file to import, and give its text. */
  write(random, names) {
    if (random.chance(0.2)) {
      const [source, status, reason] = random.pick(WRONG_FILES);
      this.#files.set(source, { outcome: refused(status, reason) });
      return source;
    }
    const { source, entries } = writeFile(random, names);
    this.learn(source, entries);
    this.keep(`file-${this.#files.size}.json`, source);
    return source;
  }

  /** Take in a file that should yield `entries`. */
  learn(source, entries) {
    this.#files.set(source, { entries });
  }

  /** Give everybody a file that the app exported, to import again, unless it's too large for that. */
  share(source, entries) {
    if (entries.length > MOST_SHARED) return;
    this.learn(source, entries);
    this.shared = source;
  }

  /** What importing a file, given its text, should come to: its `entries`, or the `outcome` if it can't be imported. */
  file(source) {
    const [, status, reason] = WRONG_FILES.find(([wrong]) => wrong === source) ?? [];
    return this.#files.get(source) ?? { outcome: refused(status, reason) };
  }

  /** Which document an address is for, however it is written. */
  #pathOf(url) {
    return url.split('/main/').at(-1);
  }

  /** Whether `url` is the address of the document at `path`. */
  isFor(url, path) {
    return this.#pathOf(url) === path;
  }

  /** What importing from `url`, which has just been done, should come to, as for `file`. */
  page(url) {
    const { oddity, entries, time } = this.#documents.get(this.#pathOf(url));
    const { outcome, firstOutcome } = ODDITIES[oddity];
    return { entries, outcome: outcome ?? (time === 1 ? firstOutcome : undefined) };
  }

  #answer(req, res, isElsewhere) {
    const url = new URL(req.url, `http://${this.hosts[0]}`);
    const path = this.#pathOf(url.pathname);
    const document = this.#documents.get(path);
    if (!document) {
      res.writeHead(404).end();
      return;
    }
    const { serve, isUnanswered } = ODDITIES[document.oddity];
    if (!url.searchParams.has('hop') && !isElsewhere) document.time++;
    const answer = () => serve({ ...document, res, url, isElsewhere, site: this });
    // What never comes isn't for the simulation to wait for.
    if (isUnanswered) {
      answer();
      return;
    }
    const item = { id: `agenda ${++this.#nextId}`, kind: 'agenda', path, answer };
    this.waiting.push(item);
    // The server may be stopped meanwhile.
    res.on('close', () => (this.waiting = this.waiting.filter((other) => other !== item)));
  }

  /** Let a request be answered. */
  release(item) {
    this.waiting = this.waiting.filter((other) => other !== item);
    item.answer();
  }

  stop() {
    for (const server of this.#servers) {
      server.closeAllConnections();
      server.close();
    }
  }
}
