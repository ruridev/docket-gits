'use strict';

// The user's own OpenCode, as they set it up: docket-gits runs it as it is (any provider: a model server on this PC,
// OpenRouter, Anthropic, ...) and only reads its setup, to show what will run and to know where a run may connect.
// Nothing here writes to the user's OpenCode folders, and no key is ever kept: of the credentials (auth.json) only the
// providers' names and kinds are read, and of the env only the names of the variables a provider takes.
//   - findBin: the `opencode` the settings name, or the first on PATH; version: what it says it is (`--version`)
//   - userConfig: the global config as OpenCode merges it (config.json, opencode.json, opencode.jsonc in its config
//     folder, then OPENCODE_CONFIG and OPENCODE_CONFIG_DIR); a repository's own config is never read
//   - plan: the model a run uses (the config's, a step's own, or the override kept from older settings) and the exact
//     endpoints its providers call: loopback ports go straight to the model server, other hosts only through the
//     run's allow-list proxy (hostproxy.js). A provider whose hosts can't be told is refused, never let out freely

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

// The OpenCode versions docket-gits was checked with (the hiding of a repository's OpenCode files is the OS sandbox's,
// so it doesn't depend on the version). Another version still runs; the settings say it wasn't checked
const CHECKED = ['1.19.6', '2.5.1'];

// Built-in providers (models.dev ids) that need no address in the config: the hosts they call and the env variables
// they take a key from. oauth: more hosts when the user signed in with an account instead of a key
const PROVIDERS = {
  anthropic: { hosts: ['api.anthropic.com'], env: ['ANTHROPIC_API_KEY'], oauth: ['console.anthropic.com'] },
  openai: { hosts: ['api.openai.com'], env: ['OPENAI_API_KEY'], oauth: ['chatgpt.com', 'auth.openai.com'] },
  openrouter: { hosts: ['openrouter.ai'], env: ['OPENROUTER_API_KEY'] },
  google: { hosts: ['generativelanguage.googleapis.com'], env: ['GOOGLE_GENERATIVE_AI_API_KEY', 'GEMINI_API_KEY'] },
  groq: { hosts: ['api.groq.com'], env: ['GROQ_API_KEY'] },
  mistral: { hosts: ['api.mistral.ai'], env: ['MISTRAL_API_KEY'] },
  deepseek: { hosts: ['api.deepseek.com'], env: ['DEEPSEEK_API_KEY'] },
  xai: { hosts: ['api.x.ai'], env: ['XAI_API_KEY'] },
  togetherai: { hosts: ['api.together.xyz'], env: ['TOGETHER_AI_API_KEY', 'TOGETHER_API_KEY'] },
  'fireworks-ai': { hosts: ['api.fireworks.ai'], env: ['FIREWORKS_API_KEY'] },
  cerebras: { hosts: ['api.cerebras.ai'], env: ['CEREBRAS_API_KEY'] },
  deepinfra: { hosts: ['api.deepinfra.com'], env: ['DEEPINFRA_API_KEY'] },
  perplexity: { hosts: ['api.perplexity.ai'], env: ['PERPLEXITY_API_KEY'] },
  huggingface: { hosts: ['router.huggingface.co'], env: ['HF_TOKEN'] },
  moonshotai: { hosts: ['api.moonshot.ai'], env: ['MOONSHOT_API_KEY'] },
  opencode: { hosts: ['opencode.ai'], env: ['OPENCODE_API_KEY'] },
  'github-copilot': { hosts: ['api.githubcopilot.com', 'api.github.com'], env: [] },
  lmstudio: { base: 'http://127.0.0.1:1234/v1', env: [] },
  azure: { env: ['AZURE_API_KEY', 'AZURE_RESOURCE_NAME'], hostOf: (opts, env) => {
    const name = opts.resourceName || env.AZURE_RESOURCE_NAME;
    return name && /^[a-z0-9-]{1,64}$/i.test(name) ? [`${name}.openai.azure.com`] : null;
  } },
  'amazon-bedrock': { env: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_REGION', 'AWS_BEARER_TOKEN_BEDROCK'], hostOf: (opts, env) => {
    const region = opts.region || env.AWS_REGION || 'us-east-1';
    return /^[a-z0-9-]{1,32}$/.test(region) ? [`bedrock-runtime.${region}.amazonaws.com`] : null;
  } },
};

const xdg = (env, name, home, fallback) => (env[name]?.trim() ? path.resolve(env[name].trim()) : path.join(home, ...fallback));
// The folders OpenCode itself uses (xdg-basedir, the same on every OS, Windows included)
const configBase = (env = process.env, home = os.homedir()) => xdg(env, 'XDG_CONFIG_HOME', home, ['.config']);
const configDir = (env = process.env, home = os.homedir()) => path.join(configBase(env, home), 'opencode');
const dataDir = (env = process.env, home = os.homedir()) => path.join(xdg(env, 'XDG_DATA_HOME', home, ['.local', 'share']), 'opencode');
const cacheDir = (env = process.env, home = os.homedir()) => path.join(xdg(env, 'XDG_CACHE_HOME', home, ['.cache']), 'opencode');
const stateDir = (env = process.env, home = os.homedir()) => path.join(xdg(env, 'XDG_STATE_HOME', home, ['.local', 'state']), 'opencode');
const authFile = (env = process.env, home = os.homedir()) => path.join(dataDir(env, home), 'auth.json');

// JSON with comments and trailing commas (OpenCode's .jsonc, and comments it allows in .json too)
function parseJsonc(text) {
  let out = '';
  for (let i = 0, s = String(text); i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1;
      out += s.slice(i, j + 1);
      i = j;
    } else if (c === '/' && s[i + 1] === '/') {
      while (i < s.length && s[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && s[i + 1] === '*') {
      const end = s.indexOf('*/', i + 2);
      i = end < 0 ? s.length : end + 1;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function merge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = isObj(v) && isObj(a[k]) ? merge(a[k], v) : v;
  return out;
}

/**
 * The user's global OpenCode config, merged as OpenCode merges it. { config, files: the files read, errors: [file] }.
 * Reads only; a file that can't be parsed is named in errors and skipped.
 */
function userConfig(env = process.env, home = os.homedir()) {
  const dir = configDir(env, home);
  const files = [...['config.json', 'opencode.json', 'opencode.jsonc'].map((f) => path.join(dir, f)),
    ...(env.OPENCODE_CONFIG?.trim() ? [path.resolve(env.OPENCODE_CONFIG.trim())] : []),
    ...(env.OPENCODE_CONFIG_DIR?.trim() ? ['opencode.json', 'opencode.jsonc'].map((f) => path.join(path.resolve(env.OPENCODE_CONFIG_DIR.trim()), f)) : [])];
  let config = {};
  const read = [];
  const errors = [];
  for (const f of files) {
    let text;
    try {
      text = fs.readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    try {
      const v = parseJsonc(text);
      if (isObj(v)) config = merge(config, v);
      read.push(f);
    } catch {
      errors.push(f);
    }
  }
  return { config, files: read, errors };
}

// The providers the user signed in to with `opencode auth login`: { id: kind } (api, oauth, wellknown, ...). The keys
// themselves are never kept. wellknown: the address of the organization's remote config, which OpenCode fetches
function authKinds(env = process.env, home = os.homedir()) {
  try {
    const all = JSON.parse(fs.readFileSync(authFile(env, home), 'utf8'));
    if (!isObj(all)) return {};
    return Object.fromEntries(Object.entries(all).filter(([, v]) => isObj(v)).map(([id, v]) => [id, String(v.type || '')]));
  } catch {
    return {};
  }
}
function wellknownHosts(env = process.env, home = os.homedir()) {
  try {
    const all = JSON.parse(fs.readFileSync(authFile(env, home), 'utf8'));
    return Object.entries(all).filter(([, v]) => isObj(v) && v.type === 'wellknown').flatMap(([id]) => {
      try {
        return [new URL(/^https?:\/\//.test(id) ? id : `https://${id}`)];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

// The value of an {env:NAME} in the config, else the text; null for a {file:...} (not an address docket-gits reads)
function substitute(v, env) {
  if (typeof v !== 'string') return null;
  if (/\{file:/.test(v)) return null;
  return v.replace(/\{env:([^}]+)\}/g, (m, k) => env[k.trim()] ?? '');
}
const envNames = (v) => [...JSON.stringify(v ?? null).matchAll(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g)].map((m) => m[1]);

const LOOPBACK = /^(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|localhost|\[::1\]|::1)$/i;

// One endpoint of an address: { local: true, port } on this PC, else { host, port } (always the port the address
// names, or the scheme's). null: not an address
function endpointOf(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(u.protocol) || !u.hostname) return null;
  const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
  return LOOPBACK.test(u.hostname) ? { local: true, port } : { host: u.hostname.toLowerCase(), port };
}

const MODEL_REF = /^[\w.@-]+\/\S{1,200}$/;

// The hosts the user added in the settings (opencodeHosts: host or host:port, 443 by default) as endpoints
const HOST_ENTRY = /^[a-z0-9.-]{1,253}(:\d{1,5})?$/i;
const extraHosts = (list) => (Array.isArray(list) ? list : []).map((h) => String(h).trim()).filter((h) => HOST_ENTRY.test(h)).map((h) => endpointOf(`https://${h}`)).filter(Boolean);

// Where provider id connects, from the user's config or what docket-gits knows of it: { endpoints, env, problem }
function providerEndpoints(id, config = {}, auth = {}, env = process.env) {
  const own = isObj(config.provider?.[id]) ? config.provider[id] : {};
  const opts = isObj(own.options) ? own.options : {};
  const known = PROVIDERS[id];
  const names = [...envNames(own), ...(known?.env || []), ...(Array.isArray(own.env) ? own.env.filter((n) => typeof n === 'string' && /^[A-Za-z_]\w*$/.test(n)) : [])];
  const done = (endpoints, problem = null) => ({ endpoints, env: [...new Set(names)], problem });
  const set = opts.baseURL ?? own.api;
  if (set !== undefined) {
    const url = substitute(set, env);
    const e = url && endpointOf(url);
    return e ? done([e]) : done([], `The address of provider "${id}" in your OpenCode config can't be pinned to one host (${url === null ? 'it is read from a file' : 'not an http(s) address'}), so docket-gits won't run it.`);
  }
  if (known?.base) return done([endpointOf(known.base)]);
  if (known?.hosts) return done([...known.hosts, ...(auth[id] === 'oauth' ? known.oauth || [] : [])].map((h) => ({ host: h, port: 443 })));
  if (known?.hostOf) {
    const hosts = known.hostOf(opts, env);
    return hosts ? done(hosts.map((h) => ({ host: h, port: 443 }))) : done([], `docket-gits can't tell which host provider "${id}" connects to; set its options.baseURL (or its region / resource name) in your OpenCode config.`);
  }
  return done([], `docket-gits doesn't know which hosts provider "${id}" connects to; set its options.baseURL in your OpenCode config to run it here.`);
}

// The providers OpenCode may pick its own default model from when the config names none: those the user signed in
// to or has a key for in the env, those the config sets up, and OpenCode's own free models (provider opencode) unless
// turned off. docket-gits doesn't guess which one OpenCode picks: a run may reach any of them
function defaultProviders(config = {}, auth = {}, env = process.env) {
  const ids = new Set(Object.keys(auth).filter((id) => !/^https?:/.test(id)));
  for (const [id, p] of Object.entries(PROVIDERS)) if (p.env.some((n) => env[n])) ids.add(id);
  for (const id of Object.keys(isObj(config.provider) ? config.provider : {})) ids.add(id);
  if (!env.OPENCODE_DISABLE_FREE_MODELS) ids.add('opencode');
  const off = new Set(Array.isArray(config.disabled_providers) ? config.disabled_providers : []);
  const only = Array.isArray(config.enabled_providers) ? new Set(config.enabled_providers) : null;
  return [...ids].filter((id) => !off.has(id) && (!only || only.has(id)));
}

/**
 * What a run uses: the model and where its providers connect, from the user's config. settings: the workspace's
 * ({ opencodeBaseUrl, opencodeModel }: the override kept from older settings, used instead when both are set).
 * stepModel: a step's own model (provider/model in the user's config, or a model of the override's server).
 * settings.opencodeHosts: hosts the user allows runs to reach besides those docket-gits can tell (host or host:port):
 * with any, a provider whose hosts docket-gits can't tell is not refused, and reaches those hosts only.
 * Returns { model, defaultModel, providers, override, local: [ports], remote: [{ host, port }], env: [names], problem }.
 * model null with defaultModel: the config names none, and OpenCode picks its own default among providers.
 */
function plan({ config = {}, auth = {}, wellknown = [], settings = {}, stepModel = '', env = process.env } = {}) {
  const local = new Set();
  const remote = new Map();
  const names = new Set();
  const out = (extra) => ({ local: [...local], remote: [...remote.values()], env: [...names], ...extra });
  const add = (e) => {
    if (e.local) local.add(e.port);
    else remote.set(`${e.host}:${e.port}`, { host: e.host, port: e.port });
  };
  const override = Boolean(settings.opencodeBaseUrl && settings.opencodeModel);
  const extra = extraHosts(settings.opencodeHosts);
  for (const e of extra) add(e);
  let model = String(stepModel || '').trim();
  if (override && (!model || !model.includes('/'))) {
    const e = endpointOf(settings.opencodeBaseUrl);
    if (!e?.local) return out({ problem: 'The model server kept from earlier settings is not an address on this PC.' });
    add(e);
    return out({ model: `docket/${model || settings.opencodeModel}`, override: true, base: settings.opencodeBaseUrl });
  }
  model = model || (typeof config.model === 'string' ? config.model.trim() : '');
  if (model && !MODEL_REF.test(model)) return out({ model, problem: `"${model}" is not a model of the form provider/model.` });
  const small = typeof config.small_model === 'string' && MODEL_REF.test(config.small_model.trim()) ? config.small_model.trim() : null;
  let ids;
  if (model) ids = [...new Set([model, ...(small ? [small] : [])].map((ref) => ref.slice(0, ref.indexOf('/'))))];
  else {
    // No model in the config: whichever of the possible defaults' providers can be pinned to hosts
    ids = defaultProviders(config, auth, env).filter((id) => extra.length || !providerEndpoints(id, config, auth, env).problem);
    if (!ids.length) return out({ model: null, defaultModel: true, problem: 'Your OpenCode config names no model and has no provider docket-gits can pin to hosts; set "model": "provider/model" in it.' });
  }
  for (const id of ids) {
    const p = providerEndpoints(id, config, auth, env);
    // Its keys still go to a run without the sandbox, which needs no hosts (runmode.js)
    for (const n of p.env) names.add(n);
    // With hosts of the user's own, a provider docket-gits can't place reaches those
    if (p.problem && !extra.length) return out({ model, problem: p.problem });
    for (const e of p.endpoints) add(e);
  }
  // An organization's remote config, which OpenCode fetches when it starts
  for (const u of wellknown) add(endpointOf(u.href) || { host: u.hostname, port: 443 });
  return out({ model: model || null, defaultModel: !model, providers: ids, override: false });
}

// The user's MCP servers by name, in either shape of OpenCode's config (mcp: { name: {...} }, or mcp.servers in newer
// versions), and the plugins it lists. Both are off in docket-gits' runs
function mcpServers(config = {}) {
  const m = isObj(config.mcp) ? config.mcp : {};
  const servers = isObj(m.servers) ? m.servers : Object.fromEntries(Object.entries(m).filter(([, v]) => isObj(v)));
  return { servers, nested: isObj(m.servers) };
}
const pluginsOf = (config = {}) => [...(Array.isArray(config.plugin) ? config.plugin : []), ...(Array.isArray(config.plugins) ? config.plugins : [])]
  .map((p) => (typeof p === 'string' ? p : isObj(p) ? String(p.name || p.package || p.path || '') : '')).filter(Boolean);

// What a version of `opencode run` offers, from its own --help (asked once per binary and change). docket-gits uses
// only the stable core and adapts to the rest:
//   format   --format json: the events docket-gits reads. Needed
//   standalone   a private server for the run; where the CLI has a background service (--server) the run must have
//                its own, or its tools would run in that service, outside docket-gits' sandbox. Needed there
//   command  a skill by name; without it the skill's text goes into the message
//   title    no second model call to name the session; without it OpenCode may make one
//   file     an attached file, for a request too long for one argument
//   auto     approve what the config doesn't deny (the run's permissions allow what the kind may do anyway)
function parseRunHelp(text) {
  const t = String(text || '');
  const has = (flag) => new RegExp(`(^|[\\s,])--${flag}(?![\\w-])`, 'm').test(t);
  return { format: has('format') && /\bjson\b/.test(t), standalone: has('standalone'), server: has('server'), command: has('command'), title: has('title'), file: has('file'), auto: has('auto') };
}

// Why this OpenCode can't run docket-gits' runs, as the user can act on it, or null. fence: false where runs go without
// the OS sandbox (runmode.js): a background service then has nothing to get around
function capabilityProblem(caps, version, { fence = true } = {}) {
  const v = version ? `OpenCode ${version}` : 'This OpenCode';
  if (!caps) return `${v} did not answer \`opencode run --help\`, so docket-gits can't tell how to run it. Update OpenCode (opencode upgrade), or set the path of a working one.`;
  if (!caps.format) return `${v} lacks \`opencode run --format json\`, the events docket-gits reads a run from. Update OpenCode to 1.19.6 or later.`;
  if (fence && caps.server && !caps.standalone) return `${v} runs through a background service docket-gits can't fence, and lacks \`opencode run --standalone\`. Update OpenCode to a version that has it.`;
  return null;
}

const helps = new Map();
function runHelp(bin) {
  if (!bin) return Promise.resolve(null);
  let mtime = 0;
  try {
    mtime = fs.statSync(bin).mtimeMs;
  } catch {}
  const key = `${bin}\0${mtime}`;
  if (helps.has(key)) return helps.get(key);
  const [cmd, args] = bin.endsWith('.js') ? [process.execPath, [bin, 'run', '--help']] : [bin, ['run', '--help']];
  const p = new Promise((resolve) => execFile(cmd, args, { timeout: 30000, windowsHide: true, env: { ...process.env, NO_COLOR: '1' } }, (err, stdout, stderr) => {
    const text = `${stdout || ''}\n${stderr || ''}`;
    resolve(/--[a-z]/.test(text) ? parseRunHelp(text) : null);
  }));
  helps.set(key, p);
  return p;
}

/** What a run needs to know of the binary: { version, caps, problem }. fence: whether runs go in the OS sandbox. */
async function capabilities(bin, { fence = true } = {}) {
  const [v, caps] = await Promise.all([version(bin), runHelp(bin)]);
  return { version: v, caps, problem: capabilityProblem(caps, v, { fence }) };
}

// Where OpenCode Desktop keeps the CLI it bundles (resources/opencode-cli of the Electron app). Windows as installed;
// macOS and Linux by the same layout of Electron apps (not checked on those systems)
function desktopBins(env = process.env, home = os.homedir(), platform = process.platform) {
  if (platform === 'win32') return env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, 'Programs', 'ai.opencode.desktop', 'resources', 'opencode-cli.exe')] : [];
  if (platform === 'darwin') return ['/Applications/OpenCode.app/Contents/Resources/opencode-cli', path.join(home, 'Applications', 'OpenCode.app', 'Contents', 'Resources', 'opencode-cli')];
  return ['/opt/OpenCode/resources/opencode-cli'];
}

// The opencode to run: the settings' (a path, or a name looked up on PATH), else `opencode` on PATH, else, when the
// setting is empty or the default name `opencode`, the CLI of OpenCode Desktop. null: not found
function findBin(setting = '', env = process.env, home = os.homedir(), platform = process.platform) {
  const want = String(setting || '').trim() || 'opencode';
  if (path.isAbsolute(want) || want.includes('/') || want.includes('\\')) return fs.existsSync(want) ? path.resolve(want) : null;
  const exts = platform === 'win32' ? (env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean) : [''];
  for (const dir of String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean)) {
    for (const ext of ['', ...exts]) {
      const p = path.join(dir, want + ext);
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch {}
    }
  }
  if (want !== 'opencode') return null;
  return desktopBins(env, home, platform).find((p) => fs.existsSync(p)) || null;
}

// What `opencode --version` says (asked once per binary and change, for a few minutes)
const versions = new Map();
function version(bin) {
  if (!bin) return Promise.resolve(null);
  let mtime = 0;
  try {
    mtime = fs.statSync(bin).mtimeMs;
  } catch {}
  const key = `${bin}\0${mtime}`;
  const hit = versions.get(key);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.p;
  const [cmd, args] = bin.endsWith('.js') ? [process.execPath, [bin, '--version']] : [bin, ['--version']];
  const p = new Promise((resolve) => execFile(cmd, args, { timeout: 15000, windowsHide: true }, (err, stdout) => {
    resolve(err ? null : (/\d+\.\d+\.\d+[\w.-]*/.exec(String(stdout))?.[0] || null));
  }));
  versions.set(key, { at: Date.now(), p });
  return p;
}

// The user's OpenCode skill folders: its config folder's skills, ~/.agents/skills, and the folders its config adds
// (skills.paths, relative to the config folder)
function skillDirs(config = {}, env = process.env, home = os.homedir()) {
  const extra = Array.isArray(config.skills?.paths) ? config.skills.paths.filter((p) => typeof p === 'string' && p.trim()) : [];
  const resolve = (p) => (p.startsWith('~/') ? path.join(home, p.slice(2)) : path.resolve(configDir(env, home), p));
  return [...new Set([path.join(configDir(env, home), 'skills'), path.join(home, '.agents', 'skills'), ...extra.map(resolve)])];
}

/** Everything about the user's OpenCode for the settings and a run: { bin, config, files, errors, auth, wellknown }. */
function read(settings = {}, env = process.env, home = os.homedir()) {
  const { config, files, errors } = userConfig(env, home);
  return { bin: findBin(settings.opencodeBin, env), config, files, errors, auth: authKinds(env, home), wellknown: wellknownHosts(env, home) };
}

/** For the settings: what will run, shown to the user. Never a key, nor a path beyond the user's own home as ~. */
// fence: whether runs go in the OS sandbox here (runmode.js); without it a provider's hosts need not be known
async function describe(settings = {}, env = process.env, home = os.homedir(), fence = require('./runmode').sandboxHere()) {
  const u = read(settings, env, home);
  const c = await capabilities(u.bin, { fence });
  const p = plan({ config: u.config, auth: u.auth, wellknown: u.wellknown, settings, env });
  const v = c.version;
  const tilde = (f) => (f && f.startsWith(home) ? `~${f.slice(home.length).replaceAll('\\', '/')}` : f);
  return {
    bin: tilde(u.bin), found: Boolean(u.bin), version: v, checked: CHECKED, verified: Boolean(v && CHECKED.includes(v)),
    files: u.files.map(tilde), errors: u.errors.map(tilde), model: p.model || null, defaultModel: Boolean(p.defaultModel), override: Boolean(p.override),
    providers: Object.keys(u.auth), local: p.local, remote: p.remote.map((r) => `${r.host}${r.port === 443 ? '' : `:${r.port}`}`),
    mcp: Object.keys(mcpServers(u.config).servers), plugins: pluginsOf(u.config),
    noTitle: Boolean(c.caps && !c.caps.title), problem: (u.bin && c.problem) || (fence && p.problem) || null,
  };
}

/**
 * Settings of before docket-gits used the user's OpenCode as it is: a model server address and a model of its own.
 * If they name what the user's OpenCode uses already (the same address and model), they are dropped; else they stay
 * as an override, which runs use instead. Returns { saved, moved: 'dropped' | 'kept' | null }.
 */
function migrateOld(saved, u) {
  if (!saved?.opencodeBaseUrl && !saved?.opencodeModel) return { saved, moved: null };
  if (!saved.opencodeBaseUrl || !saved.opencodeModel) {
    const { opencodeBaseUrl: _b, opencodeModel: _m, ...rest } = saved;
    return { saved: { ...rest, opencodeMoved: 'dropped' }, moved: 'dropped' };
  }
  const p = plan({ config: u.config, auth: u.auth, env: {} });
  const id = p.model ? p.model.slice(0, p.model.indexOf('/')) : '';
  const base = u.config.provider?.[id]?.options?.baseURL;
  const norm = (x) => String(x || '').replace(/\/+$/, '').replace(/\/v1$/, '').replace('localhost', '127.0.0.1');
  const same = p.model && p.model.slice(id.length + 1) === saved.opencodeModel && base && norm(base) === norm(saved.opencodeBaseUrl);
  if (same) {
    const { opencodeBaseUrl: _b, opencodeModel: _m, ...rest } = saved;
    return { saved: { ...rest, opencodeMoved: 'dropped' }, moved: 'dropped' };
  }
  return { saved: { ...saved, opencodeMoved: 'kept' }, moved: 'kept' };
}

module.exports = { extraHosts, CHECKED, desktopBins, parseRunHelp, capabilityProblem, capabilities, mcpServers, pluginsOf, defaultProviders, providerEndpoints, PROVIDERS, configBase, configDir, dataDir, cacheDir, stateDir, authFile, parseJsonc, userConfig, authKinds, wellknownHosts, endpointOf, plan, findBin, version, skillDirs, read, describe, migrateOld };
