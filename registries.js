'use strict';

// A workspace's registry credentials (settings registryAuth): the package registries its setup commands sign in to,
// and where each one's token is read from. Only the server reads them. The setup proxy (setup-proxy.js) adds the
// header to the requests for that registry, after the setup command's sandbox: the command, its environment and AI
// runs never see a token, and another workspace's proxy never has it.
//
// An entry: { url, env } or { url, file } (absolute path), with scheme 'bearer' (default) or 'basic' where the
// source is a plain token, and id for a Maven settings.xml. url is the registry's address (https://host/path/), or a
// host; a request gets the header when it goes to that host under that path.
// Where the token comes from:
//   env: the server's environment variable of that name. bearer: the value is the token; basic: USER:PASSWORD
//   file .npmrc:   its auth lines for that registry (_authToken, _auth, username and _password), as npm reads them.
//                  Its other lines (registries of scopes, ...) are given to npm in the setup command, without the
//                  credentials, as the user's npm config
//   file pip.conf / pip.ini: the user and password in an index-url or extra-index-url of that host
//   file settings.xml (Maven): the username and password of the <server> whose <id> is the entry's id
//   any other file: its content is the token
// Headers are the only way: what signs in another way (SSH keys for git dependencies, client certificates, a
// registry that hands out short-lived tokens after a login request) can't be given to a setup command.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseNpmrc } = require('./setup-proxy');

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
const SCHEMES = ['bearer', 'basic'];
const MAX = 50;

// npm's "nerf dart" of a registry address: //host/path/ (a bare host: //host/)
function prefixOf(url) {
  const raw = String(url || '').trim();
  let u;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || !/^[a-z0-9.-]+$/i.test(u.hostname)) return null;
  return `//${u.hostname.toLowerCase()}${u.port && u.port !== '443' ? `:${u.port}` : ''}${u.pathname.replace(/\/?$/, '/')}`;
}
const hostOf = (prefix) => /^\/\/([^/:]+)/.exec(prefix)?.[1] || null;

/** The entries as kept: well-formed ones only, at most MAX. */
function clean(list) {
  if (!Array.isArray(list)) return [];
  return list.flatMap((e) => {
    if (!e || typeof e !== 'object' || !prefixOf(e.url)) return [];
    const url = String(e.url).trim();
    const scheme = SCHEMES.includes(e.scheme) ? e.scheme : 'bearer';
    const id = typeof e.id === 'string' && /^[\w.-]{1,100}$/.test(e.id.trim()) ? e.id.trim() : '';
    if (typeof e.env === 'string' && ENV_NAME.test(e.env.trim())) return [{ url, env: e.env.trim(), scheme }];
    if (typeof e.file === 'string' && path.isAbsolute(e.file.trim())) return [{ url, file: path.normalize(e.file.trim()), scheme, ...(id && { id }) }];
    return [];
  }).slice(0, MAX);
}

const basic = (user, pass) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
const plain = (value, scheme) => {
  const v = String(value || '').trim();
  if (!v) return { problem: 'it is empty' };
  if (scheme === 'basic') return v.includes(':') ? { header: `Basic ${Buffer.from(v).toString('base64')}` } : { problem: 'basic needs USER:PASSWORD' };
  return { header: `Bearer ${v}` };
};

// The user and password a pip config gives for a host, from index-url / extra-index-url lines
function fromPipConf(text, host) {
  for (const m of String(text).matchAll(/^\s*(?:extra-)?index-url\s*[=:]\s*(.+)$/gim)) {
    for (const raw of m[1].trim().split(/\s+/)) {
      try {
        const u = new URL(raw);
        if (u.hostname.toLowerCase() === host && u.username) return { header: basic(decodeURIComponent(u.username), decodeURIComponent(u.password)) };
      } catch { /* not a URL */ }
    }
  }
  return { problem: `no index-url for ${host} with a user and password` };
}

// The user and password of a Maven settings.xml's <server> with that id
function fromMavenSettings(text, id) {
  if (!id) return { problem: 'a Maven settings.xml needs the <server> id' };
  const unxml = (v) => v.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
  for (const m of String(text).matchAll(/<server>([\s\S]*?)<\/server>/g)) {
    const tag = (name) => (new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(m[1]) || [])[1];
    if (unxml(tag('id') || '') !== id) continue;
    const user = unxml(tag('username') || '');
    const pass = unxml(tag('password') || '');
    if (/^\{.*\}$/.test(pass)) return { problem: 'its password is encrypted (settings-security.xml), which docket-gits can\'t read' };
    return user && pass ? { header: basic(user, pass) } : { problem: `the server ${id} has no username and password` };
  }
  return { problem: `no <server> with the id ${id}` };
}

/**
 * What the setup proxy and the setup command get from the entries, read now (a token may have changed):
 * auth: [{ prefix, header }] longest prefix first; hosts: every entry's host (reachable even without a token);
 * npmConfig: the npm config of the .npmrc files named, without credentials; problems: [{ url, what }] (no secrets).
 */
function resolve(list, { env = process.env, read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  const auth = [];
  const hosts = new Set();
  // The npm config of each .npmrc named, once
  const npm = new Map();
  const problems = [];
  for (const e of clean(list)) {
    const prefix = prefixOf(e.url);
    const host = hostOf(prefix);
    hosts.add(host);
    let got;
    if (e.env) {
      got = env[e.env] === undefined ? { problem: `the environment variable ${e.env} is not set` } : plain(env[e.env], e.scheme);
    } else {
      let text;
      try {
        text = read(e.file);
      } catch {
        problems.push({ url: e.url, what: `${e.file} can't be read` });
        continue;
      }
      const name = path.basename(e.file).toLowerCase();
      if (/npmrc$/.test(name)) {
        const parsed = parseNpmrc(text, env);
        npm.set(e.file, parsed.config);
        const mine = parsed.auth.filter((a) => a.prefix.startsWith(prefix) || prefix.startsWith(a.prefix));
        for (const a of mine) auth.push(a);
        // An .npmrc may name a registry without signing in to it: then only its settings are used
        continue;
      }
      if (/^pip\.(conf|ini)$/.test(name)) got = fromPipConf(text, host);
      else if (name === 'settings.xml') got = fromMavenSettings(text, e.id);
      else got = plain(text, e.scheme);
    }
    if (got.problem) problems.push({ url: e.url, what: got.problem });
    else auth.push({ prefix, header: got.header });
  }
  const seen = new Set();
  return {
    auth: auth.filter((a) => !seen.has(a.prefix) && seen.add(a.prefix)).sort((a, b) => b.prefix.length - a.prefix.length),
    hosts: [...hosts],
    npmConfig: [...npm.values()].join('\n').trim() ? `${[...npm.values()].join('\n').trim()}\n` : '',
    problems,
  };
}

// The files and environment variables entries read: runs and setup commands can't read the files, and setup
// commands never get the variables
const filesOf = (list) => clean(list).filter((e) => e.file).map((e) => e.file);
const envNamesOf = (list) => clean(list).filter((e) => e.env).map((e) => e.env);

/**
 * Settings of before the registry credentials: the setup command signed in with the npmrc set for the workspace, or
 * the user's ~/.npmrc. Once (when registryAuth is not there yet): each registry that npmrc signs in to or names
 * becomes an entry reading that file, so the token stays where it was and nothing is copied. Returns
 * { saved, changed, moved: [{ url, file }] }.
 */
function migrate(saved, { env = process.env, home = os.homedir(), exists = fs.existsSync, read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved.registryAuth)) return { saved, changed: false, moved: [] };
  const { npmrc, ...rest } = saved;
  const set = typeof npmrc === 'string' && npmrc.trim() && path.isAbsolute(npmrc.trim()) ? npmrc.trim() : '';
  const file = set || env.npm_config_userconfig || env.NPM_CONFIG_USERCONFIG || path.join(home, '.npmrc');
  let entries = [];
  if (exists(file)) {
    let text = '';
    try {
      text = read(file);
    } catch { /* unreadable: nothing to move, the file stays */ }
    const parsed = parseNpmrc(text, env);
    const urls = new Set(parsed.auth.map((a) => `https:${a.prefix}`));
    // Registries it names without signing in to them still need its settings
    for (const h of parsed.hosts) if (![...urls].some((u) => prefixOf(u).startsWith(`//${h}`))) urls.add(`https://${h}/`);
    entries = [...urls].map((url) => ({ url, file: path.normalize(file), scheme: 'bearer' }));
  }
  return { saved: { ...rest, registryAuth: entries }, changed: true, moved: entries.map(({ url, file: f }) => ({ url, file: f })) };
}

module.exports = { prefixOf, clean, resolve, filesOf, envNamesOf, migrate, MAX };
