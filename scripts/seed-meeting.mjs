#!/usr/bin/env node
//
// Seed a meeting with sample data for development/demo purposes.
//
// Picks random TC39 members as chairs and agenda item presenters, selects
// a random subset of plausible agenda topics and queue items, creates
// a meeting, and populates it with agenda items, sessions, and a speaker
// queue whose EOM entries others have +1'd.
//
// Each user's events are paced to stay within the server's per-user rate
// limit on Socket.IO events, so a large agenda takes a few seconds longer
// to seed rather than failing.
//
// Requires the server to be running on localhost:3000.
//
// Usage:
//   node scripts/seed-meeting.mjs

import { actAs, assertServerRunning, createMeeting, joinMeeting } from './lib/meetingClient.mjs';

const SERVER = 'http://localhost:3000';

await assertServerRunning(SERVER);

// --- Member pool ----------------------------------------------------------

// TC39 org members (fetched from https://github.com/orgs/tc39/people).
// Distinct from `DEV_USERS` in @tcq/shared: this script only needs login
// strings, and keeping its own list avoids coupling demo data to the
// public-membership snapshot used elsewhere.
const MEMBERS = [
  'AbhiPrasad',
  'akira-cn',
  'alessbell',
  'allenwb',
  'andreubotella',
  'andyfleming',
  'annevk',
  'anonrig',
  'antfu',
  'arv',
  'ashleygwilliams',
  'atikenny',
  'bakkot',
  'banterability',
  'bashor',
  'benjamn',
  'BethGriggs',
  'bmeck',
  'bnb',
  'boazsender',
  'boneskull',
  'Boshen',
  'brad-decker',
  'BridgeAR',
  'brittanydionigi',
  'bterlson',
  'CanadaHonk',
  'chicoxyzzy',
  'cncuckoo',
  'codebytere',
  'Constellation',
  'ctcpip',
  'DanielRosenwasser',
  'davethegr8',
  'davidsonfellipe',
  'dcrousso',
  'decompil3d',
  'devsnek',
  'dherman',
  'diervo',
  'disnet',
  'domenic',
  'domfarolino',
  'dusave',
  'dveditz',
  'eemeli',
  'eligrey',
  'ericf',
  'evenstensberg',
  'fabalbon',
  'fabiorocha',
  'federicobucchi',
  'fhinkel',
  'fniephaus',
  'gesa',
  'ghermeto',
  'gibfahn',
  'gibson042',
  'gisenberg',
  'goyakin',
  'gramidt',
  'gregtatum',
  'gsathya',
  'hax',
  'hemanth',
  'himself65',
  'hsivonen',
  'Huxpro',
  'iarna',
  'ilias-t',
  'indexzero',
  'isaacdurazo',
  'Jack-Works',
  'jackbsteinberg',
  'JakobJingleheimer',
  'jamiebuilds',
  'jasonwilliams',
  'jdalton',
  'jeffmo',
  'joesepi',
  'jorydotcom',
  'jridgewell',
  'JSMonk',
  'kamilogorek',
  'keithamus',
  'kentcdodds',
  'Kingwl',
  'kriskowal',
  'kylebk',
  'LeaVerou',
  'leeight',
  'legendecas',
  'leobalter',
  'lforst',
  'liminzhu',
  'linclark',
  'linusg',
  'littledan',
  'ljharb',
  'logaretm',
  'lucacasonato',
  'Lxxyx',
  'lyr408',
  'maggiepint',
  'marco-ippolito',
  'mathiasbynens',
  'mattijs',
  'Me1000',
  'mhofman',
  'michaelficarra',
  'micheleriva',
  'mikemurry',
  'mikesamuel',
  'milomg',
  'mpcsh',
  'muan',
  'MylesBorins',
  'nathanhammond',
  'necccc',
  'nicolo-ribaudo',
  'pd4d10',
  'phryneas',
  'piscisaureus',
  'pouwerkerk',
  'rickbutton',
  'rkirsling',
  'romulocintra',
  'rossberg',
  'rricard',
  'rxaviers',
  'ryzokuken',
  'septs',
  'Sharktheone',
  'shvaikalesh',
  'slightlyoff',
  'smorimoto',
  'southpolesteve',
  'srl295',
  'styfle',
  'sunfishcode',
  'surma',
  'Swatinem',
  'tantek',
  'tcare',
  'TimothyGu',
  'tomayac',
  'TomKopp',
  'tschneidereit',
  'UlisesGascon',
  'wangyaju',
  'welefen',
  'westeezy',
  'whymarrh',
  'willyelm',
  'XadillaX',
  'XGHeaven',
  'xtuc',
  'yorkie',
  'younies',
  'yuanyan',
  'YuriTu',
  'zbraniecki',
  'zeldajay',
  'zenparsing',
];

// Fisher-Yates shuffle in place
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function randRange(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

// We need up to 20 random people to play roles as chairs and presenters.
const PEOPLE = shuffle([...MEMBERS]).slice(0, 20);

const agendaCount = randRange(15, 30);
const sessionCount = randRange(2, 6);
const queueCount = randRange(6, 15);

console.log(
  `Seeding meeting with ${agendaCount} agenda items, ${sessionCount + 1} sessions, and ${queueCount} queue topics`,
);

// --- Pool of plausible agenda topics --------------------------------------

const agendaPool = [
  // Administrative / procedural
  { name: 'Opening, welcome, and roll call', duration: 5 },
  { name: 'Review and adoption of previous meeting minutes', duration: 10 },
  { name: 'Report from the Ecma Secretariat', duration: 15 },
  { name: 'Report from the ECMA-262 editors', duration: 15 },
  { name: 'Report from the ECMA-402 editors', duration: 15 },
  { name: 'Report from the ECMA-404 editors', duration: 5 },
  { name: 'Updates from the CoC committee', duration: 10 },
  { name: 'TC39 chair group update', duration: 10 },
  { name: 'TC39 delegate travel policy discussion', duration: 15 },
  { name: 'Meeting schedule and host selection for 2027', duration: 10 },
  { name: 'TC39 website redesign proposal', duration: 15 },
  { name: 'Normative: editorial conventions for spec algorithms', duration: 20 },
  { name: 'Process document: clarify Stage 2.7 requirements', duration: 15 },
  { name: 'Liaison report: W3C TAG review outcomes', duration: 10 },
  { name: 'Liaison report: IETF coordination on structured headers', duration: 10 },

  // Stage advancement proposals
  { name: 'Iterator helpers for Stage 4', duration: 30 },
  { name: 'Pattern matching for Stage 2.7', duration: 45 },
  { name: 'Temporal API: normative changes and Stage 4 readiness', duration: 30 },
  { name: 'Async context for Stage 3', duration: 30 },
  { name: 'Explicit resource management: Stage 4 criteria review', duration: 20 },
  { name: 'Decimal for Stage 2', duration: 30 },
  { name: 'Joint iteration for Stage 2.7', duration: 20 },
  { name: 'Signals for Stage 1', duration: 30 },
  { name: 'Promise.withResolvers for Stage 4', duration: 15 },
  { name: 'Set methods: Stage 4 normative fix', duration: 15 },
  { name: 'RegExp modifiers for Stage 4', duration: 15 },
  { name: 'Float16Array for Stage 3', duration: 20 },
  { name: 'Error.isError for Stage 3', duration: 15 },
  { name: 'Import attributes for Stage 4', duration: 15 },
  { name: 'ShadowRealm: Stage 3 update and open questions', duration: 30 },
  { name: 'Throw expressions for Stage 2', duration: 20 },
  { name: 'Extractors for Stage 2', duration: 30 },
  { name: 'Math.sum for Stage 2.7', duration: 15 },
  { name: 'Symbol predicates for Stage 3', duration: 20 },
  { name: 'Intl.MessageFormat for Stage 2', duration: 20 },
  { name: 'String.dedent for Stage 2.7', duration: 20 },
  { name: 'Structs for Stage 2', duration: 45 },

  // Status updates and discussions
  { name: 'Source phase imports: implementer feedback summary', duration: 15 },
  { name: 'Module harmony: deferred imports status update', duration: 20 },
  { name: 'Array grouping: web compatibility follow-up', duration: 15 },
  { name: 'Atomics.pause: implementation experience report', duration: 15 },
  { name: 'Pipeline operator: syntax alternatives discussion', duration: 30 },
  { name: 'Record and Tuple: progress on engine prototyping', duration: 20 },
  { name: 'Async iterator helpers: design space overview', duration: 20 },
  { name: 'Decorator metadata: interop with class fields', duration: 20 },
  { name: 'Type annotations: parser feedback from engines', duration: 30 },
  { name: 'Do expressions: interaction with completion reform', duration: 20 },
  { name: 'Shared structs: memory model considerations', duration: 30 },
  { name: 'WeakRef FinalizationRegistry: normative edge-case fix', duration: 15 },
  { name: 'Realm-scoped globals: motivation and use cases', duration: 20 },
  { name: 'Immutable ArrayBuffer: design constraints', duration: 20 },
  { name: 'Iterator sequencing: composability with helpers', duration: 15 },
  { name: 'Micro-waits: userland scheduling primitives', duration: 25 },
  { name: 'Restricting subclassing of built-ins', duration: 20 },
  { name: 'Discard bindings (_ pattern) for Stage 2', duration: 20 },
  { name: 'ArrayBuffer transfer: normative corner case', duration: 10 },
  { name: 'Uint8Array Base64 and hex: Stage 3 update', duration: 15 },

  // Closing
  { name: 'Test262 status update', duration: 10 },
  { name: 'Summary of decisions and action items', duration: 10 },
  { name: 'Process document updates and closing' },
];

// Entries that are awkward to lay out, which every seeded meeting has, so that
// whoever changes how the agenda or a dialog looks comes across them. They are
// the second and third items, and so are soon named in the Next agenda item
// dialog, while the last session has no items.
const awkwardAgenda = [
  { name: 'Open discussion', duration: 15, presenterCount: 0 },
  {
    name:
      'Normative: make `Intl.DateTimeFormat.prototype.formatRangeToParts` and `Temporal.ZonedDateTime.prototype' +
      '.toLocaleString` agree on the order in which they read their options, on what they do with a time zone that is ' +
      'given twice, and on the error that they throw for a calendar that the locale doesn’t have',
    duration: 30,
    presenterCount: 3,
  },
];
const emptySession = { name: 'Overflow, if needed', capacity: 60 };

// --- Pool of plausible queue items (all new topics) -----------------------

const queuePool = [
  // On the record without speaking (EOM entries; the server strips the marker)
  '👍 I support this. (EOM)',
  '+1 for Stage 2.7 <EOM>',

  // Performance and implementation
  'Performance implications of lazy evaluation in the spec',
  'Memory overhead of deeply chained lazy iterators',
  'Effect on startup performance in resource-constrained environments',
  'JIT compilation challenges with the proposed semantics',
  'Benchmark data from our engine prototype showing a 15% regression',
  'Garbage collection pressure from short-lived wrapper objects',
  'Whether engines can optimise this into a fast path',
  'Impact on streaming and back-pressure in server-side runtimes',

  // Naming and API design
  'Web compatibility risk with the proposed method names',
  'Potential for confusion with similarly named existing APIs',
  'Whether the proposed toString representation is adequate',
  'The naming convention is inconsistent with Intl and Temporal',
  'Should the static method live on the constructor or a namespace?',
  'Whether we should use a verb or noun form for the method name',

  // Scope and splitting
  'Should .reduce() be included or split into a follow-on?',
  'Feasibility of shipping this without the companion proposal',
  'This proposal is trying to do too much — can we subset it?',
  'Whether the error-handling portion should be a separate proposal',
  'Can the sync and async variants advance independently?',

  // Prior art and ecosystem
  'Prior art from Rust iterators and Python generators',
  'Comparison with lodash/Ramda equivalents and migration path',
  'Polyfillability concerns for older engines',
  'How this affects existing TypeScript type definitions',
  'Feedback from the Node.js TSC on the runtime implications',
  'Survey results from the TC39 outreach group on developer expectations',
  'Deno and Bun have both expressed interest in early implementation',

  // Spec text and semantics
  'Spec text uses « » notation inconsistently here',
  'Error handling semantics when the underlying iterator throws',
  'Cross-realm identity of the new built-in objects',
  'The abrupt completion handling in step 7 looks wrong',
  'Whether we need a normative optional annex for legacy behaviour',
  'The spec should clarify behaviour when the argument is a revoked Proxy',
  'Interaction between this and the override mistake in Object.prototype',

  // Cross-cutting concerns with other proposals
  'Overlap with the async context proposal — should we coordinate?',
  'Whether the syntax form could coexist with the API form',
  'Alignment with the proposed module loading changes',
  'Interaction with the iterator protocol and Symbol.iterator',
  'How this composes with explicit resource management',
  'Potential conflict with the pattern matching proposal',
  'Whether signals should be aware of this new observable state',

  // Developer experience and tooling
  'Developer ergonomics: feedback from framework authors',
  'Impact on bundler tree-shaking and dead-code elimination',
  'How source maps will represent the new syntax',
  'Linter and formatter implications for the new grammar productions',
  'DevTools debugging experience for chained operations',

  // Security and platform integration
  'Security considerations for the proposed API surface',
  'How this interacts with content security policies in browsers',
  'Coordination with the HTML spec for integration points',
  'Implications for Trusted Types and sanitisation APIs',
  'Whether this creates a new side channel in SharedArrayBuffer contexts',

  // Process and strategy
  'Observable divergence between engines during Stage 3',
  'Concern about spec complexity relative to developer benefit',
  'Backwards compatibility story for engines that ship early',
  'We should gather more real-world usage data before advancing',
  'Whether a symbol-based protocol would be more extensible',
  'The champions group should coordinate with WHATWG on this',
  'I would like to see test262 tests before we agree to advance',
  'Can the champion present updated slides at the next meeting?',
];

// --- Pool of plausible session headers ------------------------------------
// Sessions are display-only blocks that group a contiguous run of agenda
// items by capacity (minutes). TC39 plenaries typically run morning +
// afternoon blocks of 3-4 hours over multiple days; we slice the first N
// in order so the day labels stay sequential.
const sessionPool = [
  { name: 'Day 1 — Morning Session', capacity: 210 },
  { name: 'Day 1 — Afternoon Session', capacity: 210 },
  { name: 'Day 2 — Morning Session', capacity: 210 },
  { name: 'Day 2 — Afternoon Session', capacity: 210 },
  { name: 'Day 3 — Morning Session', capacity: 180 },
  { name: 'Day 3 — Afternoon Session', capacity: 180 },
];

// Select random subsets. Sessions are NOT shuffled — keeping their pool
// order preserves the Day 1/2/3 sequencing.
const selectedAgenda = shuffle([...agendaPool]).slice(0, agendaCount - awkwardAgenda.length);
selectedAgenda.splice(1, 0, ...awkwardAgenda);
const selectedSessions = sessionPool.slice(0, sessionCount);
const selectedQueue = shuffle([...queuePool]).slice(0, queueCount);

// --- Seeding --------------------------------------------------------------

const chairs = PEOPLE.slice(0, 3);
const meetingId = await createMeeting(SERVER, { chairs, title: 'TC39 112th plenary' });
console.log(`Created meeting: ${meetingId} (chairs: ${chairs.join(', ')})`);

const chair = await joinMeeting(SERVER, meetingId, chairs[0]);

// Prologue + epilogue: seed both so the agenda tab has non-empty
// example block-markdown content in dev mode. The strings exercise a
// representative chunk of the allowlist (headings, lists, inline
// links, raw `<details>`/`<summary>`).
await chair.act(
  'agenda:setPrologue',
  {
    prologue:
      '# Welcome\n\nA few notes before we start:\n\n- Please mute when not speaking.\n- Add yourself to the queue rather than interrupting.\n- Raise a **point of order** if something is wrong with the meeting itself, such as the sound.',
  },
  'agenda:prologueSet',
);
await chair.act(
  'agenda:setEpilogue',
  {
    epilogue:
      '<details><summary>Post-meeting reminders</summary>\n\n- File issues for anything we deferred.\n- Action items go in the meeting notes.\n\n</details>',
  },
  'agenda:epilogueSet',
);

/** Most agenda items have one presenter; some have two or three to exercise the multi-presenter data model. */
function choosePresenterCount() {
  const r = Math.random();
  return r < 0.1 ? 3 : r < 0.3 ? 2 : 1;
}

const itemIds = [];
for (const { name, duration, presenterCount = choosePresenterCount() } of selectedAgenda) {
  const presenters = shuffle([...PEOPLE])
    .slice(0, presenterCount)
    .map((handle) => ({ handle }));
  // An item without a curated duration has no estimate.
  const { entry } = await chair.act('agenda:add', { name, presenters, duration }, 'agenda:added');
  itemIds.push(entry.id);
}

// Spread the sessions evenly over the items, the first at the very top.
for (const [i, { name, capacity }] of selectedSessions.entries()) {
  const itemsBefore = Math.floor((i * itemIds.length) / selectedSessions.length);
  const afterId = itemsBefore === 0 ? null : itemIds[itemsBefore - 1];
  await chair.act('session:add', { name, capacity, afterId }, 'agenda:added');
}
await chair.act('session:add', { ...emptySession, afterId: itemIds.at(-1) }, 'agenda:added');

// Start the meeting, on the first item.
await chair.act('meeting:nextAgendaItem', { currentAgendaItemId: null }, 'agenda:advanced');

// Each queue entry is by someone chosen at random, and, if it is marked EOM,
// between 1 and 4 others +1 it.
for (const topic of selectedQueue) {
  const author = PEOPLE[randRange(0, PEOPLE.length - 1)];
  const { entry } = await actAs(chair, author, 'queue:add', { type: 'topic', topic }, 'queue:added');
  if (!entry.eom) continue;
  const others = PEOPLE.filter((username) => username !== author);
  for (const supporter of shuffle(others).slice(0, randRange(1, 4))) {
    await actAs(chair, supporter, 'queue:support', { id: entry.id, supported: true }, 'queue:supported');
  }
}

const { agenda, queue, users } = chair.getState();
chair.close();

const sessions = agenda.filter((entry) => entry.kind === 'session').length;
console.log(`
Meeting seeded successfully!

  Agenda items:     ${agenda.length - sessions}
  Sessions:         ${sessions}
  Queue entries:    ${queue.orderedIds.length}
`);
for (const [i, id] of queue.orderedIds.entries()) {
  const { type, eom, topic, userId, supporters } = queue.entries[id];
  const plusOnes = supporters ? ` +${supporters.length}` : '';
  console.log(`    ${i + 1}. [${type}]${eom ? ' [EOM]' : ''} ${topic} (${users[userId].name})${plusOnes}`);
}
console.log(`
  URL: http://localhost:5173/meeting/${meetingId}
`);
