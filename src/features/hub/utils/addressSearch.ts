// Address lookup for "איתור כתובת מהיר": Hebrew-only suggestions while typing (Photon),
// and a fuller lookup (Nominatim + Photon) only when the user presses search,
// because Nominatim's usage policy forbids search-as-you-type.

export type AddressResult = {
  lat: number;
  lng: number;
  line1: string;      // street and number, or a place name
  line2: string;      // city
  street: string;
  housenumber: string;
  exact: boolean;     // false when the user typed a number this result does not carry
  qNum: string;       // the house number the user typed
  src?: 'city';       // from the city's own list of house-number signs
  nearby?: boolean;   // the house is listed under a neighbouring town, not the one typed
};

const IL_BBOX = '34.2,29.4,35.95,33.4';
const hasHebrew = (s: string) => /[֐-׿]/.test(s);
const nn = (s: string) => String(s ?? '').replace(/[\s'"׳״]/g, '');
// the house number as typed, letter included even when written apart: "49 א", "49א" and "49-א" all give "49א"
// A lone letter right after the number is a house letter when it is one of א-ו, or when more words follow it.
// "5 י" at the end is the first letter of the city being typed (ירושלים), not house 5י.
// Some streets end with a number ("סמטה 8", "רחוב 5022"): of numbers typed one after another, the last is the house.
const NUMBER = /^\d+[א-ת]?$/;
function houseAt(qt: string[]): number {
  let i = qt.findIndex(t => NUMBER.test(t));
  while (i >= 0 && NUMBER.test(qt[i + 1] || '')) i++;
  return i;
}
function typedNum(qt: string[]): string {
  const i = houseAt(qt);
  if (i < 0) return '';
  if (!/^\d+$/.test(qt[i])) return qt[i];
  const nx = qt[i + 1] || '';
  return /^[א-ו]$/.test(nx) || (/^[א-ת]$/.test(nx) && qt[i + 2]) ? qt[i] + nx : qt[i];
}
// the numbers that are part of a street's name
const numbersIn = (words: string[]) => words.filter(t => /^\d+$/.test(t)).join(' ');
const NOISE = new Set(['רחוב', 'רח', 'שדרות', 'שד']);
// ת"א is one word (Tel Aviv), not the letters ת and א
const abbr = (s: string) => String(s || '').replace(/(^|\s)ת["״']א(?=\s|,|$)/g, '$1תל אביב').replace(/(^|\s)י["״']ם(?=\s|,|$)/g, '$1ירושלים');
// "א-רינה", "א-סוק": a lone letter joined by a hyphen to a word is part of that word (the Arabic article), so it
// stays one word, never the house letter of the number before it ("1 א-רינה" is house 1 in א-רינה, not 1א)
const article = (s: string) => s.replace(/(^|\s)([א-ת])-(?=[א-ת]{2})/g, '$1$2־');
const toks = (s: string) => article(abbr(s)).replace(/[,.\-"'״׳]/g, ' ').split(/\s+/).filter(Boolean);

type Raw = Omit<AddressResult, 'exact' | 'qNum'>;

// fetch that gives up after `ms`, and when the caller does: no single service may hold the whole search up
async function timedFetch(url: string, ms: number, signal?: AbortSignal): Promise<Response> {
  const ctrl = new AbortController(), stop = () => ctrl.abort();
  const tm = setTimeout(stop, ms);
  signal?.addEventListener('abort', stop);
  if (signal?.aborted) stop();
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    const body = await r.text(); // read inside the time limit
    return new Response(body, { status: r.status });
  } finally { clearTimeout(tm); signal?.removeEventListener('abort', stop); }
}

async function photon(q: string, signal?: AbortSignal): Promise<Raw[]> {
  // lang=default returns the local (Hebrew) names; without it Photon follows the phone's language
  const r = await timedFetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8&lang=default&bbox=${IL_BBOX}`, 3500, signal);
  if (!r.ok) return [];
  const j = await r.json();
  return (j.features || []).map((f: { geometry: { coordinates: number[] }; properties: Record<string, string> }) => {
    const p = f.properties || {};
    const street = p.street || (p.type === 'street' ? p.name : '');
    const line1 = p.housenumber ? `${street || p.name || ''} ${p.housenumber}`.trim()
      : (p.name && p.name !== street ? p.name + (street ? `, ${street}` : '') : (street || p.name || ''));
    const line2 = p.city || p.town || p.village || p.locality || '';
    return { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], line1: line1 || line2, line2, street, housenumber: p.housenumber || '' };
  });
}

async function nominatim(q: string): Promise<Raw[]> {
  const r = await timedFetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=il&accept-language=he&limit=7&q=${encodeURIComponent(q)}`, 3500);
  if (!r.ok) return [];
  const j = await r.json();
  return j.map((x: { lat: string; lon: string; name?: string; display_name: string; address?: Record<string, string> }) => {
    const a = x.address || {};
    const street = a.road || a.pedestrian || a.footway || '';
    const line1 = a.house_number ? `${street} ${a.house_number}` : (x.name || street || x.display_name.split(',')[0]);
    return { lat: +x.lat, lng: +x.lon, line1, line2: a.city || a.town || a.village || a.suburb || '', street, housenumber: a.house_number || '' };
  });
}

const near = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) =>
  Math.abs(a.lat - b.lat) < 0.0012 && Math.abs(a.lng - b.lng) < 0.0014; // about 130 m

// the city the user typed counts three times as much as a matching street word; keep the typed house number.
// The street must be the one typed, whole: "עזרא" ranks above "אבן עזרא", which only contains it.
function rank(q: string, res: Raw[], limit = 6): AddressResult[] {
  const qt = toks(q).filter(t => !NOISE.has(t)), qNum = typedNum(qt);
  const last = qt[qt.length - 1] || '';
  const numAt = houseAt(qt);
  const beforeHouse = numAt > 0 ? qt.slice(0, numAt) : numAt < 0 ? qt : [];
  const typedStreet = beforeHouse.filter(t => !/\d/.test(t)), streetNum = numbersIn(beforeHouse);
  const seen = new Set<string>();
  const houses = res.filter(r => r.src === 'city' && qNum && nn(r.housenumber) === nn(qNum));
  const streetOnly = (r: Raw) => r.src !== 'city' && nn(r.housenumber) !== nn(qNum) && houses.some(h =>
    Math.abs(h.lat - r.lat) < 0.03 && Math.abs(h.lng - r.lng) < 0.03
    && toks(r.street || r.line1).filter(t => !NOISE.has(t) && !/\d/.test(t)).some(t => toks(h.street).includes(t)));
  return res.filter(r => hasHebrew(r.line1 + r.line2) && !streetOnly(r))
    .map(r => {
      const l1 = toks(r.line1), l2 = toks(r.line2); let s = 0;
      for (const t of qt) { if (l1.includes(t)) s += 1; if (l2.includes(t)) s += 3; }
      const otherStreet = !!streetNum && numbersIn(toks(r.street)) !== streetNum;
      if (otherStreet) s -= 6;
      if (qNum && !otherStreet && nn(r.housenumber) === nn(qNum)) s += 1;
      if (r.src === 'city') s += 3; // the city's own sign for this number
      // the street as typed: whole (+2), being completed ("עזרא" → "עזרא הסופר", 0), or a different street that only contains the word (-4)
      const st = toks(r.street).filter(t => !/\d/.test(t) && !NOISE.has(t));
      if (st.length && typedStreet.length) {
        if (st.every(t => qt.includes(t))) s += typedStreet.every(t => l2.includes(t) || st.some(w => w.startsWith(t))) ? 2 : -3;
        else if (!typedStreet.every((t, i) => st[i] === t || (i === typedStreet.length - 1 && (st[i] || '').startsWith(t)))) s -= 4;
      }
      // the city still being typed: "ירו" already points to ירושלים
      if (last && !/\d/.test(last) && !l2.includes(last) && l2.some(t => t.startsWith(last))) s += 2;
      return { r: { ...r, exact: !otherStreet && (!qNum || nn(r.housenumber) === nn(qNum)), qNum }, s };
    })
    .sort((a, b) => b.s - a.s).map(x => x.r)
    .filter((r, i, all) => !(r.src === 'city' ? all.slice(0, i) : all)
      .some(c => c.src === 'city' && nn(c.housenumber) === nn(r.housenumber) && near(c, r)))
    .filter(r => { const k = r.line1 + '|' + r.line2; if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, limit);
}

export type Point = { lat: number; lng: number };
const dist2 = (a: Point, b: Point) => (a.lat - b.lat) ** 2 + ((a.lng - b.lng) * 0.85) ** 2;

// No city typed, and the house exists in several towns ("שמואל הנביא 17": Jerusalem, Ashdod, Ramla...).
// Every such town gets a place in the list before anything else, so none is pushed off it: the address database
// lists many towns but not Jerusalem, which only the open map knows. The town nearest the user comes first;
// with no position, the towns the open map found (it ranks big cities first) come before the database's.
function spread(ranked: AddressResult[], near?: Point): AddressResult[] {
  // the same street as the best result, whole: "עזרא" in other towns, not "עזרא ונחמיה" or "אבן עזרא"
  const best = ranked.find(r => r.exact && r.qNum), street = best && placeName(best.street);
  const towns = new Map<string, AddressResult>();
  for (const r of ranked) {
    if (!street || !r.exact || !r.qNum || placeName(r.street) !== street || towns.has(placeName(r.line2))) continue;
    towns.set(placeName(r.line2), r);
  }
  if (towns.size < 2) return ranked.slice(0, 6);
  const each = [...towns.values()].sort(near
    ? (a, b) => dist2(a, near) - dist2(b, near)
    : (a, b) => (a.src === 'city' ? 1 : 0) - (b.src === 'city' ? 1 : 0));
  return [...each, ...ranked.filter(r => !each.includes(r))].slice(0, 6);
}

// Tel Aviv-Yafo publishes every house-number sign with its street, so there the city's own list is searched directly.
// It knows numbers the open map lacks and writes street names surname first ("שינקין מנחם").
// (Jerusalem's server refuses any query with a street name in it, so Jerusalem is matched on the map, by number.)
const TLV_NUMS = 'https://gisn.tel-aviv.gov.il/arcgis/rest/services/IView2/MapServer/527/query';
const TLV_NAMES = ['תל אביב יפו', 'תל אביב', 'יפו'];
function tlvParts(q: string): { words: string[]; num: string; letter: string } | null {
  const flat = abbr(q).replace(/[,.\-"'״׳]/g, ' ').replace(/\s+/g, ' ').trim();
  // the city written out, or being typed at the end ("תל אב")
  const city = TLV_NAMES.find(n => ` ${flat} `.includes(` ${n} `)) || (/(^|\s)תל\s+אב?$/.test(flat) ? 'תל אב' : null);
  if (!city) return null;
  const qt = toks(flat.replace(city, ' ')).filter(t => !NOISE.has(t));
  const n = typedNum(qt), m = n.match(/^(\d+)([א-ת]?)$/), at = houseAt(qt);
  // the street's words, its numbers included: some streets are only a number ("2229 1")
  const words = qt.filter((t, k) => (!/\d/.test(t) || k < at) && !(m && m[2] && t === m[2]));
  return m && words.length ? { words, num: m[1], letter: m[2] } : null;
}
async function tlvLookup(q: string, signal?: AbortSignal): Promise<Raw[]> {
  const p = tlvParts(q); if (!p) return [];
  const where = p.words.map(w => `t_rechov LIKE '%${w.replace(/'/g, '')}%'`).join(' AND ') + ` AND ms_bayit=${+p.num}`;
  const url = `${TLV_NUMS}?f=json&outSR=4326&returnGeometry=true&outFields=t_rechov,ms_bayit,knisa&where=${encodeURIComponent(where)}`;
  const ctrl = new AbortController(); const tm = setTimeout(() => ctrl.abort(), 4000);
  signal?.addEventListener('abort', () => ctrl.abort());
  try {
    const j = await (await fetch(url, { signal: ctrl.signal })).json();
    const seen = new Set<string>();
    return (j.features || []).flatMap((f: { attributes: Record<string, string | number>; geometry?: { x: number; y: number } }) => {
      const a = f.attributes, street = String(a.t_rechov || '').trim(), letter = String(a.knisa || '').trim();
      const hn = `${a.ms_bayit}${letter}`, k = `${street}|${hn}`;
      if (!f.geometry || !street || seen.has(k)) return [];
      seen.add(k);
      return [{ lat: f.geometry.y, lng: f.geometry.x, line1: `${street} ${hn}`, line2: 'תל אביב–יפו', street, housenumber: hn, src: 'city' }];
    });
  } catch { return []; } finally { clearTimeout(tm); }
}

// ---------- the typed city ----------
// A city the user typed is binding: a result anywhere else is never shown (a wrong city in an emergency is worse
// than no result). The city is what follows the house number, or the last comma.
function typedCity(q: string): string[] {
  const comma = q.lastIndexOf(',');
  if (comma >= 0) return toks(q.slice(comma + 1)).filter(t => !/\d/.test(t));
  const qt = toks(q).filter(t => !NOISE.has(t));
  const i = houseAt(qt);
  if (i < 0) return [];
  const rest = qt.slice(i + 1);
  if (/^\d+$/.test(qt[i]) && typedNum(qt) !== qt[i]) rest.shift(); // the house letter written apart
  return rest.filter(t => !/\d/.test(t));
}

type Box = [number, number, number, number]; // south, west, north, east
// "קריית" / "קרית", "תל-אביב" / "תל אביב–יפו"
const placeName = (s: string) => toks(s.replace(/[–־-]/g, ' ')).join(' ').replace(/יי/g, 'י').replace(/וו/g, 'ו');
const cityCache = new Map<string, Box[]>();
// where the typed city (or one still being typed) lies; empty when it is not a known place
async function cityBoxes(words: string[], typing: boolean, signal?: AbortSignal): Promise<Box[]> {
  const typed = placeName(words.join(' '));
  if (typed.length < 2) return [];
  const key = `${typing}|${typed}`, hit = cityCache.get(key); if (hit) return hit;
  try {
    const r = await timedFetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(words.join(' ').replace(/־/g, '-'))}&limit=10&lang=default&bbox=${IL_BBOX}&osm_tag=place`, 2500, signal);
    if (!r.ok) return [];
    const found = ((await r.json()).features || []) as { geometry: { coordinates: number[] }; properties: { name?: string; osm_value?: string; extent?: number[] } }[];
    const places = found.filter(f => ['city', 'town', 'village', 'hamlet', 'municipality'].includes(f.properties.osm_value || ''))
      .map(f => ({ f, name: placeName(f.properties.name || '') }));
    const exact = places.filter(x => x.name === typed);
    const boxes = (exact.length && !typing ? exact : places.filter(x => x.name.startsWith(typed))).map(({ f }): Box => {
      const [lng, lat] = f.geometry.coordinates, e = f.properties.extent; // [west, north, east, south]
      const d = f.properties.osm_value === 'city' ? 0.06 : f.properties.osm_value === 'town' ? 0.035 : 0.018;
      return e ? [e[3] - 0.004, e[0] - 0.004, e[1] + 0.004, e[2] + 0.004] : [lat - d, lng - d, lat + d, lng + d];
    });
    if (boxes.length) cityCache.set(key, boxes);
    return boxes;
  } catch { return []; }
}
const inBoxes = (r: { lat: number; lng: number }, boxes: Box[]) =>
  boxes.some(([s, w, n, e]) => r.lat >= s && r.lat <= n && r.lng >= w && r.lng <= e);

// neighbouring cities' areas overlap, so a result naming another town is dropped too. A result with no town, or one
// naming only its regional council (villages often do), is left to the area check.
function sameTown(line2: string, words: string[]): boolean {
  const town = placeName(line2), typed = placeName(words.join(' '));
  if (!town || typed.length < 2 || town.includes('מועצה')) return true;
  const a = town.split(' '), b = typed.split(' ');
  return b.every(w => a.some(t => t.startsWith(w))) || a.every(t => b.includes(t));
}

// with no area to check against, a result has to name the typed town itself
const namesTown = (line2: string, words: string[]) =>
  placeName(words.join(' ')).length < 2 || (!!line2 && !line2.includes('מועצה') && sameTown(line2, words));

// the typed town as a pattern for the databases, which write it their own way ("קרית" / "קריית", "נהריה" / "נהרייה")
const townPattern = (words: string[]) => words.join(' ').replace(/יי/g, 'י').replace(/וו/g, 'ו')
  .replace(/["'״׳%_\-–־ ]+/g, '%').replace(/([יו])/g, '$1%').replace(/%+/g, '%');

// ---------- the address databases ----------
// The open map lacks many house numbers, so the street and number are also looked up, inside the typed city, in the
// national address layer, and in the city's own layer for the towns the national one leaves out.
type Source = { url: string; street: string; num: string; letter: string; town?: string; name?: string };
const SOURCES: Source[] = [
  { url: `https://services9.arcgis.com/YHLZihrmjYRMHnll/arcgis/rest/services/${encodeURIComponent('כתובות')}/FeatureServer/0`,
    street: 'STR_NAME', num: 'HOUSE_NUM', letter: 'ENTRY_LETR', town: 'SETL_NAME' },
  { url: `https://services7.arcgis.com/ZhclrUJXdDtuFOnU/arcgis/rest/services/${encodeURIComponent('כתובות_שפרעם_PACK')}/FeatureServer/5`,
    street: 'רחוב', num: 'מספר_בית', letter: 'כניסה', name: 'שפרעם' },
  { url: 'https://services5.arcgis.com/IpGSdxothJa3EdGn/arcgis/rest/services/Addresses/FeatureServer/1',
    street: 'שם_רחוב', num: 'HOUSE_NUM', letter: 'ENTRY_LETR', name: 'באקה אל-גרבייה' },
  { url: 'https://services-eu1.arcgis.com/fMmmWYS9vQDdl2iD/arcgis/rest/services/address/FeatureServer/0',
    street: 'street_n_1', num: 'house_num', letter: 'entrance', name: 'דיר אל-אסד' },
];

type Feature = { attributes: Record<string, string | number | null>; geometry?: { x?: number; y?: number; paths?: number[][][] } };
// The databases are asked by the town's own name in them, so this works with no help from any other service,
// and also by the town's area (villages and neighbours listed under another name), when that is known.
async function dataLookup(q: string, boxes: Promise<Box[]>, signal?: AbortSignal): Promise<Raw[]> {
  const qt = toks(q).filter(t => !NOISE.has(t)), m = typedNum(qt).match(/^(\d+)[א-ת]?$/);
  // the street as typed, apostrophes kept: they and quotes are written many ways ("פלמ\"ח", "ר'פארי"), so they match anything
  const typed = abbr(q).split(',')[0].split(/[\s\-–־.]+/).filter(w => w && !NOISE.has(w.replace(/["'״׳]/g, '')));
  const words = typed.slice(0, Math.max(houseAt(typed.map(w => w.replace(/["'״׳]/g, ''))), 0))
    .map(w => w.replace(/["'״׳%_]+/g, '%'));
  if (!m || !words.length) return [];
  const ask = async (src: Source, box?: Box, town?: string): Promise<Raw[]> => {
    // the database writes some towns with the Arabic article ("א-רינה") and people often type them without it
    // ("ריינה"), or the other way round: the town is matched either way
    const bare = town ? town.replace(/^(אל|א)%/, '') : '';
    const towns = town ? [...new Set([town, bare, `א-${bare}`, `אל-${bare}`])] : [];
    const where = [...words.map(x => `${src.street} LIKE '%${x}%'`), `${src.num}=${+m[1]}`,
      ...(towns.length && src.town ? [`(${towns.map(t => `${src.town} LIKE '${t}%'`).join(' OR ')})`] : [])].join(' AND ');
    const area = box ? `&geometry=${box[1]},${box[0]},${box[3]},${box[2]}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects` : '';
    const url = `${src.url}/query?f=json&where=${encodeURIComponent(where)}${area}&outSR=4326&returnGeometry=true&resultRecordCount=40&outFields=`
      + encodeURIComponent([src.street, src.num, src.letter, src.town].filter(Boolean).join(','));
    // one more try when the database does not answer: these services fail now and then
    const get = async () => {
      const j = await (await timedFetch(url, 4500, signal)).json();
      if (j.error) throw new Error('query failed');
      return j;
    };
    const j = await get().catch(() => (signal?.aborted ? { features: [] } : get()));
    return ((j.features || []) as Feature[]).flatMap(f => {
      const a = f.attributes, g = f.geometry, path = g?.paths?.[0];
      // a point, or the national layer's short stroke (its middle)
      const lat = path ? (path[0][1] + path[path.length - 1][1]) / 2 : g?.y;
      const lng = path ? (path[0][0] + path[path.length - 1][0]) / 2 : g?.x;
      const street = String(a[src.street] || '').trim();
      if (lat === undefined || lng === undefined || !street) return [];
      const letter = String(a[src.letter] || '').replace(/[^א-ת]/g, '').slice(0, 1);
      const hn = `${a[src.num]}${letter}`;
      const line2 = src.name || String(a[src.town as string] || '').trim();
      return [{ lat, lng, line1: `${street} ${hn}`, line2, street, housenumber: hn, src: 'city' as const }];
    });
  };
  const city = typedCity(q), run = (src: Source, box?: Box, town?: string) => ask(src, box, town).catch(() => [] as Raw[]);
  if (!city.length) return (await Promise.all(SOURCES.map(src => run(src)))).flat(); // the whole country
  const town = townPattern(city);
  const byName = SOURCES.filter(src => src.town || sameTown(src.name || '', city)).map(src => run(src, undefined, town));
  const byArea = boxes.then(found => Promise.all(found.slice(0, 3).flatMap(box => SOURCES.map(src => run(src, box)))));
  const [named, around] = await Promise.all([Promise.all(byName), byArea]);
  return [...named.flat(), ...around.flat()];
}

// a city half typed after the number ("עזרא 5 י") confuses the search, so it also runs without that last word;
// the ranking then prefers the city that starts with it
function withoutPartialCity(q: string): string | null {
  const t = toks(q);
  const i = t.findIndex(x => /^\d/.test(x));
  return i >= 0 && t.length > i + 1 && !/\d/.test(t[t.length - 1]) ? t.slice(0, -1).join(' ') : null;
}

// every result gathered, only those in the typed city kept, then ranked
async function search(q: string, maps: Promise<Raw[]>[], typing: boolean, signal?: AbortSignal, near?: Point): Promise<AddressResult[]> {
  const city = typedCity(q);
  const boxes = city.length ? cityBoxes(city, typing, signal) : Promise.resolve<Box[]>([]);
  const [box, tlv, data, found] = await Promise.all([
    boxes, tlvLookup(q, signal), dataLookup(q, boxes, signal), Promise.all(maps),
  ]);
  const all = [...tlv, ...data, ...found.flat()];
  if (!city.length) return spread(rank(q, all, Infinity), near);
  // in the typed town: by name and area; a database result naming the town counts even outside the area known for it
  const here = all.filter(r => (box.length && inBoxes(r, box) && sameTown(r.line2, city))
    || ((!box.length || r.src === 'city') && namesTown(r.line2, city)));
  const ranked = rank(q, here);
  if (ranked.some(r => r.exact && r.qNum)) return ranked;
  // the asked house listed under a neighbouring town (a border street): offered, marked, and never opened by itself
  const next = rank(q, all.filter(r => r.src === 'city' && inBoxes(r, box) && !sameTown(r.line2, city)))
    .filter(r => r.exact && r.qNum).map(r => ({ ...r, nearby: true }));
  return [...ranked.slice(0, 6 - Math.min(next.length, 2)), ...next.slice(0, 2)];
}

// `near`: the user's position, when known, puts the nearest town first when no city was typed
export async function suggestAddresses(q: string, signal?: AbortSignal, near?: Point): Promise<AddressResult[]> {
  q = abbr(q); // the searches do not know ת"א or י"ם
  const q2 = withoutPartialCity(q);
  return search(q, [photon(q, signal).catch(() => []), ...(q2 ? [photon(q2, signal).catch(() => [])] : [])], true, signal, near);
}

export async function lookupAddress(q: string, near?: Point): Promise<AddressResult[]> {
  q = abbr(q);
  return search(q, [nominatim(q).catch(() => []), photon(q).catch(() => [])], false, undefined, near);
}

// the map page opens straight on this result: no second search there
export function mapLink(base: string, r: AddressResult): string {
  // when the map only knows a nearby number (49 for a typed 49א), ask the map for the typed one
  const num = r.exact ? (r.housenumber || r.qNum) : (r.qNum || r.housenumber);
  const street = r.street || r.line1.replace(/\s*\d+\s*[א-ת]?$/, '');
  const line1 = num ? `${street} ${num}`.trim() : r.line1;
  const q = r.line2 ? `${line1}, ${r.line2}` : line1;
  return `${base}?embed=1&ll=${r.lat.toFixed(6)},${r.lng.toFixed(6)}&q=${encodeURIComponent(q)}${r.exact ? '' : `&near=1&gn=${encodeURIComponent(r.housenumber)}`}`;
}
