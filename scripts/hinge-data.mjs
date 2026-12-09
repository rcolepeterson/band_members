// The Hinge — Tier 1 curated data.
//
// COLOR LOCK (Aaron, 2026-12-01): the two 180 colors are CONSISTENT on
// every hinge, forever. Gold is ALWAYS the original side — the version
// everyone knew. Blue is ALWAYS the changed side. No per-album colors.
// A reader learns the legend once and can read every hinge at a glance.
// Δ RULE (Aaron, 2026-12-04): Δ is COMPUTED — the rounded average of
// the dial spans. The `delta` field on each hinge is legacy/editorial
// reference only; pages and cards display deltaOf(h).
export const deltaOf = (h) =>
  Math.round(h.dials.reduce((s, d) => s + Math.abs(d.original - d.changed), 0) / h.dials.length);

export const HINGE_COLORS = {
  original: '#ffb454', // gold — the original side everyone knew
  changed: '#27b8ff',  // blue — the changed side
};

// Weekly rollout: one new hinge a week, in queue order. `published`
// flips to true on its week; the index lists published hinges and
// teases the next one. User suggestions (Netlify form
// "hinge-suggestion") feed the queue — and any band/member a
// suggestion names that is missing from the graph goes on the sweep
// list (see `graphGaps`) for the next sweep to pick up.
export const HINGES = [
  {
    slug: 'devin-townsend',
    name: 'Devin Townsend',
    kind: 'member',
    headline: 'Same guy. Five months apart. Opposite universes.',
    delta: 83,
    original: {
      label: 'Strapping Young Lad — City',
      date: 'Feb 11, 1997',
      tags: ['Extreme / industrial metal', 'Anger as fuel', 'Gene Hoglan · Jed Simon · Byron Stroud'],
      blurb: 'A wall of controlled chaos. Devin screaming at the city.',
    },
    changed: {
      label: 'Ocean Machine: Biomech',
      date: 'July 21, 1997',
      tags: ['Prog / ambient / hard rock', 'Reverb, ocean, searching', 'Released on his own HevyDevy label'],
      blurb: 'The other Devin. Songs carried since the Steve Vai tour, dissolved in reverb.',
    },
    dials: [
      { label: 'Aggression', original: 98, changed: 22 },
      { label: 'Speed / chaos', original: 96, changed: 28 },
      { label: 'Melody / space', original: 18, changed: 92 },
      { label: 'Rage → surrender', original: 95, changed: 12 },
    ],
    beats: [
      { title: '1993 — Discovered by a demo', text: 'Relativity Records gets his Noisescapes demo and hands him to Steve Vai. At 21 he is singing lead on Sex & Religion and touring the world.' },
      { title: 'The industry turns him off', turning: true, text: 'Discouraged by what he finds in the business, he vents it under a pseudonym so nobody connects it to the Vai kid: Heavy as a Really Heavy Thing (1995), as “Strapping Young Lad.”' },
      { title: 'Feb 1997 — City', text: 'Now a real band, with Gene Hoglan, Jed Simon and Byron Stroud. The anger gets a rhythm section and becomes a landmark extreme-metal record.' },
      { title: 'July 1997 — Ocean Machine', turning: true, text: 'Five months later, the other Devin. Material dating back to the Vai tour, released on his own label. Same voice — bark to whisper in one song.' },
      { title: 'Aftermath — he keeps both doors open', text: 'Strapping Young Lad runs until 2007 alongside a whole solo career. The hinge was not a phase. It was the career.' },
    ],
    payoff: {
      graphSays: 'Devin Townsend connects Strapping Young Lad, Vai and Devin Townsend Project — a short thread.',
      storyAdds: 'In a single year he released two records that sound like enemies. The connection is not a career arc. It is a split.',
    },
    graphLinks: [
      { label: 'Devin Townsend', anchor: 'Devin Townsend' },
      { label: 'Strapping Young Lad', anchor: 'Strapping Young Lad' },
      { label: 'Vai', anchor: 'Vai' },
      { label: 'Gene Hoglan', anchor: 'Gene Hoglan' },
      { label: 'Devin Townsend Project', anchor: 'Devin Townsend Project' },
    ],
    graphGaps: ['Ocean Machine (project/band node)', 'Devin Townsend Band'],
    sources: [
      { label: 'Devin Townsend — biography & discography', url: 'https://en.wikipedia.org/wiki/Devin_Townsend_discography' },
      { label: 'Ocean Machine: Biomech', url: 'https://en.wikipedia.org/wiki/Ocean_Machine:_Biomech' },
    ],
    published: true,
  },
  {
    slug: 'metallica',
    name: 'Metallica',
    kind: 'band',
    headline: 'Same four guys. Nobody left. The message left.',
    delta: 52,
    original: {
      label: 'Metallica (The Black Album)',
      date: '1991',
      tags: ['Polished thrash → mainstream metal', 'Producer Bob Rock', 'Enter Sandman · Nothing Else Matters'],
      blurb: 'The version everyone knew: tight, dark, stadium-ready. Over 22 million copies worldwide.',
    },
    changed: {
      label: 'Load',
      date: 'June 4, 1996',
      tags: ['Blues rock / southern / alt-metal', 'Short hair, suits, eyeliner', 'Loose, groovy, swaggering'],
      blurb: 'Five years later, the thrash uniform is gone — and so is most of the thrash.',
    },
    dials: [
      { label: 'Aggression', original: 82, changed: 48 },
      { label: 'Speed', original: 78, changed: 42 },
      { label: 'Blues / swagger', original: 35, changed: 85 },
      { label: 'Darkness → swagger', original: 88, changed: 30 },
    ],
    beats: [
      { title: '1988 — …And Justice for All', text: 'Dark, complex, aggressive — the end of the first Metallica. Then they hire hard-rock producer Bob Rock.' },
      { title: '1991 — The Black Album', turning: true, text: 'Simpler, bluesier, built for stadiums. It makes them the biggest metal band on earth — and already polarises thrash purists.' },
      { title: 'Three years of touring, then a break', text: 'Burned out from the Black Album tour, the band steps back until late 1995. The clues to what comes next are already in the Black Album’s bluesy grooves.' },
      { title: '1995–96 — The Plant sessions', text: 'Songs develop organically instead of being assembled riff by riff. Kirk Hammett plays rhythm guitar on a Metallica studio record for the first time. Everything is looser.' },
      { title: 'June 1996 — Load', turning: true, text: 'Blues rock, southern rock, alt-metal — plus short hair, suits and eyeliner. Two months earlier, Alice in Chains’ Mike Inez plays MTV Unplugged with “Friends don’t let friends get Friends haircuts” written on his bass, with freshly shorn Metallica in the audience.' },
      { title: 'Aftermath — the divide never heals', text: 'Load and 1997’s ReLoad (the leftover songs) both debut at No. 1 — and divide the fanbase forever. Success and betrayal, same record.' },
    ],
    payoff: {
      graphSays: 'One band node, one lineup across both albums. Nothing in the graph changes.',
      storyAdds: 'That is exactly why it hurt. No member left, no band split — the vibe broke while every name stayed the same.',
    },
    graphLinks: [
      { label: 'Metallica', anchor: 'Metallica' },
      { label: 'James Hetfield', anchor: 'James Hetfield' },
      { label: 'Kirk Hammett', anchor: 'Kirk Hammett' },
      { label: 'Jason Newsted', anchor: 'Jason Newsted' },
      { label: 'Bob Rock', anchor: 'Bob Rock' },
    ],
    graphGaps: [],
    sources: [
      { label: 'Load at 30 — retrospective', url: 'https://www.noise11.com/news/metallica-load-30th-anniversary-20260604' },
      { label: 'Metallica — history', url: 'https://simple.wikipedia.org/wiki/Metallica' },
    ],
    published: true,
  },
  {
    slug: 'robert-trujillo',
    name: 'Robert Trujillo',
    kind: 'member',
    headline: 'The funk kid who outlasted them all.',
    delta: 68,
    original: {
      label: 'Suicidal Tendencies era',
      date: 'Lights…Camera…Revolution! · 1990',
      tags: ['Venice funk-thrash', 'Punk roots, slap bass', 'Street-level and loose'],
      blurb: 'Groove that breathes. A bassist from the Venice punk/funk world.',
    },
    changed: {
      label: 'Metallica — Death Magnetic',
      date: '2008',
      tags: ['Thrash revival', 'Producer Rick Rubin', 'His first studio album with the band'],
      blurb: 'The same hands, bolted into the biggest metal machine on earth.',
    },
    dials: [
      { label: 'Funk / looseness', original: 94, changed: 38 },
      { label: 'Scale: club → stadium', original: 28, changed: 98 },
      { label: 'Precision', original: 52, changed: 90 },
      { label: 'Aggression', original: 72, changed: 84 },
    ],
    beats: [
      { title: 'Venice — Suicidal Tendencies & Infectious Grooves', text: 'Funk-thrash from the Venice scene. The groove is the point; the pocket is loose on purpose.' },
      { title: 'The Ozzy years', text: 'He becomes Ozzy Osbourne’s bassist — the bridge between the street scene and the arena circuit. (This link is missing from our graph; it is on the sweep list.)' },
      { title: '2003 — The audition', turning: true, text: 'Metallica, post-Newsted and mid-therapy era, hold months of auditions. The night before his key tryout, Lars Ulrich takes him drinking until 5 a.m. He plays “Battery” the next day with the worst hangover of his life — and wins the room.' },
      { title: 'The $1 million moment', turning: true, text: 'Offered the job and a $1 million advance on camera in Some Kind of Monster. His reaction, retold for 20 years: surreal — and after taxes, a little different. No celebration: he moves to San Francisco and barely goes home for six months.' },
      { title: 'The mountain of catalog', text: 'Twenty years of Metallica songs to learn, plus all of St. Anger — an album the band itself had never played live yet. (Bob Rock played bass on that record; Trujillo’s first studio album with them is Death Magnetic.)' },
      { title: 'Aftermath — the loop closes', text: 'Jason Newsted, the man he replaced, steps in on bass for Ozzy at Ozzfest 2003. The two bassists trade bands — and Trujillo becomes Metallica’s longest-serving bassist.' },
    ],
    payoff: {
      graphSays: 'Suicidal Tendencies → Infectious Grooves → Metallica. A clean thread.',
      storyAdds: 'The thread is a loop, and the player barely changes. The machine around him flips from Venice clubs to stadiums.',
    },
    graphLinks: [
      { label: 'Robert Trujillo', anchor: 'Robert Trujillo' },
      { label: 'Suicidal Tendencies', anchor: 'Suicidal Tendencies' },
      { label: 'Infectious Grooves', anchor: 'Infectious Grooves' },
      { label: 'Metallica', anchor: 'Metallica' },
      { label: 'Jason Newsted', anchor: 'Jason Newsted' },
    ],
    graphGaps: ['Robert Trujillo → Ozzy Osbourne membership'],
    sources: [
      { label: 'Trujillo recalls the $1 million offer', url: 'https://metalinjection.net/news/robert-trujillo-recalls-surreal-1-million-offer-moment-when-joining-metallica-my-life-changed-forever' },
      { label: 'Metallica didn’t want the $1M scene in the film', url: 'http://irock935.com/metallica-didnt-want-to-show-rob-trujillos-1-million-deal-in-some-kind-of-monster/' },
    ],
    published: true,
  },
  {
    slug: 'pantera',
    name: 'Pantera',
    kind: 'band',
    headline: 'The glam band that buried itself and became groove metal.',
    delta: 88,
    original: {
      label: 'The glam era — Metal Magic / Projects in the Jungle / I Am the Night',
      date: '1983–1985',
      tags: ['Glam metal', 'Singer Terry Glaze', 'Recorded at dad Jerry Abbott’s Pantego Sound'],
      blurb: 'Texas glam, chasing the hair-metal trend. Three albums, little success.',
    },
    changed: {
      label: 'Cowboys from Hell',
      date: 'July 24, 1990',
      tags: ['Groove metal', 'Singer Phil Anselmo', 'The band calls this their official debut'],
      blurb: 'The glam band is gone. In its place: power groove.',
    },
    dials: [
      { label: 'Glam / pop sheen', original: 90, changed: 10 },
      { label: 'Heaviness', original: 35, changed: 95 },
      { label: 'Groove', original: 40, changed: 92 },
      { label: 'Party → hostile', original: 85, changed: 15 },
    ],
    beats: [
      { title: '1981 — Arlington, Texas', text: 'Brothers Dimebag Darrell and Vinnie Paul form the band. Original singer Donnie Hart leaves in 1982; Terry Glaze takes the mic.' },
      { title: '1983–85 — Three glam albums', text: 'Metal Magic, Projects in the Jungle and I Am the Night, recorded at their father Jerry Abbott’s studio. Glam-rooted, regional, going nowhere.' },
      { title: '1986 — Glaze leaves, looking for heavier', turning: true, text: 'The band decides the glam approach does not fit where they are headed. They try singers until they land on New Orleans native Phil Anselmo.' },
      { title: '1988 — Power Metal', text: 'The transition record: thrash elements creep in, the glam era ends. A major-label deal with Atco follows in 1989.' },
      { title: '1990 — Cowboys from Hell', turning: true, text: 'The signature “power groove” sound — thrash welded to groove. The band has since declared this their official debut album, as if the first four never happened.' },
      { title: 'Aftermath', text: 'Vulgar Display of Power (1992) goes heavier still; Far Beyond Driven (1994) debuts at No. 1. Some critics credit Pantera, not grunge, with killing glam metal — the genre they started in.' },
    ],
    payoff: {
      graphSays: 'One band node: Pantera, Arlington. Terry Glaze and Phil Anselmo both sit in its member list.',
      storyAdds: 'It is effectively two bands sharing three members and a name. The second one is famous for destroying the first one’s genre.',
    },
    graphLinks: [
      { label: 'Pantera', anchor: 'Pantera' },
      { label: 'Terry Glaze', anchor: 'Terry Glaze' },
      { label: 'Phil Anselmo', anchor: 'Phil Anselmo' },
      { label: 'Dimebag Darrell', anchor: 'Dimebag Darrell' },
      { label: 'Vinnie Paul', anchor: 'Vinnie Paul' },
    ],
    graphGaps: ['Donnie Hart (original Pantera vocalist)'],
    sources: [
      { label: 'Pantera — history', url: 'https://en.wikipedia.org/wiki/pantera' },
      { label: 'Pantera — Texas State Historical Association', url: 'https://www.tshaonline.org/handbook/entries/pantera' },
    ],
    published: true,
  },
  {
    slug: 'radiohead',
    name: 'Radiohead',
    kind: 'band',
    headline: 'The guitar band that deleted the guitars.',
    delta: 79,
    original: {
      label: 'OK Computer',
      date: '1997',
      tags: ['Guitar-led alternative rock', 'Anthems with choruses', 'Critical + commercial peak'],
      blurb: 'The version everyone knew: five guys, guitars up front, songs you could hum.',
    },
    changed: {
      label: 'Kid A',
      date: 'Oct 2, 2000',
      tags: ['Electronica / ambient / krautrock', 'No singles, no videos', 'Voice used as an instrument'],
      blurb: 'Synthesisers, drum machines and cut-up lyrics. It still debuted at No. 1 in the UK and US.',
    },
    dials: [
      { label: 'Guitars up front', original: 85, changed: 15 },
      { label: 'Electronics', original: 20, changed: 95 },
      { label: 'Conventional song structure', original: 80, changed: 35 },
      { label: 'Voice as lead → instrument', original: 90, changed: 40 },
    ],
    beats: [
      { title: '1997 — OK Computer lands', text: 'Critical and commercial success — and then burnout. Thom Yorke describes himself in that period as completely unhinged, ill and hostile to the press.' },
      { title: 'Writer’s block on guitar', turning: true, text: 'Yorke cannot finish songs on guitar: start, stop after 16 bars, tear it up. The instrument that built the band stops working for him.' },
      { title: 'The Warp records', text: 'He listens almost exclusively to Warp-label electronic music — Aphex Twin, Autechre — structures with no human voices, and finds it just as emotional as guitar music.' },
      { title: '1999–2000 — Sessions across Europe', text: 'Paris, Copenhagen, Gloucestershire, Oxfordshire, with OK Computer producer Nigel Godrich. The sessions produce enough material for two albums; half is held for Amnesiac (2001).' },
      { title: 'Oct 2000 — Kid A', turning: true, text: 'No singles, few interviews, short animations instead of videos, a sponsor-free tent tour. Listeners are divided; some call it wilfully obscure. It debuts at No. 1 in the UK and becomes their first US No. 1.' },
      { title: 'Aftermath', text: 'The “pretentious” record becomes the consensus pick for greatest album of the 2000s. The hinge did not end the band — it reset what the band was allowed to be.' },
    ],
    payoff: {
      graphSays: 'Same five members, same band node, three years apart.',
      storyAdds: 'The change was not a new member or a new producer. It was the songwriter deciding his own instrument was the problem.',
    },
    graphLinks: [
      { label: 'Radiohead', anchor: 'Radiohead' },
      { label: 'Thom Yorke', anchor: 'Thom Yorke' },
      { label: 'Jonny Greenwood', anchor: 'Jonny Greenwood' },
      { label: 'Nigel Godrich', anchor: 'Nigel Godrich' },
    ],
    graphGaps: [],
    sources: [
      { label: 'Kid A — background & release', url: 'https://en.wikipedia.org/wiki/Kid_17' },
      { label: 'The complete story of Kid A', url: 'https://riffology.co/posts/the-making-of-kid-a-by-radiohead/' },
    ],
    published: true,
  },
  {
    slug: 'fleetwood-mac',
    name: 'Fleetwood Mac',
    kind: 'band',
    headline: 'A British blues band becomes the biggest pop band on earth.',
    delta: 85,
    original: {
      label: 'Peter Green’s Fleetwood Mac',
      date: '1968',
      tags: ['British blues', 'Peter Green · Jeremy Spencer', 'UK No. 1 single “Albatross”'],
      blurb: 'Hard-edged blues combo out of John Mayall’s Bluesbreakers. The name is Fleetwood + McVie.',
    },
    changed: {
      label: 'Rumours',
      date: '1977',
      tags: ['Pop-rock / soft rock', 'Buckingham · Nicks · Christine McVie', 'Grammy Album of the Year'],
      blurb: 'Confessional pop songwriting, two couples breaking up inside the band, one of the biggest albums ever.',
    },
    dials: [
      { label: 'Blues', original: 95, changed: 20 },
      { label: 'Pop hooks', original: 30, changed: 95 },
      { label: 'Guitar-hero frontman', original: 90, changed: 55 },
      { label: 'Confessional songwriting', original: 25, changed: 90 },
    ],
    beats: [
      { title: '1967 — Out of the Bluesbreakers', text: 'Peter Green, Mick Fleetwood and John McVie leave John Mayall’s Bluesbreakers and form Fleetwood Mac with slide guitarist Jeremy Spencer.' },
      { title: '1968 — Debut + “Albatross”', text: 'Instant success in the British blues boom. In America, the debut is virtually ignored.' },
      { title: 'May 1970 — Peter Green leaves', turning: true, text: 'The founder and frontman walks. Christine McVie joins on keyboards and vocals two months later, and the band begins its long drift from blues toward pop-rock through the Bob Welch years.' },
      { title: 'Dec 1974 — The condition', turning: true, text: 'Scouting studios in Los Angeles, Mick Fleetwood hears the folk-rock duo Buckingham Nicks and asks Lindsey Buckingham to join. Buckingham agrees — on the condition that Stevie Nicks joins too.' },
      { title: '1975–77 — Fleetwood Mac, then Rumours', text: 'The new lineup’s first album tops the US chart. Rumours follows, fuelled by the simultaneous breakups of the McVies’ marriage and Buckingham and Nicks’ relationship, and wins the Grammy for Album of the Year.' },
      { title: 'Aftermath', text: 'The rhythm section — Fleetwood and McVie, the name itself — is the only constant. Everything the band is famous for arrived after the blues band ended.' },
    ],
    payoff: {
      graphSays: 'One band node with 19 members across six decades. Green and Nicks are both just names in the list.',
      storyAdds: 'The hinge is a person leaving and two people arriving on a condition. The blues band and the pop band share a drummer, a bassist, and almost nothing else.',
    },
    graphLinks: [
      { label: 'Fleetwood Mac', anchor: 'Fleetwood Mac' },
      { label: 'Peter Green', anchor: 'Peter Green' },
      { label: 'Mick Fleetwood', anchor: 'Mick Fleetwood' },
      { label: 'Lindsey Buckingham', anchor: 'Lindsey Buckingham' },
      { label: 'Stevie Nicks', anchor: 'Stevie Nicks' },
      { label: 'John Mayall & the Bluesbreakers', anchor: 'John Mayall & the Bluesbreakers' },
    ],
    graphGaps: ['Buckingham Nicks (duo/band node)'],
    sources: [
      { label: 'Fleetwood Mac — Britannica', url: 'https://www.britannica.com/topic/Fleetwood-Mac' },
      { label: 'Fleetwood Mac — AllMusic biography', url: 'https://www.allmusic.com/artist/fleetwood-mac-mn0000182900' },
    ],
    published: true,
  },
  {
    slug: 'alice-in-chains',
    name: 'Alice in Chains',
    kind: 'band',
    headline: 'The heaviest band in Seattle went acoustic on a dream.',
    delta: 76,
    original: {
      label: 'Facelift',
      date: 'Aug 1990',
      tags: ['Heavy metal / grunge', 'Man in the Box · We Die Young', 'Layne Staley · Jerry Cantrell · Mike Starr · Sean Kinney'],
      blurb: 'The sludge debut. Marketed as metal, built like a wall.',
    },
    changed: {
      label: 'Sap (EP)',
      date: 'Feb 4, 1992',
      tags: ['Acoustic rock', 'Brother · Got Me Wrong · Am I Inside', 'Guests: Ann Wilson · Chris Cornell · Mark Arm'],
      blurb: 'Five mostly-acoustic songs, recorded in days, released with no promotion at all.',
    },
    dials: [
      { label: 'Heaviness', original: 92, changed: 24 },
      { label: 'Speed / attack', original: 88, changed: 28 },
      { label: 'Melody / space', original: 30, changed: 88 },
      { label: 'Darkness', original: 85, changed: 70 },
    ],
    beats: [
      { title: '1990 — Facelift', text: 'Columbia signs them as a metal band. Facelift lands heavy — “Man in the Box” breaks through on MTV a year later and the band tours with thrash acts.' },
      { title: 'Nov 1991 — one song for Singles', turning: true, text: 'In the studio to record “Would?” for the Cameron Crowe film, they demo about ten songs instead — including everything that became Sap, plus “Rooster.”' },
      { title: 'Sean Kinney dreams an EP called Sap', turning: true, text: 'The drummer literally dreams the title. The band decides “not to mess with fate” and records the acoustic songs in four or five days at London Bridge Studio.' },
      { title: 'Feb 1992 — Sap slips out quietly', text: 'No ads, no promotion, no video — the band just puts it in stores to see if anyone buys it. Jerry Cantrell sings lead for the first time; Ann Wilson, Chris Cornell and Mark Arm guest. It goes gold.' },
      { title: 'Sep 1992 — Dirt', text: 'Seven months later, the other pole: Dirt, their biggest record. Facelift → Sap → Dirt in two years — three different bands, same four guys.' },
    ],
    payoff: {
      graphSays: 'Alice in Chains connects to Soundgarden, Heart and Mudhoney through shared members and guests — a Seattle thread.',
      storyAdds: 'Between two of the heaviest records of the era, the band stopped, unplugged, and made an acoustic EP because the drummer dreamed its name. The graph shows who they knew. The story shows the nerve.',
    },
    graphLinks: [
      { label: 'Alice in Chains', anchor: 'Alice in Chains' },
      { label: 'Jerry Cantrell', anchor: 'Jerry Cantrell' },
      { label: 'Layne Staley', anchor: 'Layne Staley' },
      { label: 'Soundgarden', anchor: 'Soundgarden' },
      { label: 'Heart', anchor: 'Heart' },
      { label: 'Mudhoney', anchor: 'Mudhoney' },
    ],
    graphGaps: [],
    sources: [
      { label: 'Sap (EP)', url: 'https://en.wikipedia.org/wiki/Sap_(EP)' },
      { label: 'Alice in Chains discography', url: 'https://en.wikipedia.org/wiki/Alice_in_Chains_discography' },
    ],
    published: true,
  },
];

// Weekly queue after launch. One new hinge a week, in this order,
// unless a user suggestion jumps the queue. Keep this list honest:
// candidates only, no dates promised.
export const HINGE_QUEUE = [
  'David Bowie — Young Americans (1975) vs Low (1977)',
  'Beastie Boys — Licensed to Ill (1986) vs Paul’s Boutique (1989)',
  'Talk Talk — It’s My Life (1984) vs Spirit of Eden (1988)',
  'Fleetwood Mac is live; next band-flip candidate: Judas Priest (Sad Wings vs Turbo)',
];
