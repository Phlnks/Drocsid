export interface StandardEmojiItem {
  shortcode: string;
  emoji: string;
  label: string;
  searchText: string;
}

let cachedStandardEmojis: StandardEmojiItem[] | null = null;
let loadPromise: Promise<StandardEmojiItem[]> | null = null;

function hexToEmoji(unified: string): string {
  try {
    return String.fromCodePoint(
      ...unified.split('-').map((hex) => parseInt(hex, 16))
    );
  } catch {
    return '';
  }
}

function toShortcode(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export async function loadStandardEmojis(): Promise<StandardEmojiItem[]> {
  if (cachedStandardEmojis) return cachedStandardEmojis;
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    try {
      const [enMod, frMod] = await Promise.all([
        import('emoji-picker-react/dist/data/emojis.json'),
        import('emoji-picker-react/dist/data/emojis-fr.json').catch(() => null),
      ]);

      const enData: any = enMod.default || enMod;
      const frData: any = frMod ? (frMod.default || frMod) : null;

      const frNamesByHex = new Map<string, string[]>();
      if (frData?.emojis) {
        for (const group of Object.values(frData.emojis) as any[]) {
          if (!Array.isArray(group)) continue;
          for (const item of group) {
            if (item?.u && Array.isArray(item?.n)) {
              frNamesByHex.set(item.u, item.n);
            }
          }
        }
      }

      const seenShortcodes = new Map<string, number>();
      const list: StandardEmojiItem[] = [];

      if (enData?.emojis) {
        for (const [groupKey, group] of Object.entries(enData.emojis) as [string, any][]) {
          if (groupKey === 'custom' || !Array.isArray(group)) continue;
          for (const item of group) {
            if (!item?.u || !Array.isArray(item?.n) || item.n.length === 0) continue;
            const emoji = hexToEmoji(item.u);
            if (!emoji) continue;

            const primaryName = item.n[item.n.length - 1] || item.n[0];
            let baseCode = toShortcode(primaryName) || toShortcode(item.n[0]);
            if (!baseCode) continue;

            const count = seenShortcodes.get(baseCode) || 0;
            seenShortcodes.set(baseCode, count + 1);
            const shortcode = count > 0 ? `${baseCode}_${count}` : baseCode;

            const frNames = frNamesByHex.get(item.u) || [];
            const frShortcodes = frNames.map((name) => toShortcode(name)).filter(Boolean);
            const allTerms = [
              shortcode,
              ...item.n,
              ...frNames,
              ...frShortcodes,
            ]
              .join(' ')
              .toLowerCase();

            list.push({
              shortcode,
              emoji,
              label: frNames[frNames.length - 1] || primaryName,
              searchText: allTerms,
            });
          }
        }
      }

      cachedStandardEmojis = list;
      return list;
    } catch (err) {
      console.warn('[emojiAutocomplete] Failed to load emoji dataset:', err);
      return [];
    }
  })();

  return loadPromise;
}

export function filterStandardEmojis(
  emojis: StandardEmojiItem[],
  query: string,
  limit = 12
): StandardEmojiItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return emojis.slice(0, limit);

  const exact: StandardEmojiItem[] = [];
  const startsWith: StandardEmojiItem[] = [];
  const wordMatch: StandardEmojiItem[] = [];
  const contains: StandardEmojiItem[] = [];

  for (const item of emojis) {
    if (item.shortcode === q) {
      exact.push(item);
    } else if (item.shortcode.startsWith(q)) {
      startsWith.push(item);
    } else if (item.searchText.includes(` ${q}`) || item.searchText.startsWith(q)) {
      wordMatch.push(item);
    } else if (item.searchText.includes(q)) {
      contains.push(item);
    }

    if (exact.length + startsWith.length >= limit) break;
  }

  return [...exact, ...startsWith, ...wordMatch, ...contains].slice(0, limit);
}
