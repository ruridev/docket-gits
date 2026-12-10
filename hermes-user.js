'use strict';

// The user's own Hermes Agent, as they set it up: docket-gits runs it with their config.yaml (provider, model,
// plugins) and their provider keys, and only reads that setup, to show what will run and to know where a run may
// connect. Nothing here writes to the user's Hermes home, and no key is kept or shown: of .env only the variables the
// run's providers take are read, for that run.
//   - hermesHome: the user's Hermes home (the setting, else Hermes' own rule)
//   - readYaml: the block YAML Hermes writes config.yaml in, read without a YAML package
//   - plan: the model and the exact endpoints of the providers a run uses: loopback ports go straight to the model
//     server, other hosts only through the run's allow-list proxy (hostproxy.js). A provider whose hosts can't be
//     told is refused in the sandbox (unless the user added hosts: hermesHosts), never let out freely
//   - runConfigText: the run's own config.yaml: the user's, without their MCP servers and messaging platforms

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { denyPath } = require('./workspace');
const { endpointOf, extraHosts, findBin } = require('./opencode-user');

const expandHome = (p, home = os.homedir()) => (p.startsWith('~/') ? path.join(home, p.slice(2)) : p);

// The user's own Hermes home: the one set in the settings (hermesHome), else Hermes' own rule: HERMES_HOME, else on
// Windows %LOCALAPPDATA%\hermes (~/AppData/Local/hermes when LOCALAPPDATA is empty), elsewhere ~/.hermes.
// Like Hermes, whether the folder exists doesn't matter
function hermesHome(setting = '', env = process.env, home = os.homedir(), platform = process.platform) {
  const set = denyPath(setting);
  if (set) return expandHome(set, home);
  if (env.HERMES_HOME?.trim()) return path.resolve(env.HERMES_HOME.trim());
  if (platform !== 'win32') return path.join(home, '.hermes');
  return path.join(env.LOCALAPPDATA?.trim() || path.join(home, 'AppData', 'Local'), 'hermes');
}

// Built-in providers (Hermes' own ids) with fixed endpoints: the hosts they call, the env variables they take a key
// from, and the one that moves their address (baseEnv). From Hermes' provider registry (hermes_cli/auth.py)
const PROVIDERS = {
  openrouter: { hosts: ['openrouter.ai'], env: ['OPENROUTER_API_KEY', 'OPENAI_API_KEY'] },
  nous: { hosts: ['inference-api.nousresearch.com', 'portal.nousresearch.com'], env: [] },
  'nous-api': { hosts: ['inference-api.nousresearch.com'], env: ['NOUS_API_KEY'] },
  'openai-codex': { hosts: ['chatgpt.com', 'auth.openai.com'], env: [] },
  'openai-api': { hosts: ['api.openai.com'], env: ['OPENAI_API_KEY'], baseEnv: 'OPENAI_BASE_URL' },
  anthropic: { hosts: ['api.anthropic.com', 'console.anthropic.com'], env: ['ANTHROPIC_API_KEY', 'ANTHROPIC_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'], baseEnv: 'ANTHROPIC_BASE_URL' },
  gemini: { hosts: ['generativelanguage.googleapis.com'], env: ['GOOGLE_API_KEY', 'GEMINI_API_KEY'] },
  zai: { hosts: ['api.z.ai'], env: ['GLM_API_KEY', 'ZAI_API_KEY', 'Z_AI_API_KEY'], baseEnv: 'GLM_BASE_URL' },
  'kimi-coding': { hosts: ['api.moonshot.ai'], env: ['KIMI_API_KEY', 'KIMI_CODING_API_KEY'], baseEnv: 'KIMI_BASE_URL' },
  'kimi-coding-cn': { hosts: ['api.moonshot.cn'], env: ['KIMI_CN_API_KEY'] },
  minimax: { hosts: ['api.minimax.io'], env: ['MINIMAX_API_KEY'], baseEnv: 'MINIMAX_BASE_URL' },
  'minimax-cn': { hosts: ['api.minimaxi.com'], env: ['MINIMAX_CN_API_KEY'], baseEnv: 'MINIMAX_CN_BASE_URL' },
  deepseek: { hosts: ['api.deepseek.com'], env: ['DEEPSEEK_API_KEY'], baseEnv: 'DEEPSEEK_BASE_URL' },
  xai: { hosts: ['api.x.ai'], env: ['XAI_API_KEY'], baseEnv: 'XAI_BASE_URL' },
  nvidia: { hosts: ['integrate.api.nvidia.com'], env: ['NVIDIA_API_KEY'], baseEnv: 'NVIDIA_BASE_URL' },
  'ai-gateway': { hosts: ['ai-gateway.vercel.sh'], env: ['AI_GATEWAY_API_KEY'], baseEnv: 'AI_GATEWAY_BASE_URL' },
  huggingface: { hosts: ['router.huggingface.co'], env: ['HF_TOKEN'], baseEnv: 'HF_BASE_URL' },
  'ollama-cloud': { hosts: ['ollama.com'], env: ['OLLAMA_API_KEY'], baseEnv: 'OLLAMA_BASE_URL' },
  'opencode-zen': { hosts: ['opencode.ai'], env: ['OPENCODE_ZEN_API_KEY'], baseEnv: 'OPENCODE_ZEN_BASE_URL' },
  'opencode-go': { hosts: ['opencode.ai'], env: ['OPENCODE_GO_API_KEY'], baseEnv: 'OPENCODE_GO_BASE_URL' },
  kilocode: { hosts: ['api.kilo.ai'], env: ['KILOCODE_API_KEY'], baseEnv: 'KILOCODE_BASE_URL' },
  arcee: { hosts: ['api.arcee.ai'], env: ['ARCEEAI_API_KEY'], baseEnv: 'ARCEE_BASE_URL' },
  xiaomi: { hosts: ['api.xiaomimimo.com'], env: ['XIAOMI_API_KEY'], baseEnv: 'XIAOMI_BASE_URL' },
  alibaba: { hosts: ['dashscope-intl.aliyuncs.com'], env: ['DASHSCOPE_API_KEY'], baseEnv: 'DASHSCOPE_BASE_URL' },
  lmstudio: { base: 'http://127.0.0.1:1234/v1', env: ['LM_API_KEY'], baseEnv: 'LM_BASE_URL' },
};
// The names of every key variable above: what an "auto" provider may pick from
const ALL_KEYS = [...new Set(Object.values(PROVIDERS).flatMap((p) => [...p.env, ...(p.baseEnv ? [p.baseEnv] : [])]))];

// ---------- config.yaml ----------

// A line without its comment: a # that starts the line or follows a space, outside quotes. A quote opens only where a
// value can start (so the apostrophe in don't is text)
function stripComment(s) {
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (q === '"' && c === '\\') i++;
      else if (c === q) {
        if (q === "'" && s[i + 1] === "'") i++;
        else q = null;
      }
    } else if ((c === '"' || c === "'") && (i === 0 || /[\s[{,:]/.test(s[i - 1]))) q = c;
    else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i);
  }
  return s;
}

// Splits a one-line flow collection's inside at its top-level commas
function splitFlow(s) {
  const parts = [];
  let depth = 0;
  let q = null;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (q === '"' && c === '\\') i++;
      else if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if ('[{'.includes(c)) depth++;
    else if (']}'.includes(c)) depth--;
    else if (c === ',' && depth === 0) {
      parts.push(s.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(s.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

// A mapping key and what follows its colon: a quoted key, or plain text up to the first ": " (or a colon at the end)
const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'#\-[{](?:[^:]|:(?=\S))*?|-(?:[^:\s]|:(?=\S))(?:[^:]|:(?=\S))*?)\s*:(?:\s+(.*)|$)/;
const isItem = (t) => t === '-' || t.startsWith('- ');

function scalar(raw) {
  const s = raw.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length > 1) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length > 1) return s.slice(1, -1).replace(/''/g, "'");
  if (s.startsWith('[') && s.endsWith(']')) return splitFlow(s.slice(1, -1)).map(scalar);
  if (s.startsWith('{') && s.endsWith('}')) {
    return Object.fromEntries(splitFlow(s.slice(1, -1)).map((p) => {
      const m = KEY.exec(p);
      return m ? [scalar(m[1]), m[2] === undefined ? null : scalar(m[2])] : [scalar(p), null];
    }));
  }
  if (/^[&*!]/.test(s)) throw new Error('anchors, aliases and tags are not read');
  if (s === '' || s === '~' || s === 'null' || s === 'Null' || s === 'NULL') return null;
  if (/^(true|True|TRUE|yes|Yes|YES|on|On|ON)$/.test(s)) return true;
  if (/^(false|False|FALSE|no|No|NO|off|Off|OFF)$/.test(s)) return false;
  if (/^[-+]?\d+$/.test(s)) return Number(s);
  if (/^[-+]?(\d+\.\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)) return Number(s);
  return s;
}

/**
 * The block YAML Hermes writes its config.yaml in (ruamel, block style): mappings, sequences, plain and quoted scalars
 * (also over several lines), one-line flow [] and {}, and block scalars (| and >) as text. Anchors, aliases, tags and
 * flow collections over several lines are not read: it throws, and the caller says the config can't be read.
 */
function readYaml(text) {
  const L = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/).map((raw) => {
    const indent = raw.length - raw.trimStart().length;
    const t = stripComment(raw.slice(indent)).trimEnd();
    return { indent, text: t === '---' || t === '...' ? '' : t, raw };
  });
  let i = 0;
  const skip = () => {
    while (i < L.length && !L[i].text) i++;
  };
  const fail = (why) => {
    throw new Error(`config.yaml line ${i + 1}: ${why}`);
  };
  // A scalar, joined with the lines under it (a plain or quoted scalar ruamel wrapped)
  const scalarAt = (first, ind) => {
    const parts = [first];
    for (let j = i; j < L.length && (!L[j].text || L[j].indent > ind); j++) {
      if (!L[j].text) continue;
      parts.push(L[j].text.trim());
      i = j + 1;
    }
    return scalar(parts.join(' '));
  };
  const block = (ind, style) => {
    const lines = [];
    let min = Infinity;
    while (i < L.length && (!L[i].text || L[i].indent > ind)) {
      if (L[i].raw.trim()) min = Math.min(min, L[i].indent);
      lines.push(L[i].raw);
      i++;
    }
    const body = lines.map((l) => l.slice(Math.min(min, l.length))).join('\n').replace(/\n+$/, '');
    return style === '>' ? body.replace(/([^\n])\n(?=[^\n])/g, '$1 ') : body;
  };
  // What a key or an item holds after its colon or dash: rest of the line, else the lines under it
  const value = (rest, ind, atItem = false) => {
    if (rest === '') {
      skip();
      if (i < L.length && (L[i].indent > ind || (!atItem && L[i].indent === ind && isItem(L[i].text)))) return node(L[i].indent);
      return null;
    }
    if (/^[|>][+-]?\d*$/.test(rest)) return block(ind, rest[0]);
    return scalarAt(rest, ind);
  };
  const map = (ind) => {
    const out = {};
    for (skip(); i < L.length && L[i].indent === ind && !isItem(L[i].text); skip()) {
      const m = KEY.exec(L[i].text);
      if (!m) fail('not a key: value line');
      i++;
      out[String(scalar(m[1]))] = value(m[2] ?? '', ind);
    }
    if (i < L.length && L[i].indent > ind) fail('indented more than the lines before it');
    return out;
  };
  const seq = (ind) => {
    const out = [];
    for (skip(); i < L.length && L[i].indent === ind && isItem(L[i].text); skip()) {
      const rest = L[i].text.slice(1).trimStart();
      const at = ind + (L[i].text.length - rest.length);
      // "- key: value" and "- - x": the item's own collection starts on the dash's line
      if (rest && (isItem(rest) || (KEY.test(rest) && !/^[[{]/.test(rest)))) {
        L[i] = { indent: at, text: rest, raw: ' '.repeat(at) + rest };
        out.push(node(at));
      } else {
        i++;
        out.push(value(rest, ind, true));
      }
    }
    return out;
  };
  const node = (ind) => (isItem(L[i].text) ? seq(ind) : map(ind));
  skip();
  if (i >= L.length) return {};
  if (!isItem(L[i].text) && !KEY.test(L[i].text)) return scalar(L.map((l) => l.text).join(' '));
  const doc = node(L[i].indent);
  skip();
  if (i < L.length) fail('not part of the document');
  return doc;
}

/**
 * The run's own config.yaml: the user's text without its top-level mcp_servers (no MCP server in runs, as for Claude
 * and OpenCode runs) and gateway sections (the gateway a run's Hermes starts connects no messaging platform: no bot of
 * the user's logs in from a run). Line by line, so whatever the rest holds stays as the user wrote it.
 */
const CUT = new Set(['mcp_servers', 'gateway']);
function runConfigText(text) {
  const out = [];
  let cutting = false;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    // A key at the start of a line begins a top-level section; a blank line or a "- " item does not. A comment there
    // is kept, wherever it is: it holds no setting
    if (line.startsWith('#')) {
      out.push(line);
      continue;
    }
    if (/^[^\s#-]/.test(line) || /^-[^\s]/.test(line)) {
      const key = /^("[^"]*"|'[^']*'|[^:\s]+)\s*:/.exec(line)?.[1]?.replace(/^["']|["']$/g, '');
      cutting = CUT.has(key);
    }
    if (!cutting) out.push(line);
  }
  return out.join('\n');
}

// ---------- .env ----------

// KEY=VALUE lines (export, quotes and trailing comments as a shell reads them), as Hermes reads its .env
function readDotenv(text) {
  const out = {};
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2];
    if (/^"[\s\S]*"$/.test(v) && v.length > 1) v = v.slice(1, -1).replace(/\\n/g, '\n').replace(/\\(["\\])/g, '$1');
    else if (/^'[\s\S]*'$/.test(v) && v.length > 1) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
}

// ---------- the run's plan ----------

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// Hermes' own name for a configured endpoint (hermes_cli/providers.py custom_provider_slug)
const slug = (name) => String(name || '').trim().toLowerCase().replace(/ /g, '-');
// ${NAME} and $NAME in a section (Hermes expands them in config values)
const refsIn = (v) => [...JSON.stringify(v ?? null).matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g)].map((m) => m[1]);
const expand = (s, vars) => s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, a, b) => vars[a || b] ?? '');

// The model section as a mapping (an older config gives the model as plain text)
function modelSection(config = {}) {
  if (typeof config.model === 'string') return { default: config.model };
  return isObj(config.model) ? config.model : {};
}

// A provider the user set up by name: a key of providers:, or an entry of custom_providers: (custom:<name>)
function namedProvider(id, config = {}) {
  const want = slug(id).replace(/^custom:/, '');
  if (isObj(config.providers)) {
    for (const [key, entry] of Object.entries(config.providers)) if (isObj(entry) && (slug(key) === want || slug(entry.name) === want)) return entry;
  }
  for (const entry of Array.isArray(config.custom_providers) ? config.custom_providers : []) if (isObj(entry) && slug(entry.name) === want) return entry;
  return null;
}

// Where one section (the model, an auxiliary task, a fallback) connects: { endpoints, env: [names], problem }.
// vars: the user's .env over the environment, for the addresses and keys a section takes from them
function sectionEndpoints(section = {}, config = {}, vars = {}) {
  const id = str(section.provider).toLowerCase() || 'auto';
  const names = [...refsIn(section)];
  const endpoints = [];
  const problems = [];
  const at = (url, what) => {
    const e = url && endpointOf(expand(url, vars));
    if (e) endpoints.push(e);
    else problems.push(`The address of ${what} in your Hermes config can't be pinned to one host`);
  };
  for (const k of ['key_env', 'api_key_env']) if (ENV_NAME.test(str(section[k]))) names.push(str(section[k]));
  if (str(section.base_url)) at(str(section.base_url), `provider "${id}"`);
  const named = !PROVIDERS[id] && !['auto', 'custom', 'ollama', 'vllm', 'llamacpp', 'main'].includes(id) ? namedProvider(id, config) : null;
  if (named) {
    names.push(...refsIn(named), ...['key_env', 'api_key_env'].map((k) => str(named[k])).filter((n) => ENV_NAME.test(n)));
    if (str(named.base_url || named.api)) at(str(named.base_url || named.api), `provider "${id}"`);
  }
  const known = PROVIDERS[id];
  if (known) {
    names.push(...known.env, ...(known.baseEnv ? [known.baseEnv] : []));
    const moved = known.baseEnv && str(vars[known.baseEnv]);
    if (moved) at(moved, `provider "${id}" (${known.baseEnv})`);
    else if (known.base) endpoints.push(endpointOf(known.base));
    else endpoints.push(...known.hosts.map((h) => ({ host: h, port: 443 })));
  }
  let problem = problems[0] ? `${problems[0]}, so docket-gits won't run it in the sandbox.` : null;
  if (!problem && !endpoints.length) {
    problem = id === 'auto'
      ? 'Your Hermes config lets Hermes pick its provider (provider: auto) and names no base_url, so docket-gits can\'t tell where a run connects. Set model.provider (and base_url for your own server) in your Hermes config, or add the hosts in the settings.'
      : `docket-gits doesn't know which hosts Hermes provider "${id}" connects to; set its base_url in your Hermes config, or add the hosts in the settings.`;
  }
  return { endpoints, env: names, problem, auto: id === 'auto' && !endpoints.length };
}

/**
 * What a run uses: the model and where its providers connect, from the user's config.yaml. dotenv: the user's .env;
 * env: the environment. settings: { hermesBaseUrl, hermesModel } (the override kept from older settings, used
 * instead when both are set) and hermesHosts (hosts the user lets runs reach besides those docket-gits can tell: with
 * any, a provider that can't be told is not refused, and reaches those). stepModel: a step's own model (-m).
 * Returns { model, provider, override, base, local: [ports], remote: [{ host, port }], keys: { NAME: value }, problem }:
 * keys are the variables the run's providers take (from .env first, as Hermes prefers, then the env), and only those.
 * problem: why it can't run in the sandbox; without the sandbox nothing needs pinning (runmode.js).
 */
function plan({ config = {}, dotenv = {}, env = process.env, settings = {}, stepModel = '' } = {}) {
  const vars = { ...env, ...dotenv };
  const local = new Set();
  const remote = new Map();
  const names = new Set();
  const add = (e) => {
    if (e.local) local.add(e.port);
    else remote.set(`${e.host}:${e.port}`, { host: e.host, port: e.port });
  };
  const extra = extraHosts(settings.hermesHosts);
  for (const e of extra) add(e);
  const problems = [];
  const take = (section, optional = false) => {
    const p = sectionEndpoints(section, config, vars);
    for (const n of p.env) names.add(n);
    if (p.auto) for (const n of ALL_KEYS) names.add(n);
    if (p.problem && !optional) problems.push(p.problem);
    for (const e of p.endpoints) add(e);
  };
  const m = modelSection(config);
  const override = Boolean(settings.hermesBaseUrl && settings.hermesModel);
  let model = str(stepModel);
  let provider = str(m.provider) || 'auto';
  if (override) {
    const e = endpointOf(settings.hermesBaseUrl);
    if (!e?.local) problems.push('The model server kept from earlier settings is not an address on this PC.');
    else add(e);
    model = model || str(settings.hermesModel);
    provider = 'custom';
  } else {
    take(m);
    model = model || str(m.default) || str(m.model);
  }
  // Auxiliary tasks with a provider of their own (vision, compression, ...): "auto" and "main" use the run's own
  for (const task of Object.values(isObj(config.auxiliary) ? config.auxiliary : {})) {
    if (!isObj(task) || task.enabled === false) continue;
    if (str(task.base_url) || !['', 'auto', 'main'].includes(str(task.provider).toLowerCase())) take(task);
  }
  // Fallbacks are reached when they can be told; one that can't is left out, not refused (it is only a fallback)
  const fallbacks = [config.fallback_model, ...(Array.isArray(config.fallback_providers) ? config.fallback_providers : [])];
  for (const f of fallbacks) if (isObj(f)) take(f, true);
  const keys = Object.fromEntries([...names].filter((n) => ENV_NAME.test(n) && str(vars[n])).map((n) => [n, String(vars[n])]));
  const problem = problems.length && !extra.length ? problems[0] : (override && problems[0]) || null;
  return { model: model || null, provider, override, base: override ? settings.hermesBaseUrl : null, local: [...local], remote: [...remote.values()], keys, problem };
}

// ---------- the user's Hermes home ----------

// What of the user's Hermes home a run reads: its credentials (auth.json, read-only, linked in the run's home), its
// plugins (read-only, linked) and the Hermes install the Windows and Unix installers put in the home (code the run
// executes). config.yaml is given as the run's own copy (runConfigText) and .env not at all
const KEEP = ['auth.json', 'plugins', 'hermes-agent', 'bin', 'node'];

// Everything else of the user's Hermes home: listed as its entries now, as runs can't read them (sessions, memories,
// state, logs, .env, config.yaml, skills, ...). bin: the hermes being run; the entry it is in stays readable too
function hiddenUserHermes(home, bin = null) {
  let entries = [];
  try {
    entries = fs.readdirSync(home);
  } catch {}
  let binEntry = null;
  try {
    const rel = path.relative(fs.realpathSync(home), fs.realpathSync(bin));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) binEntry = rel.split(/[\\/]/)[0];
  } catch {}
  return entries.filter((n) => !KEEP.includes(n) && n !== binEntry).map((n) => path.join(home, n));
}

/** Everything about the user's Hermes for the settings and a run: { home, bin, file, text, config, error, dotenv }. */
function read(settings = {}, env = process.env, home = os.homedir()) {
  const dir = hermesHome(settings.hermesHome, env, home);
  const file = path.join(dir, 'config.yaml');
  let text = null;
  let config = {};
  let error = null;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {}
  if (text !== null) {
    try {
      const v = readYaml(text);
      config = isObj(v) ? v : {};
    } catch (e) {
      error = e.message;
    }
  }
  let dotenv = {};
  try {
    dotenv = readDotenv(fs.readFileSync(path.join(dir, '.env'), 'utf8'));
  } catch {}
  return { home: dir, bin: findBin(settings.hermesBin || 'hermes', env), file: text === null ? null : file, text, config, error, dotenv };
}

// The plan of the user's Hermes as read; a config that can't be read can't be pinned either
function planOf(u, { settings = {}, stepModel = '', env = process.env } = {}) {
  const p = plan({ config: u.config, dotenv: u.dotenv, env, settings, stepModel });
  return u.error && !p.override ? { ...p, problem: `Your Hermes config.yaml can't be read here (${u.error}), so docket-gits can't tell where a run connects.` } : p;
}

const mcpNames = (config = {}) => Object.keys(isObj(config.mcp_servers) ? config.mcp_servers : {});
const pluginNames = (config = {}) => (Array.isArray(config.plugins?.enabled) ? config.plugins.enabled.map(str).filter(Boolean) : []);

/** For the settings: what will run, shown to the user. Never a key, nor a path beyond the user's own home as ~. */
function describe(settings = {}, env = process.env, home = os.homedir(), fence = require('./runmode').sandboxHere()) {
  const u = read(settings, env, home);
  const p = planOf(u, { settings, env });
  const tilde = (f) => (f && f.startsWith(home) ? `~${f.slice(home.length).replaceAll('\\', '/')}` : f);
  return {
    bin: tilde(u.bin), found: Boolean(u.bin), file: tilde(u.file), error: u.error, model: p.model, provider: p.provider, override: p.override,
    local: p.local, remote: p.remote.map((r) => `${r.host}${r.port === 443 ? '' : `:${r.port}`}`),
    mcp: mcpNames(u.config), plugins: pluginNames(u.config), problem: (fence && p.problem) || null,
  };
}

/**
 * Settings of before docket-gits used the user's Hermes as it is: a model server address and a model of its own. If
 * they name what the user's Hermes uses already (the same address and model), they are dropped; else they stay as an
 * override, which runs use instead. Returns { saved, moved: 'dropped' | 'kept' | null }.
 */
function migrateOld(saved, u) {
  if (!saved?.hermesBaseUrl && !saved?.hermesModel) return { saved, moved: null };
  const { hermesBaseUrl: _b, hermesModel: _m, ...rest } = saved;
  const dropped = { saved: { ...rest, hermesMoved: 'dropped' }, moved: 'dropped' };
  if (!saved.hermesBaseUrl || !saved.hermesModel) return dropped;
  const m = modelSection(u.config);
  const norm = (x) => String(x || '').trim().replace(/\/+$/, '').replace(/\/v1$/, '').replace('localhost', '127.0.0.1');
  const same = (str(m.default) || str(m.model)) === saved.hermesModel && str(m.base_url) && norm(m.base_url) === norm(saved.hermesBaseUrl);
  return same ? dropped : { saved: { ...saved, hermesMoved: 'kept' }, moved: 'kept' };
}

module.exports = { PROVIDERS, hermesHome, readYaml, runConfigText, readDotenv, sectionEndpoints, plan, planOf, hiddenUserHermes, read, describe, migrateOld, mcpNames, pluginNames, KEEP };
