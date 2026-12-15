// What people write in the simulation. Anything that TCQ reads a meaning into
// comes with that meaning, so that the simulation never has to work it out: it
// would only make the same mistakes as TCQ.

import { AGENDA, QUEUE_TOPICS, SESSIONS, STATEMENTS } from '../../lib/sampleContent.mjs';

/**
 * Ways to mark a topic as the end of a message, each given the statement, with
 * how often people use it. The common ones are as common as in real meetings, and
 * the others are there so that each comes up at all.
 */
export const EOM_MARKERS = [
  [(text) => `${text} (EOM)`, 10],
  [(text) => `${text} <EOM>`, 9],
  [(text) => `${text} EOM`, 7],
  [(text) => `${text} /eom`, 5],
  [(text) => `${text}<eom>`, 3],
  [(text) => `${text} </EOM>`, 2],
  [(text) => `${text} </end>`, 2],
  [(text) => `<end> ${text} </end>`, 2],
  [(text) => `<eom> ${text} </eom>`, 1],
  [(text) => `<eom> ${text}`, 1],
  [(text) => `${text}/eom`, 1],
  [(text) => `${text} EOM.`, 1],
  [(text) => `${text} -EOM`, 1],
  [(text) => `${text} [eom]`, 1],
  [(text) => `${text} 【EOM】`, 1],
  [(text) => `${text} <EOM />`, 1],
  [(text) => `${text} (end of message)`, 1],
];

/** Topics that look as if they're marked, and aren't. */
const NOT_MARKED = [
  'Should geom be in scope?',
  'If we run out of time, consider this <EOM> and read the notes',
  'Is this the end',
];

/**
 * A moment as somebody writes it with its zone, and how it's shown to readers in
 * each of the zones that people are in, with the year, as that isn't the
 * meeting's. 2 of the zones aren't a whole number of hours from the others, and
 * Lord Howe Island moves its clocks by only 30 minutes.
 */
export const MOMENT = {
  typed: '2040-01-05T10:00-05:00',
  shown: {
    UTC: 'Thu, 5 Jan 2040, 15:00',
    'America/New_York': 'Thu, 5 Jan 2040, 10:00',
    'Asia/Kolkata': 'Thu, 5 Jan 2040, 20:30',
    'Australia/Lord_Howe': 'Fri, 6 Jan 2040, 02:00',
  },
};

/** Topics that a careless program would get wrong. */
const AWKWARD = [
  '`__proto__`',
  'constructor',
  'Does `a < b && c > d` still parse?',
  'مرحبا، سؤال عن الاقتراح',
  'מה עם `Symbol.dispose`? (3 שאלות)',
  '👩🏽‍💻👨‍👩‍👧‍👦 tooling perspective',
  'Reply: (alice)',
  '"Quoted", \'single\', and \\ backslash',
  '<script>alert(1)</script> as a name',
  // Each would start a heading, a list, or a quote, if a topic could hold one.
  '# of attendees',
  '- 1 is lonely',
  '> note that this is in scope',
  '2026. A year in review',
  `Can this wait until ${MOMENT.typed}?`,
  // Shown as `example/ecma262#3716` for short.
  'Is https://github.com/example/ecma262/pull/3716 still blocked?',
];

/**
 * What somebody pastes from elsewhere as it was. "A topic is a single line of
 * text, so any line breaks pasted into it become spaces."
 */
const PASTED = ['2 things:\nwhat it costs, and who pays', 'From the matrix channel:\r\nhas anybody asked the editors?'];

/** The chance that a topic for the queue is pasted like that. */
const IS_PASTED = 0.03;

/** What several lines can form, and neither a topic nor a conclusion can hold, which is refused with the reason. */
const UNSUPPORTED = [
  '- Keep the name\n- Change it',
  '1. Keep the name\n2. Change it',
  'Keep the name.\n\nChange it.',
  '# Names\nKeep the one we have.',
];

/** What is wrong with a meeting when somebody raises a point of order. */
const PROBLEMS = [
  'Remote attendees can’t hear the presenter',
  'time',
  'Is anybody taking notes? I have to leave in 5 minutes',
  'can the presenter zoom in?',
  'The notes document isn’t working',
  'We are over time, and lunch is waiting',
  'The **wrong** slides are on the screen',
  'There is an echo in the room (EOM)',
  'الصوت لا يعمل (القاعة 2)',
];

/**
 * Names that run from right to left, with digits, punctuation, or English beside
 * them, all of which TCQ has to leave in order. `AWKWARD` and the lists below have
 * more of the same.
 */
const RIGHT_TO_LEFT = ['تحديث عن Temporal (المرحلة 3)', 'שעון קיץ: 2 הצעות לדיון'];

/**
 * What a chair may put on the agenda, with how much likelier each is than one of
 * the topics. There are few pauses to choose from, but real agendas have many.
 */
const ITEMS = [
  ...[...AGENDA.opening, ...AGENDA.topics, ...AGENDA.closing].map((item) => ({ item, weight: 1 })),
  ...AGENDA.pauses.map((item) => ({ item, weight: 3 })),
  ...RIGHT_TO_LEFT.map((name) => ({ item: { name, duration: 30 }, weight: 2 })),
  {
    item: { name: 'Keep the order of keys (<https://github.com/example/ecma402/issues/72>)', duration: 15 },
    weight: 2,
  },
];

/** Titles that chairs give meetings. */
const TITLES = [
  'TC39 112th plenary',
  'Committee plenary',
  'Editors’ call',
  'Incubator call: decorators',
  'اجتماع اللجنة رقم 112',
];

const PROLOGUES = [
  '# Welcome\n\n- Please mute when not speaking.\n- Raise a **point of order** if something is wrong with the sound.',
  'Notes are in the shared document. Please review your own remarks.',
  '# أهلا وسهلا\n\n- اليوم 2 يبدأ في الساعة 10:00.\n- Please mute when not speaking.',
];
const EPILOGUES = ['Thank you all for coming.', 'Next meeting: in 2 months, at the usual place.'];

const CONCLUSIONS = [
  'Consensus for Stage 2.7.',
  'No consensus. The champions will return with **more data**.',
  'Stage 3, conditional on review of the test plan.',
  'Continue tomorrow.',
  'הוסכם על שלב 2.7, בכפוף לבדיקות.',
];

const POLLS = [
  {
    topic: 'Advance to Stage 3?',
    options: [
      ['❤️', 'Strongly support'],
      ['👍', 'Support'],
      ['😐', 'Indifferent'],
      ['👎', 'Oppose'],
    ],
  },
  {
    topic: 'להתקדם לשלב 3?',
    options: [
      ['👍', 'כן'],
      ['👎', 'לא (2 הסתייגויות)'],
    ],
  },
  {
    topic: 'Break now or at noon?',
    options: [
      ['👍', 'Now'],
      ['👎', 'At noon'],
    ],
    multiSelect: false,
  },
  {
    topic: '',
    options: [
      ['👍', 'Yes'],
      ['👎', 'No'],
    ],
    multiSelect: false,
  },
];

/** The longest that each text may be, in characters, as the PRD's **Limits** has them. */
const LONGEST = { topic: 1_500, poll: 750, conclusion: 7_500, section: 10_000, title: 200 };

/** Text that is as long as it may be, to the character. */
function longest(kind) {
  const length = LONGEST[kind];
  return 'This is as long as it may be, and not a word longer. '.repeat(length / 50).slice(0, length - 1) + '.';
}

/** The chance that somebody writes as much as they may. */
const LONG = 0.02;

export class Content {
  /** What each topic that isn't plain text means once written, by how it's typed. */
  #meanings = new Map();

  /** What a topic says once written: its `topic`, and `eom` if it is marked. */
  read(typed) {
    return this.#meanings.get(typed.trim()) ?? { topic: typed.trim(), eom: undefined };
  }

  /** A topic to put on the record without speaking, as its author types it. */
  statement(random) {
    const topic = random.pick(STATEMENTS);
    const [mark] = random.weighted(EOM_MARKERS, ([, weight]) => weight);
    const typed = mark(topic);
    this.#meanings.set(typed, { topic, eom: true });
    return typed;
  }

  /** A reason for a point of order. A marker in it means nothing, and goes. */
  reason(random) {
    if (random.chance(0.2)) return random.chance(0.5) ? this.statement(random) : this.topic(random);
    const typed = random.pick(PROBLEMS);
    if (typed.endsWith(' (EOM)')) this.#meanings.set(typed, { topic: typed.slice(0, -' (EOM)'.length), eom: true });
    return typed;
  }

  /** A topic or a conclusion that is refused as it is, however it's sent. */
  unsupported(random) {
    const typed = random.pick(UNSUPPORTED);
    this.#meanings.set(typed, { topic: typed, isRefused: true });
    return typed;
  }

  /** An entry's topic as Copy queue writes it, which Restore queue reads back as it was. */
  copied({ topic, eom }) {
    if (!eom) return topic;
    const typed = `${topic} (EOM)`;
    this.#meanings.set(typed, { topic, eom: true });
    return typed;
  }

  /** A topic to speak about, in an entry of `type`. */
  topic(random, type = 'topic') {
    if (random.chance(0.04)) return random.pick(NOT_MARKED);
    if (random.chance(0.06)) return random.pick(AWKWARD);
    if (random.chance(LONG)) return longest('topic');
    return random.pick(QUEUE_TOPICS[type]);
  }

  /** The same for an entry of the queue, which may have been pasted. */
  entry = (random, type) => (random.chance(IS_PASTED) ? random.pick(PASTED) : this.topic(random, type));

  /**
   * What somebody who edits an entry leaves its topic as: another wording, as when
   * they mistyped, something else, or what it was. It may stay an EOM entry.
   */
  revision(random, { topic, eom, type }) {
    const isKept = random.chance(0.2);
    const revised = isKept ? topic : `${topic} (revised)`;
    if ((!isKept && random.chance(0.5)) || revised.length > LONGEST.topic - 10) return this.topic(random, type);
    return this.copied({ topic: revised, eom: eom && (isKept || random.chance(0.5)) });
  }

  /** Take in what a replayed run was told that a topic means. */
  learn(meanings) {
    for (const [typed, meaning] of meanings) this.#meanings.set(typed, meaning);
  }

  /** What each topic in `value`, however deep, means, where that isn't just what it says, for `learn`. */
  meaningsIn(value) {
    if (typeof value === 'string') return this.#meanings.has(value) ? [[value, this.#meanings.get(value)]] : [];
    if (typeof value !== 'object' || value === null) return [];
    return Object.values(value).flatMap((part) => this.meaningsIn(part));
  }

  item(random) {
    return random.weighted(ITEMS, ({ weight }) => weight).item;
  }

  session(random) {
    return random.pick([...SESSIONS, { name: 'جلسة بعد الظهر، اليوم 2', capacity: 120 }]);
  }

  title = (random) => (random.chance(LONG) ? longest('title') : random.pick(TITLES));
  prologue = (random) => (random.chance(LONG) ? longest('section') : random.pick(PROLOGUES));
  epilogue = (random) => (random.chance(LONG) ? longest('section') : random.pick(EPILOGUES));
  /** What a chair corrects a conclusion of `text` to: something that was left out of it, or another altogether. */
  correction(random, text) {
    const corrected = `${text} As amended.`;
    return text && corrected.length < LONGEST.conclusion && random.chance(0.6) ? corrected : this.conclusion(random);
  }
  conclusion = (random) => (random.chance(LONG) ? longest('conclusion') : random.pick(CONCLUSIONS));

  poll(random) {
    const { options, ...poll } = random.pick(POLLS);
    if (random.chance(LONG)) poll.topic = longest('poll');
    return { multiSelect: true, ...poll, options: options.map(([emoji, label]) => ({ emoji, label })) };
  }
}
