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
};

const IL_BBOX = '34.2,29.4,35.95,33.4';
const hasHebrew = (s: string) => /[֐-׿]/.test(s);
const nn = (s: string) => String(s ?? '').replace(/[\s'"׳״]/g, '');
// the house number as typed, letter included even when written apart: "49 א", "49א" and "49-א" all give "49א"
// A lone letter right after the number is a house letter when it is one of א-ו, or when more words follow it.
// "5 י" at the end is the first letter of the city being typed (ירושלים), not house 5י.
function typedNum(qt: string[]): string {
  for (let i = 0; i < qt.length; i++) {
    if (/^\d+[א-ת]$/.test(qt[i])) return qt[i];
    if (/^\d+$/.test(qt[i])) {
      const nx = qt[i + 1] || '';
      return /^[א-ו]$/.test(nx) || (/^[א-ת]$/.test(nx) && qt[i + 2]) ? qt[i] + nx : qt[i];
    }
  }
  return '';
}
const NOISE = new Set(['רחוב', 'רח', 'שדרות', 'שד']);
// ת"א is one word (Tel Aviv), not the letters ת and א
const abbr = (s: string) => String(s || '').replace(/(^|\s)ת["״']א(?=\s|,|$)/g, '$1תל אביב').replace(/(^|\s)י["״']ם(?=\s|,|$)/g, '$1ירושלים');
const toks = (s: string) => abbr(s).replace(/[,.\-"'״׳]/g, ' ').split(/\s+/).filter(Boolean);

type Raw = Omit<AddressResult, 'exact' | 'qNum'>;

async function photon(q: string, signal?: AbortSignal): Promise<Raw[]> {
  // lang=default returns the local (Hebrew) names; without it Photon follows the phone's language
  const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8&lang=default&bbox=${IL_BBOX}`, { signal });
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
  const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=il&accept-language=he&limit=7&q=${encodeURIComponent(q)}`);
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
function rank(q: string, res: Raw[]): AddressResult[] {
  const qt = toks(q).filter(t => !NOISE.has(t)), qNum = typedNum(qt);
  const last = qt[qt.length - 1] || '';
  const numAt = qt.findIndex(t => /^\d/.test(t));
  const typedStreet = (numAt > 0 ? qt.slice(0, numAt) : numAt < 0 ? qt : []).filter(t => !/\d/.test(t));
  const seen = new Set<string>();
  const houses = res.filter(r => r.src === 'city' && qNum && nn(r.housenumber) === nn(qNum));
  const streetOnly = (r: Raw) => r.src !== 'city' && nn(r.housenumber) !== nn(qNum) && houses.some(h =>
    Math.abs(h.lat - r.lat) < 0.03 && Math.abs(h.lng - r.lng) < 0.03
    && toks(r.street || r.line1).filter(t => !NOISE.has(t) && !/\d/.test(t)).some(t => toks(h.street).includes(t)));
  return res.filter(r => hasHebrew(r.line1 + r.line2) && !streetOnly(r))
    .map(r => {
      const l1 = toks(r.line1), l2 = toks(r.line2); let s = 0;
      for (const t of qt) { if (l1.includes(t)) s += 1; if (l2.includes(t)) s += 3; }
      if (qNum && nn(r.housenumber) === nn(qNum)) s += 1;
      if (r.src === 'city') s += 3; // the city's own sign for this number
      // the street as typed: whole (+2), being completed ("עזרא" → "עזרא הסופר", 0), or a different street that only contains the word (-4)
      const st = toks(r.street).filter(t => !/\d/.test(t) && !NOISE.has(t));
      if (st.length && typedStreet.length) {
        if (st.every(t => qt.includes(t))) s += typedStreet.every(t => l2.includes(t) || st.some(w => w.startsWith(t))) ? 2 : -3;
        else if (!typedStreet.every((t, i) => st[i] === t || (i === typedStreet.length - 1 && (st[i] || '').startsWith(t)))) s -= 4;
      }
      // the city still being typed: "ירו" already points to ירושלים
      if (last && !/\d/.test(last) && !l2.includes(last) && l2.some(t => t.startsWith(last))) s += 2;
      return { r: { ...r, exact: !qNum || nn(r.housenumber) === nn(qNum), qNum }, s };
    })
    .sort((a, b) => b.s - a.s).map(x => x.r)
    .filter((r, i, all) => !(r.src === 'city' ? all.slice(0, i) : all)
      .some(c => c.src === 'city' && nn(c.housenumber) === nn(r.housenumber) && near(c, r)))
    .filter(r => { const k = r.line1 + '|' + r.line2; if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, 6);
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
  const n = typedNum(qt), m = n.match(/^(\d+)([א-ת]?)$/);
  const words = qt.filter(t => !/\d/.test(t) && !(m && m[2] && t === m[2]));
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
  const i = qt.findIndex(t => /^\d/.test(t));
  if (i < 0) return [];
  const rest = qt.slice(i + 1);
  if (/^\d+$/.test(qt[i]) && typedNum(qt) !== qt[i]) rest.shift(); // the house letter written apart
  return rest.filter(t => !/\d/.test(t));
}

type Box = [number, number, number, number]; // south, west, north, east
// "קריית" / "קרית", "תל-אביב" / "תל אביב–יפו"
const placeName = (s: string) => toks(s.replace(/[–־]/g, ' ')).join(' ').replace(/יי/g, 'י').replace(/וו/g, 'ו');
const cityCache = new Map<string, Box[]>();
// where the typed city (or one still being typed) lies; empty when it is not a known place
async function cityBoxes(words: string[], typing: boolean, signal?: AbortSignal): Promise<Box[]> {
  const typed = placeName(words.join(' '));
  if (typed.length < 2) return [];
  const key = `${typing}|${typed}`, hit = cityCache.get(key); if (hit) return hit;
  try {
    const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(words.join(' '))}&limit=10&lang=default&bbox=${IL_BBOX}&osm_tag=place`, { signal });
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
async function dataLookup(q: string, boxes: Box[], signal?: AbortSignal): Promise<Raw[]> {
  const qt = toks(q).filter(t => !NOISE.has(t)), m = typedNum(qt).match(/^(\d+)[א-ת]?$/);
  // the street as typed, apostrophes kept: they and quotes are written many ways ("פלמ\"ח", "ר'פארי"), so they match anything
  const words = abbr(q).split(',')[0].split(/\d/)[0].split(/[\s\-–־.]+/)
    .filter(w => w && !NOISE.has(w.replace(/["'״׳]/g, ''))).map(w => w.replace(/["'״׳%_]+/g, '%'));
  if (!m || !words.length || (typedCity(q).length && !boxes.length)) return [];
  const ctrl = new AbortController(); const tm = setTimeout(() => ctrl.abort(), 5000);
  signal?.addEventListener('abort', () => ctrl.abort());
  const ask = async (src: Source, box?: Box): Promise<Raw[]> => {
    const where = [...words.map(x => `${src.street} LIKE '%${x}%'`), `${src.num}=${+m[1]}`].join(' AND ');
    const area = box ? `&geometry=${box[1]},${box[0]},${box[3]},${box[2]}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects` : '';
    const url = `${src.url}/query?f=json&where=${encodeURIComponent(where)}${area}&outSR=4326&returnGeometry=true&resultRecordCount=40&outFields=`
      + encodeURIComponent([src.street, src.num, src.letter, src.town].filter(Boolean).join(','));
    const j = await (await fetch(url, { signal: ctrl.signal })).json();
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
  try {
    const areas = boxes.length ? boxes.slice(0, 3) : [undefined]; // none typed: the whole country
    return (await Promise.all(areas.flatMap(box => SOURCES.map(src => ask(src, box).catch(() => []))))).flat();
  } finally { clearTimeout(tm); }
}

// a city half typed after the number ("עזרא 5 י") confuses the search, so it also runs without that last word;
// the ranking then prefers the city that starts with it
function withoutPartialCity(q: string): string | null {
  const t = toks(q);
  const i = t.findIndex(x => /^\d/.test(x));
  return i >= 0 && t.length > i + 1 && !/\d/.test(t[t.length - 1]) ? t.slice(0, -1).join(' ') : null;
}

// every result gathered, only those in the typed city kept, then ranked
async function search(q: string, maps: Promise<Raw[]>[], typing: boolean, signal?: AbortSignal): Promise<AddressResult[]> {
  const city = typedCity(q);
  const boxes = city.length ? cityBoxes(city, typing, signal) : Promise.resolve<Box[]>([]);
  const [box, tlv, data, found] = await Promise.all([
    boxes, tlvLookup(q, signal), boxes.then(b => dataLookup(q, b, signal)), Promise.all(maps),
  ]);
  const all = [...tlv, ...data, ...found.flat()];
  return rank(q, box.length ? all.filter(r => inBoxes(r, box) && sameTown(r.line2, city)) : all);
}

export async function suggestAddresses(q: string, signal?: AbortSignal): Promise<AddressResult[]> {
  q = abbr(q); // the searches do not know ת"א or י"ם
  const q2 = withoutPartialCity(q);
  return search(q, [photon(q, signal).catch(() => []), ...(q2 ? [photon(q2, signal).catch(() => [])] : [])], true, signal);
}

export async function lookupAddress(q: string): Promise<AddressResult[]> {
  q = abbr(q);
  return search(q, [nominatim(q).catch(() => []), photon(q).catch(() => [])], false);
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
