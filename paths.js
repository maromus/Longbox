/* Longbox reading paths: the data.
 *
 * Each path is a list of eras, each era a list of steps, in reading order.
 * A step is an event, a mini-series or a whole run. Fields:
 *   t     title shown in the app
 *   tag   "core" (the story needs it), "rec" (recommended) or "opt" (optional)
 *   run   true for a long run (rather than one event)
 *   full  true = only shown in Full runs mode (Lean leaves it out)
 *   in    id of the run step this event is told inside; reading that run covers it
 *   add   true = a suggested addition, not on the original list
 *   note  one short line shown under the title
 *   m     how to find it in your library: each item is a phrase that must appear, word
 *         for word, in a shelf's name. An item can also be {w, y, exact}:
 *         y = the shelf's years must match this pattern (e.g. "^2012"), exact = the
 *         shelf's whole name must be the phrase. Leave m out to match on the title.
 *   not   words that rule a shelf out (e.g. "ii" keeps Civil War II out of Civil War)
 * A step's id is made from its title unless it has its own `id`.
 * Lean mode shows core and rec steps; Full runs mode shows everything.
 * Wrong match on the tablet? Long-press the step and link the right shelf.
 */
window.LB_PATHS = [
{
  id: "marvel",
  title: "Marvel 2004–2023",
  publisher: "Marvel",
  blurb: "From Avengers Disassembled to the Fall of X.",
  eras: [
    { title: "2004–2010", steps: [
      { t: "Avengers Disassembled", tag: "core" },
      { t: "Secret War", tag: "rec" },
      { t: "Brubaker's Captain America", tag: "rec", run: true, full: true, add: true, note: "2005–12: the Winter Soldier and the death of Cap",
        m: ["brubaker", { w: "captain america", y: "^200[45]" }] },
      { t: "House of M", tag: "core" },
      { t: "Decimation", tag: "opt" },
      { t: "Iron Man: Extremis", tag: "rec", m: ["extremis"] },
      { t: "Spider-Man: The Other", tag: "opt", m: ["spider man the other", "the other evolve or die"] },
      { t: "Annihilation", tag: "core", not: ["last", "conquest", "wave"] },
      { t: "Annihilation: Conquest → War of Kings → Thanos Imperative", id: "cosmic", tag: "opt", add: true, note: "The cosmic story carries straight on",
        m: ["annihilation conquest", "war of kings", "thanos imperative"] },
      { t: "Civil War", tag: "core", not: ["ii", "2"] },
      { t: "Silent War", tag: "opt" },
      { t: "Planet Hulk", tag: "rec", add: true, note: "World War Hulk is its sequel" },
      { t: "World War Hulk", tag: "core" },
      { t: "Secret Invasion", tag: "core" },
      { t: "Dark Reign", tag: "rec" },
      { t: "Fall of the Hulks", tag: "opt" },
      { t: "Siege", tag: "core" },
    ] },
    { title: "2010–2015", steps: [
      { t: "Heroic Age", tag: "rec" },
      { t: "Shadowland", tag: "opt" },
      { t: "Chaos War", tag: "opt" },
      { t: "Fear Itself", tag: "core" },
      { t: "Shattered Heroes", tag: "opt" },
      { t: "Avengers vs. X-Men", tag: "core", m: ["avengers vs x men", "avengers versus x men", "avx"] },
      { t: "Marvel NOW! fast track", tag: "opt", m: ["marvel now"], not: ["2"] },
      { t: "Age of Ultron", tag: "rec" },
      { t: "Hickman's Avengers / New Avengers", id: "hickman-avengers", tag: "core", run: true, full: true, note: "Through Infinity to Time Runs Out",
        m: ["hickman avengers", "avengers hickman", "new avengers hickman", { w: "avengers", y: "^2012" }, { w: "new avengers", y: "^2013" }, "time runs out"] },
      { t: "Infinity", tag: "core", in: "hickman-avengers", m: [{ w: "infinity", exact: true }] },
      { t: "Original Sin", tag: "rec" },
      { t: "Death of Wolverine", tag: "rec" },
      { t: "Axis", tag: "opt" },
      { t: "Spider-Verse", tag: "rec", m: ["spider verse"] },
      { t: "The Black Vortex", tag: "opt", m: ["black vortex"] },
      { t: "Secret Wars", tag: "core", not: ["ii", "2"] },
    ] },
    { title: "2015–2018", steps: [
      { t: "All-New, All-Different", tag: "opt", m: ["all new all different"] },
      { t: "Standoff", tag: "opt" },
      { t: "Apocalypse Wars", tag: "opt" },
      { t: "Civil War II", tag: "core", m: ["civil war ii", "civil war 2"] },
      { t: "The Clone Conspiracy", tag: "rec", m: ["clone conspiracy"] },
      { t: "Inhumans vs. X-Men", tag: "opt", m: ["inhumans vs x men", "inhumans versus x men", "ivx"] },
      { t: "Marvel NOW! 2.0", tag: "opt", m: ["marvel now 2"] },
      { t: "Monsters Unleashed", tag: "opt" },
      { t: "Secret Empire", tag: "core" },
      { t: "ResurrXion", tag: "opt" },
      { t: "Venomverse", tag: "opt" },
      { t: "Generations", tag: "opt" },
      { t: "Legacy", tag: "opt", m: ["marvel legacy", { w: "legacy", exact: true }] },
      { t: "Infinity Countdown / Infinity Wars", tag: "rec", m: ["infinity countdown", "infinity wars"] },
      { t: "Damnation", tag: "opt" },
      { t: "Hunt for Wolverine", tag: "rec" },
      { t: "Fresh Start", tag: "rec", run: true, note: "The 2018 relaunch runs" },
      { t: "Extermination", tag: "rec" },
    ] },
    { title: "2018–2023", steps: [
      { t: "Spider-Geddon", tag: "opt", m: ["spider geddon"] },
      { t: "Age of X-Man", tag: "opt", m: ["age of x man"] },
      { t: "Aaron's Thor", id: "aaron-thor", tag: "rec", run: true, full: true, note: "2012–19, building to War of the Realms",
        m: ["thor god of thunder", "unworthy thor", { w: "mighty thor", y: "^201[5-9]" }, { w: "thor", y: "^201[89]" }] },
      { t: "War of the Realms", tag: "core", in: "aaron-thor" },
      { t: "Hickman's X-Men", id: "hickman-xmen", tag: "core", run: true, note: "House of X / Powers of X onward",
        m: ["hickman x men", "house of x", "powers of x", "hox", "dawn of x"] },
      { t: "Immortal Hulk", tag: "rec", run: true, add: true, note: "Standalone, often called the best run of its era" },
      { t: "Absolute Carnage", tag: "rec" },
      { t: "Iron Man 2020", tag: "opt" },
      { t: "Empyre", tag: "rec" },
      { t: "X of Swords", tag: "rec", in: "hickman-xmen" },
      { t: "Cates's Venom", id: "cates-venom", tag: "rec", run: true, full: true, note: "2018–21, building to King in Black",
        m: ["cates", { w: "venom", y: "^2018" }] },
      { t: "King in Black", tag: "core", in: "cates-venom" },
      { t: "Reign of X", tag: "rec", run: true },
      { t: "Aaron's Avengers", id: "aaron-avengers", tag: "rec", run: true, full: true, note: "2018–23",
        m: [{ w: "avengers", y: "^2018" }] },
      { t: "Heroes Reborn", tag: "opt", in: "aaron-avengers" },
      { t: "Infinite Destinies", tag: "opt" },
      { t: "The Last Annihilation", tag: "opt", m: ["last annihilation"] },
      { t: "Inferno", tag: "core" },
      { t: "Death of Doctor Strange", tag: "opt", m: ["death of doctor strange", "death of dr strange"] },
      { t: "Finish the Fresh Start runs", id: "fresh-start-2", tag: "rec", run: true, note: "Wrap up the 2018 runs before Devil's Reign", m: [] },
      { t: "Zdarsky's Daredevil", id: "zdarsky-dd", tag: "rec", run: true, full: true, note: "2019–23, building to Devil's Reign",
        m: ["zdarsky", { w: "daredevil", y: "^2019" }] },
      { t: "Devil's Reign", tag: "rec", in: "zdarsky-dd", m: ["devil s reign", "devils reign"] },
      { t: "Reckoning War", tag: "opt" },
      { t: "Judgment Day", tag: "rec", m: ["judgment day", "judgement day"] },
      { t: "Dark Web", tag: "opt" },
      { t: "Sins of Sinister", tag: "opt" },
      { t: "Fall of X", tag: "rec", run: true },
    ] },
  ],
},
];
