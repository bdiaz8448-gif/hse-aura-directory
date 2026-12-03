/**
 * AURA HSE Directory - Save to Contacts cards (Cloudflare Worker: aura-cards)
 *
 * The directory is members-only. The contact cards used to be public files on
 * GitHub (/c/<id>.vcf). Now a card is built here, on request, only for someone
 * who is signed in.
 *
 * GET /c/<contactId>.vcf?t=<Firebase ID token>
 *
 * The token is passed straight to Firestore. Firestore checks it and applies
 * the directory's security rules, so this worker never decides who is allowed:
 * if the rules say no, Firestore says no and no card is returned. Nothing is
 * stored here and no secret is needed.
 *
 * A plain https link is still what the phone follows, which is the one method
 * that works on every device (iPhone Safari shows "Add to Contacts").
 */

const PROJECT = 'aura-hse-directory';
const DOCS = 'https://firestore.googleapis.com/v1/projects/' + PROJECT + '/databases/(default)/documents/contacts/';

function esc(s) {
  s = s == null ? '' : String(s);
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\n/g, '\\n');
}

const PRE = /^(dr|mr|mrs|ms|miss|prof|rev|fr)$/i;
const SUF = /^(jr|sr|ii|iii|iv|md|phd|pe|csp|chst|esq)$/i;

function splitName(full) {
  const raw = (full || '').trim();
  let nick = '';
  let s = raw;
  let m = s.match(/["\u201c\u201d']([^"\u201c\u201d']+)["\u201c\u201d']/);
  if (m) { nick = m[1]; s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length); }
  m = s.match(/\(([^)]+)\)/);
  if (m) { if (!nick) nick = m[1]; s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length); }
  s = s.replace(/,\s*/g, ' ').replace(/\s+/g, ' ').trim();
  const parts = s.split(' ').filter(Boolean);
  let prefix = '', suffix = '';
  if (parts.length > 1 && PRE.test(parts[0].replace(/\.$/, ''))) prefix = parts.shift();
  while (parts.length > 1 && SUF.test(parts[parts.length - 1].replace(/\.$/, ''))) {
    suffix = parts.pop() + (suffix ? ' ' + suffix : '');
  }
  let given = '', middle = '', family = '';
  if (parts.length === 1) given = parts[0];
  else if (parts.length > 1) {
    given = parts[0]; family = parts[parts.length - 1];
    if (parts.length > 2) middle = parts.slice(1, -1).join(' ');
  } else family = raw;
  return { given, middle, family, prefix, suffix, nick, disp: raw };
}

function vcard(c) {
  const n = splitName(c.name);
  const L = ['BEGIN:VCARD', 'VERSION:3.0'];
  L.push('N:' + [n.family, n.given, n.middle, n.prefix, n.suffix].map(esc).join(';'));
  L.push('FN:' + esc(n.disp));
  if (n.nick) L.push('NICKNAME:' + esc(n.nick));
  if (c.company) L.push('ORG:' + esc(c.company));
  if (c.role) L.push('TITLE:' + esc(c.role));
  [['cellPhone', 'CELL'], ['officePhone', 'WORK']].forEach(function (kt) {
    const v = c[kt[0]] || '';
    if (/\d/.test(v)) v.split('/').forEach(function (part) {
      if (/\d/.test(part)) L.push('TEL;TYPE=' + kt[1] + ',VOICE:' + esc(part.trim()));
    });
  });
  if (c.email) L.push('EMAIL;TYPE=INTERNET,WORK:' + esc(c.email));
  if (c.trailer) L.push('NOTE:' + esc('Trailer/office: ' + c.trailer));
  L.push('END:VCARD');
  return L.join('\r\n') + '\r\n';
}

function plain(obj) {
  const out = {};
  const f = (obj && obj.fields) || {};
  Object.keys(f).forEach(function (k) {
    const v = f[k];
    if ('stringValue' in v) out[k] = v.stringValue;
    else if ('integerValue' in v) out[k] = String(v.integerValue);
    else if ('doubleValue' in v) out[k] = String(v.doubleValue);
  });
  return out;
}

function page(status, msg) {
  const html = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>HSE Directory</title><body style="background:#0b0d10;color:#fff;font:17px -apple-system,Segoe UI,sans-serif;padding:28px;line-height:1.5">'
    + '<h2 style="margin:0 0 10px">HSE Directory</h2><p>' + msg + '</p>'
    + '<p><a style="color:#00d4ff" href="https://bdiaz8448-gif.github.io/hse-aura-directory/">Back to the directory</a></p></body>';
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'GET' && request.method !== 'HEAD') return page(405, 'Not allowed.');
    const m = url.pathname.match(/^\/c\/([A-Za-z0-9_\-]{1,120})\.vcf$/);
    if (!m) return page(404, 'Not found.');
    const token = url.searchParams.get('t') || '';
    if (!/^[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+$/.test(token)) {
      return page(401, 'Please open the directory and sign in, then tap Save to Contacts again.');
    }
    let r;
    try {
      r = await fetch(DOCS + encodeURIComponent(m[1]), { headers: { Authorization: 'Bearer ' + token } });
    } catch (e) {
      return page(502, 'Could not reach the directory. Check your signal and try again.');
    }
    if (r.status === 401 || r.status === 403) {
      return page(403, 'Your sign-in has expired or you do not have access. Open the directory, sign in, and tap Save to Contacts again.');
    }
    if (r.status === 404) return page(404, 'This person is no longer in the directory.');
    if (!r.ok) return page(502, 'Could not load this contact. Try again in a moment.');
    const c = plain(await r.json());
    if (!c.name) return page(404, 'This person is no longer in the directory.');
    const fname = (c.name.replace(/[^A-Za-z0-9 \-]/g, '').trim().replace(/\s+/g, '_') || 'contact') + '.vcf';
    return new Response(request.method === 'HEAD' ? null : vcard(c), {
      status: 200,
      headers: {
        'Content-Type': 'text/x-vcard; charset=utf-8',
        'Content-Disposition': 'inline; filename="' + fname + '"',
        'Cache-Control': 'private, no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex'
      }
    });
  }
};
