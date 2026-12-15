import {
  ACCESSORY_IDS, DESK_COMPANION_IDS, HAIR_COLOR_IDS, HAIR_STYLE_IDS,
  OUTFIT_COLORWAY_IDS, OUTFIT_IDS, SKIN_TONE_IDS, type ResolvedAvatarConfig,
} from './avatar-composer.js';

export const IDENTITY_CHANGED = 'bureauhaus:identity';
const prefix = 'bureauhaus.crew.v1.';
const callsigns = new Map([
  ['pm-overlord', 'Atlas'], ['core-engineer', 'Ada'], ['ui-engineer', 'Juno'],
  ['qa-verifier', 'Lin'], ['iso-artist', 'Mira'], ['release-engineer', 'Rex'],
  ['server-engineer', 'Ash'], ['ops-engineer', 'Scout'], ['avatar-artist', 'Pip'],
  ['cli-engineer', 'Kip'],
]);

const ROLE_LABELS = new Map<string, string>([
  ['pm-overlord', 'PM'],
  ['pm', 'PM'],
  ['project-lead', 'PM'],
  ['core-engineer', 'Core Engineer'],
  ['ui-engineer', 'UI Engineer'],
  ['qa-verifier', 'QA Verifier'],
  ['iso-artist', 'Iso Artist'],
  ['avatar-artist', 'Avatar Artist'],
  ['release-engineer', 'Release Engineer'],
  ['server-engineer', 'Server Engineer'],
  ['ops-engineer', 'Ops Engineer'],
  ['cli-engineer', 'CLI Engineer'],
  ['sound-engineer', 'Sound Engineer'],
  ['docs-writer', 'Docs Writer'],
]);

const ACRONYMS = new Set(['ui', 'qa', 'pm', 'cli', 'api', 'mcp', 'db', 'ai', 'ux', 'ci', 'cd', '2d', '3d']);

export const CREW_NAME_POOL: readonly string[] = [
  'Abram', 'Aiden', 'Alba', 'Alden', 'Alice', 'Alma', 'Alva', 'Amara', 'Amos', 'Anya',
  'Arden', 'Ari', 'Aria', 'Arlo', 'Arne', 'Arthur', 'Astrid', 'Auden', 'Avery', 'Axel',
  'Aya', 'Bea', 'Beck', 'Belen', 'Ben', 'Bess', 'Blair', 'Bo', 'Bodhi', 'Bram',
  'Bren', 'Briar', 'Bryn', 'Cade', 'Cal', 'Cam', 'Cara', 'Cary', 'Casper', 'Cass',
  'Cato', 'Celia', 'Chad', 'Chai', 'Chase', 'Chloe', 'Clara', 'Clay', 'Cleo', 'Clive',
  'Coby', 'Cole', 'Cora', 'Corin', 'Cruz', 'Cy', 'Cyrus', 'Dahlia', 'Dale', 'Dana',
  'Dane', 'Dante', 'Daria', 'Dash', 'Dawn', 'Dean', 'Della', 'Demi', 'Devon', 'Dex',
  'Dina', 'Dorian', 'Dot', 'Drew', 'Duke', 'Dylan', 'Echo', 'Eden', 'Edie', 'Eli',
  'Elio', 'Elin', 'Ella', 'Ellis', 'Elodie', 'Elvis', 'Ember', 'Emery', 'Emil', 'Emma',
  'Emmett', 'Enoch', 'Enzo', 'Eric', 'Erin', 'Esme', 'Estelle', 'Etta', 'Eva', 'Evan',
  'Eve', 'Evie', 'Ezra', 'Faye', 'Felix', 'Fern', 'Finch', 'Finn', 'Fletcher', 'Flora',
  'Flynn', 'Ford', 'Fox', 'Fran', 'Frank', 'Freya', 'Gabe', 'Gail', 'Gale', 'Garnet',
  'Gideon', 'Gina', 'Glen', 'Grace', 'Grant', 'Gray', 'Greer', 'Greta', 'Gus', 'Gwen',
  'Hale', 'Hana', 'Hank', 'Harlow', 'Harper', 'Hart', 'Hazel', 'Heath', 'Helen', 'Henry',
  'Hera', 'Hero', 'Hollis', 'Holly', 'Hope', 'Hugo', 'Ida', 'Ike', 'Inez', 'Ingrid',
  'Ira', 'Irene', 'Iris', 'Isaac', 'Isla', 'Ivan', 'Ivy', 'Jack', 'Jade', 'Jael',
  'Jake', 'James', 'Jane', 'Jasper', 'Jay', 'Jean', 'Jem', 'Jen', 'Jesse', 'Jett',
  'Jill', 'Joan', 'Joel', 'Jojo', 'Jonah', 'Jora', 'Joss', 'Joy', 'Jude', 'Jules',
  'Julia', 'June', 'Juniper', 'Kai', 'Kael', 'Kara', 'Karl', 'Kate', 'Kaye', 'Keats',
  'Kellan', 'Ken', 'Kent', 'Kestrel', 'Kieran', 'Kim', 'Kit', 'Klaus', 'Knox', 'Kobe',
  'Lana', 'Lane', 'Lara', 'Lars', 'Laura', 'Laurel', 'Leif', 'Lena', 'Leo', 'Leon',
  'Levi', 'Lex', 'Liam', 'Lila', 'Lilian', 'Lina', 'Linden', 'Liv', 'Lois', 'Lola',
  'Lou', 'Luca', 'Lucia', 'Lucy', 'Luke', 'Luna', 'Lydia', 'Lyle', 'Lyra', 'Mabel',
  'Mac', 'Mae', 'Maeve', 'Magnus', 'Maia', 'Mal', 'Mara', 'Marc', 'Marco', 'Maren',
  'Margo', 'Marin', 'Mark', 'Marlow', 'Marta', 'Max', 'Maya', 'Milo', 'Mina', 'Moira',
  'Mona', 'Morgan', 'Moss', 'Nadia', 'Nala', 'Naomi', 'Nash', 'Nate', 'Ned', 'Nell',
  'Nero', 'Nessa', 'Nico', 'Niels', 'Nika', 'Nina', 'Noa', 'Noah', 'Noel', 'Nolan',
  'Nora', 'Norma', 'Nova', 'Odin', 'Olive', 'Ollie', 'Omar', 'Opal', 'Orin', 'Orla',
  'Oscar', 'Otis', 'Otto', 'Owen', 'Paige', 'Paloma', 'Pax', 'Pearl', 'Penn', 'Penny',
  'Percy', 'Perry', 'Petra', 'Phil', 'Phoebe', 'Pia', 'Pierce', 'Polly', 'Poppy', 'Quinn',
  'Rae', 'Rafe', 'Rain', 'Rami', 'Ramon', 'Rory', 'Rosa', 'Rose', 'Ross', 'Rowan',
  'Roy', 'Ruby', 'Rudy', 'Rune', 'Ruth', 'Ryan', 'Sable', 'Sage', 'Sam', 'Sasha',
  'Saul', 'Sean', 'Selma', 'Seth', 'Shay', 'Shea', 'Silas', 'Simone', 'Skye', 'Sloane',
  'Sol', 'Sonia', 'Soren', 'Stella', 'Stevie', 'Stig', 'Storm', 'Suki', 'Sully', 'Sunny',
  'Sven', 'Sylvie', 'Talia', 'Tate', 'Tess', 'Tessa', 'Thad', 'Thea', 'Theo', 'Toby',
  'Tom', 'Tori', 'Troy', 'Uma', 'Uri', 'Vale', 'Vera', 'Vesper', 'Vic', 'Vince',
  'Viola', 'Wade', 'Walt', 'Willa', 'Wren', 'Wynn', 'Xander', 'Yael', 'Yara', 'Yves',
  'Zack', 'Zane', 'Zara', 'Zeke', 'Zola', 'Zuri',
];

function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function hashId(id: string): number {
  let hash = 2166136261;
  for (const char of id) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

function poolNameForId(id: string): string {
  return CREW_NAME_POOL[hashId(id) % CREW_NAME_POOL.length] ?? 'Crew';
}

/**
 * Assigns deterministic, suffix-free, collision-free crew names across a set of agent IDs.
 * Known role IDs receive their callsigns; all other IDs (including numbered variants like
 * `ui-engineer-2`) start at a stable hash index in `CREW_NAME_POOL` and walk forward in
 * sorted-ID order past already-claimed names.
 */
export function assignCrewNames(agentIds: readonly string[]): Map<string, string> {
  const sorted = [...new Set(agentIds)].sort();
  const used = new Set<string>();
  const assigned = new Map<string, string>();

  for (const id of sorted) {
    const alias = callsigns.get(normalizeSlug(id));
    if (alias && !used.has(alias)) {
      used.add(alias);
      assigned.set(id, alias);
      continue;
    }

    const start = hashId(id) % CREW_NAME_POOL.length;
    let chosen: string | undefined;
    for (let offset = 0; offset < CREW_NAME_POOL.length; offset += 1) {
      const candidate = CREW_NAME_POOL[(start + offset) % CREW_NAME_POOL.length]!;
      if (!used.has(candidate)) {
        chosen = candidate;
        break;
      }
    }
    const finalName = chosen ?? CREW_NAME_POOL[start] ?? 'Crew';
    used.add(finalName);
    assigned.set(id, finalName);
  }

  return assigned;
}

/**
 * Derives a concise, human-readable role label (e.g. "Core Engineer", "PM") from an agent ID.
 */
export function resolveRoleLabel(id: string, role?: 'pm' | 'subagent'): string {
  const clean = normalizeSlug(id);
  const base = clean.replace(/-\d+$/, '');

  if (base === 'crew-core-ada') {
    return role === 'pm' ? 'PM' : 'Core Engineer';
  }
  if (base.startsWith('crew-qa-')) return 'QA Verifier';
  if (base.startsWith('crew-art-')) return 'Iso Artist';
  if (base.startsWith('crew-sound-')) return 'Sound Engineer';
  if (base.startsWith('crew-ops-')) return 'Ops Engineer';

  const mapped = ROLE_LABELS.get(clean) ?? ROLE_LABELS.get(base);
  if (mapped) {
    return mapped;
  }

  if (/^[a-z0-9-]+-(engineer|verifier|artist|designer|researcher|writer|reviewer|architect|lead|manager|overlord)$/.test(base)) {
    return base
      .split('-')
      .filter(Boolean)
      .map(token => (ACRONYMS.has(token) ? token.toUpperCase() : token[0]!.toUpperCase() + token.slice(1)))
      .join(' ');
  }

  if (role === 'pm') return 'PM';
  if (role === 'subagent') return 'Subagent';
  return 'Agent';
}

function defaultName(id: string, label: string, assignedName?: string): string {
  const name = label.split('·')[0]?.trim() || id;
  const slug = normalizeSlug(name);
  const alias = callsigns.get(slug);
  if (alias) return alias;
  if (/^[a-z]+[-\s](researcher|designer|writer|artist|engineer|reviewer)$/i.test(name)) {
    return name.replace('-', ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase());
  }
  const idSlug = normalizeSlug(id);
  const hasTrailingNumber = /\s\d+$/.test(name);
  const isGenericRoleLabel =
    /^(agent|subagent|worker|pm)[-_:\s]*\d*$/i.test(name) || ROLE_LABELS.has(slug);
  const looksLikeRawId = slug === idSlug || /[_:]/.test(name);
  if (!hasTrailingNumber && !isGenericRoleLabel && !looksLikeRawId) {
    return name;
  }
  return assignedName ?? callsigns.get(idSlug) ?? poolNameForId(id);
}

export const wardrobe = {
  hair: HAIR_STYLE_IDS, hair_color: HAIR_COLOR_IDS, skin: SKIN_TONE_IDS,
  outfit: OUTFIT_IDS, outfit_colorway: OUTFIT_COLORWAY_IDS, accessory: ACCESSORY_IDS,
  quirk: DESK_COMPANION_IDS,
};

type Profile = { displayName: string; avatar: Pick<ResolvedAvatarConfig, keyof typeof wardrobe> };

function validProfile(value: unknown): value is Profile {
  if (!value || typeof value !== 'object' || !('displayName' in value) ||
      typeof value.displayName !== 'string' || !value.displayName.trim() ||
      value.displayName.length > 28 || !('avatar' in value)) return false;
  const avatar = value.avatar;
  if (!avatar || typeof avatar !== 'object') return false;
  return Object.entries(wardrobe).every(([key, choices]) =>
    choices.some(choice => choice === Reflect.get(avatar, key)),
  );
}

function readProfile(id: string): Profile | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(prefix + id);
    if (!raw) return null;
    const profile: unknown = JSON.parse(raw);
    return validProfile(profile) ? profile : null;
  } catch {
    // Privacy mode or corrupt preferences should leave the live identity intact.
    return null;
  }
}

export function saveIdentity(id: string, profile: Profile | null): void {
  if (profile === null) window.localStorage.removeItem(prefix + id);
  else {
    if (!validProfile(profile)) throw new Error('Invalid character profile');
    window.localStorage.setItem(prefix + id, JSON.stringify(profile));
  }
  window.dispatchEvent(new Event(IDENTITY_CHANGED));
}

export function resolveDisplayName(
  id: string,
  displayName: string,
  assignedNames?: ReadonlyMap<string, string>,
): string {
  return readProfile(id)?.displayName ?? defaultName(id, displayName, assignedNames?.get(id));
}

export function resolveAgentNames(
  agents: ReadonlyArray<{ id: string; display_name: string }>,
): Map<string, string> {
  const assigned = assignCrewNames(agents.map(agent => agent.id));
  return new Map(
    agents.map(agent => [
      agent.id,
      resolveDisplayName(agent.id, agent.display_name, assigned),
    ]),
  );
}

export function resolveStudioIdentity(
  id: string,
  displayName: string,
  avatar: ResolvedAvatarConfig,
  assignedNames?: ReadonlyMap<string, string>,
) {
  const saved = readProfile(id);
  if (!saved) return { displayName: defaultName(id, displayName, assignedNames?.get(id)), avatar };
  const { hair, hair_color, skin, outfit, outfit_colorway, accessory, quirk } = saved.avatar;
  return {
    displayName: saved.displayName,
    avatar: { ...avatar, hair, hair_color, skin, outfit, outfit_colorway, accessory, quirk },
  };
}
