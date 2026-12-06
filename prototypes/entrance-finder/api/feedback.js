// Feedback from the map: "how much did the map help?", an optional note, and what the map showed for the address.
//
// Every answer is kept in the map's Redis (the same Upstash store as the HERE counter): the last 2,000, in the list
// "feedback". It is also sent by email through Resend when the project has RESEND_API_KEY and FEEDBACK_EMAIL;
// without them nothing is lost, the answers wait in the list.
// At most 10 answers an hour from one address, so the form cannot be used to flood the mailbox.
const ALLOWED = [
  'https://entrance-finder-ten.vercel.app',
  'https://entrance-finder-v2.vercel.app',
  'http://localhost:4300',
  'http://localhost:4301',
];
const RATINGS = { good: '👍 עזרה', mid: '🤏 עזרה חלקית', bad: '👎 לא עזרה' };

const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');

async function redis(commands) {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  try {
    const r = await fetch(`${url}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands),
    });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

module.exports = async function handler(req, res) {
  const origin = req.headers.origin || '';
  if (ALLOWED.includes(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  if (origin && !ALLOWED.includes(origin)) return res.status(403).json({ ok: false });

  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = null; } }
  if (!b || !RATINGS[b.rating]) return res.status(400).json({ ok: false, reason: 'rating' });

  const item = {
    at: new Date().toISOString(),
    rating: b.rating,
    text: str(b.text, 1000),
    address: str(b.address, 200),
    shown: str(b.shown, 200),
    note: str(b.note, 300),
    building: b.building === true,
    ll: /^-?\d{1,3}\.\d+,-?\d{1,3}\.\d+$/.test(str(b.ll, 40)) ? str(b.ll, 40) : '',
    embed: b.embed === true,
    night: b.night === true,
    ua: str(req.headers['user-agent'] || '', 200),
  };

  // one hour's count for this address, and the answer itself
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const hourKey = `feedback-rate:${ip}:${new Date().toISOString().slice(0, 13)}`;
  const kept = await redis([
    ['INCR', hourKey], ['EXPIRE', hourKey, 3600],
  ]);
  const count = kept ? Number((kept[0] || {}).result) : 0;
  if (count > 10) return res.status(429).json({ ok: false, reason: 'rate' });
  const saved = !!(await redis([['LPUSH', 'feedback', JSON.stringify(item)], ['LTRIM', 'feedback', 0, 1999]]));

  let emailed = false;
  const key = process.env.RESEND_API_KEY, to = process.env.FEEDBACK_EMAIL;
  if (key && to) {
    const row = (k, v) => (v ? `<tr><td style="color:#66727f;padding:3px 12px 3px 0;white-space:nowrap">${k}</td><td style="padding:3px 0">${v}</td></tr>` : '');
    const map = item.ll ? `<a href="https://entrance-finder-ten.vercel.app/?ll=${item.ll}&q=${encodeURIComponent(item.address)}">פתיחה במפה</a>` : '';
    const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5">
<p style="font-size:20px;margin:0 0 8px"><b>${esc(RATINGS[item.rating])}</b></p>
${item.text ? `<p style="background:#f1f4f8;border-radius:8px;padding:10px 12px;margin:0 0 12px;white-space:pre-wrap">${esc(item.text)}</p>` : '<p style="color:#66727f;margin:0 0 12px">בלי הערה</p>'}
<table style="border-collapse:collapse">
${row('כתובת', esc(item.address))}
${row('מה המפה הראתה', esc(item.shown))}
${row('הודעה במפה', esc(item.note))}
${row('בניין סומן באדום', item.building ? 'כן' : 'לא')}
${row('מאיפה', item.embed ? 'מתוך האפליקציה' : 'האתר של המפה')}
${row('קישור', map)}
${row('מכשיר', esc(item.ua))}
${row('זמן', esc(item.at))}
</table></div>`;
    try {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: 'onboarding@resend.dev',
          to,
          subject: `משוב על המפה: ${RATINGS[item.rating]}${item.address ? ` · ${item.address}` : ''}`.slice(0, 150),
          html,
        }),
      });
      emailed = r.ok;
      if (!r.ok) console.error('resend', r.status, await r.text());
    } catch (e) {
      console.error('resend', e);
    }
  }

  if (!saved && !emailed) return res.status(503).json({ ok: false, reason: 'nowhere' });
  return res.status(200).json({ ok: true, saved, emailed });
};
