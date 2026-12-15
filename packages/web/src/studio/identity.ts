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
]);

const names = [
  'Echo', 'Orbit', 'Vale', 'Sable', 'Fox', 'Sage', 'Tess', 'Finch', 'Iris', 'Wren',
  'Luna', 'Rowan', 'Kit', 'Rune', 'Nova', 'Kestrel', 'Juniper', 'Pax', 'Theo', 'Rio',
];

function defaultName(id: string, label: string): string {
  const name = label.split('·')[0]?.trim() || id;
  const slug = name.toLowerCase().replace(/[ _]+/g, '-');
  const number = slug.match(/-(\d+)$/)?.[1];
  const alias = callsigns.get(slug.replace(/-\d+$/, ''));
  if (alias) return number ? alias + ' ' + number : alias;
  if (/^[a-z]+-(researcher|designer|writer|artist|engineer|reviewer)$/i.test(name)) {
    return name.replace('-', ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase());
  }
  if (name !== id || !/[-_:/.]|^(agent|subagent|worker|pm)\d*$/i.test(name)) return name;
  let hash = 0;
  for (const char of id) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return (names[hash % names.length] ?? 'Crew') + ' ' + (hash % 89 + 10);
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

export function resolveDisplayName(id: string, displayName: string): string {
  return readProfile(id)?.displayName ?? defaultName(id, displayName);
}

export function resolveStudioIdentity(id: string, displayName: string, avatar: ResolvedAvatarConfig) {
  const saved = readProfile(id);
  if (!saved) return { displayName: defaultName(id, displayName), avatar };
  const { hair, hair_color, skin, outfit, outfit_colorway, accessory, quirk } = saved.avatar;
  return {
    displayName: saved.displayName,
    avatar: { ...avatar, hair, hair_color, skin, outfit, outfit_colorway, accessory, quirk },
  };
}
