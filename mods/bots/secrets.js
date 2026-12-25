// Known forms of keys and passwords, hidden in what is handed on (history.js's export). Patterns find
// what has a shape: a password said in plain words has none, so whoever shares a file still reads it.
// A form that is also ordinary text (`key=Return`, "Basic authentication", "Password: see below") is
// left alone, unless what stands there looks like a secret.

export const HIDDEN = "[hidden]";

// Not a value: a variable, a blank to fill in, a mark, or a word that only says something about one.
const nothing = (v) => !v || /^[$<{%[(…]/.test(v) || /^([*x.•-]+|true|false|null|none|undefined|yes|no|required|optional)$/i.test(v);
// Digits, capitals inside, or signs: not a word of a sentence, nor a path.
const secretish = (v) => v.length >= 6 && !nothing(v) && !/^[/.]/.test(v) && (/\d/.test(v) || /[a-z][A-Z]/.test(v) || /[+=_~!@#%^&*]/.test(v));

const NOT_ONE = /^(type|name|url|uri|path|file|dir|id|limit|count|length|field|env|var|expiry|expires|ttl|endpoint|header|required)$/;
// Is this what a password or a key is called? `max_tokens`, `tokenizer`, `PWD` and `key` are not.
function secretName(name) {
  const parts = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[_-]+/).filter(Boolean);
  if (!parts.length || NOT_ONE.test(parts[parts.length - 1])) return false;
  return parts.some((p, i) => /(password|passwd|passphrase|secret|token|apikey|accesskey|secretkey|signature|credentials?)$/.test(p) || p === "sig"
    || (p === "pwd" && i > 0) || (p === "key" && /^(api|access|private|secret)$/.test(parts[i - 1] ?? "")));
}
// (A bare value goes on over an "&" of its own, not over one that begins the next parameter.)
// NAME=value, NAME: "value", "name": "value", and a header `X-API-Key: value`.
const PAIR = /(?<![\w-])([\w-]{0,60}(?:pass|secret|token|key|sig|credential|pwd)[\w-]{0,60})(["']?)([ \t]*[:=][ \t]*)(?:(["'])((?:\\.|(?!\4)[^\\\n])*)\4|((?:[^\s"'&;,\\<>)}\]]|&(?![\w.-]*=|&|\s|$))+))/gi;
const pair = (all, name, close, sep, quote, quoted, bare) => {
  if (!secretName(name)) return all;
  const lead = `${name}${close}${sep}`;
  if (quote) return quoted.length >= 4 && !nothing(quoted) ? `${lead}${quote}${HIDDEN}${quote}` : all;
  // (An environment variable's value is one, whatever it looks like.)
  const env = sep === "=" && /^[A-Z0-9_]+$/.test(name) && bare.length >= 4 && !nothing(bare);
  return env || secretish(bare) ? `${lead}${HIDDEN}` : all;
};

// (Every repeat that is tried at each place of a text is bounded: a long pasted line must not hang.)
// [pattern, whether what it found is one]. $1 stays, $2 is hidden.
const AFTER = [
  // "Mật khẩu: x", "mat khau là x", "pass: x": the whole word after it, signs and all.
  [/((?:m[ậạâa]t[ \t]+kh[ẩâa]u|(?<![\w-])pass(?![\w-]))["']?(?:[ \t]+là(?![\p{L}])|[ \t]*[:=])[ \t]*["']?)((?:[^\s"',;&]|&(?![\w.-]*=|&|\s|$))+)/giu, secretish],
  [/(\bauthorization["']?[ \t]*[:=][ \t]*["']?(?:bearer|basic|token|apikey|digest)[ \t]+)([^\s"'\\,;]+)/gi, (v) => !nothing(v) && v.length >= 6],
  [/(\bauthorization["']?[ \t]*[:=][ \t]*["']?)([^\s"'\\,;]+)/gi, secretish],
  [/(\b(?:bearer|basic)[ \t]+)([\w.~+/=-]{8,})/gi, secretish],
  // Flags, and programs that take a password in their own way.
  [/((?:^|[ \t])--(?:password|passwd|token|secret|api-key|apikey|client-secret|access-token|auth-token)[ \t]+["']?)([^\s"']+)/gim, secretish],
  [/(\bsshpass[ \t]+-p[ \t]*["']?)([^\s"']+)/g, (v) => !nothing(v)],
  [/(\b(?:mysql|mysqldump|mariadb)\b[^\n|;&]{0,200}?[ \t]-p)([^\s"'-][^\s"']*)/g, (v) => !nothing(v)],
  [/(\bcurl\b[^\n|;&]{0,200}?[ \t](?:-u|--user)[ \t=]*["']?[^\s"':]+:)([^\s"']+)/g, (v) => !nothing(v)],
  [/((?:^|[ \t])(?:-u|--user)[ \t=]+["']?[^\s"':]+:)([^\s"']+)/gm, secretish],
  [/((?:login|token|password|passwd)[^\n]{0,200}?<<<[ \t]*["']?)([^\s"']+)/gi, (v) => !nothing(v)],
  [/(\becho[ \t]+(?:-n[ \t]+)?["']?)([^\s"'|]+)(?=["']?[ \t]*\|[^\n]{0,200}(?:password-stdin|with-token))/g, (v) => !nothing(v), 230],
  // In the address of a request.
  [/([?&](?:key|sig|signature|auth|access_token|api_key|apikey|token)=)([^&\s"'#\\]+)/gi, secretish],
];

// Name and password, or a key, in front of a host.
const USER_PASS = /([a-z][a-z0-9+.-]{0,30}:\/\/)[^/\s:@"']+:[^/\s@"']+@/gi;
const USER = /([a-z][a-z0-9+.-]{0,30}:\/\/)([^/\s:@"']+)@/gi;
// Keys that say what they are.
const SHAPED = /\b(?:sk-(?=[\w-]*\d)[\w-]{6,}|gh[pousr]_\w{6,}|github_pat_\w{6,}|glpat-[\w-]{12,}|xox[abeoprs]-[\w-]{6,}|(?:AKIA|ASIA)[0-9A-Z]{12,}|AIza[\w-]{30,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{30,}|eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,})/g;

// What may still turn out to be one past the end of the text looked at: a quoted value with no end yet,
// a name in front of a host with no "@" yet, and what `echo` says before it is known where it goes.
const OPEN_QUOTE = /(?<![\w-])([\w-]{0,60}(?:pass|secret|token|key|sig|credential|pwd)[\w-]{0,60})["']?[ \t]*[:=][ \t]*(["'])(?:\\.|(?!\2)[^\\\n])*\\?$/gi;
const OPEN_HOST = /:\/\/[^/\s@"']*$/g;
const OPEN_ECHO = /\becho[ \t]+(?:-n[ \t]+)?["']?[^\s"'|]*["']?[ \t]*(?:\|[^\n]{0,200})?$/g;

/**
 * Where a pattern of `hide` finds something in `text`, the start of a longer one, whether or not it
 * turns out to be a secret: [[from, to]]. A long text is cut into pieces only outside these, so that
 * the pieces hide what the whole would.
 */
export function finds(text) {
  const out = [];
  for (const [pattern, reach = 0] of [[USER_PASS], [USER], [SHAPED], ...AFTER.map(([p, , far]) => [p, far]), [PAIR]]) {
    for (const m of text.matchAll(pattern)) out.push([m.index, m.index + m[0].length + reach]);
  }
  for (const m of text.matchAll(OPEN_QUOTE)) if (secretName(m[1])) out.push([m.index, Infinity]);
  for (const m of text.matchAll(OPEN_HOST)) out.push([Math.max(0, m.index - 31), Infinity]);
  for (const m of text.matchAll(OPEN_ECHO)) out.push([m.index, Infinity]);
  return out;
}

/** The one find that goes over lines, a private key: a text to be hidden in pieces is rid of it first. */
export const hideKeys = (text) => String(text ?? "").replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, HIDDEN);

export function hide(text) {
  let out = hideKeys(text)
    .replace(USER_PASS, `$1${HIDDEN}@`)
    .replace(USER, (all, lead, user) => (user.length >= 8 && /\d/.test(user) && /[a-z]/i.test(user) ? `${lead}${HIDDEN}@` : all))
    .replace(SHAPED, HIDDEN);
  for (const [pattern, is] of AFTER) out = out.replace(pattern, (all, lead, v) => (v !== HIDDEN && is(v) ? `${lead}${HIDDEN}` : all));
  return out.replace(PAIR, pair);
}
