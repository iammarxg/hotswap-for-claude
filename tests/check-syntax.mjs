// What a bundler or linter would notice: scripts that do not parse, imports that
// lead nowhere, and a few things the extension must never contain.
import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile), problems = [];
const list = async folder => (await readdir(folder, { recursive: true, withFileTypes: true })).filter(item => item.isFile()).map(item => path.posix.join(item.parentPath.replaceAll('\\', '/'), item.name));
const files = [...await list('extension'), ...await list('tests'), ...await list('.github/scripts')], scripts = files.filter(file => /\.[cm]?js$/.test(file)), known = new Set(files);

const queue = [...scripts];
await Promise.all(Array.from({ length: Math.max(2, os.availableParallelism() - 2) }, async () => {
  for (let file; (file = queue.shift());) await run(process.execPath, ['--check', file]).catch(error => { problems.push(error.stderr.trim().split('\n').slice(0, 5).join('\n')); });
}));

const source = new Map(await Promise.all(files.filter(file => /\.([cm]?js|html|css)$/.test(file)).map(async file => [file, await readFile(file, 'utf8')])));
// Comments and text may mention what the code must not do.
const code = file => source.get(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const exportsOf = file => new Set([...source.get(file).matchAll(/^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+([\w$]+)/gm)].map(match => match[1]).concat(
  [...source.get(file).matchAll(/^export const \{([^}]+)\}/gm), ...source.get(file).matchAll(/^export \{([^}]+)\}/gm)].flatMap(match => match[1].split(',').map(name => name.split(/\s+as\s+|:/).pop().trim()))));
const needs = new Map(scripts.map(file => [file, new Set()])), later = new Map(scripts.map(file => [file, new Set()]));
for (const file of scripts) {
  for (const [, names, address] of source.get(file).matchAll(/^(?:import|export)\s+(?:([^'";]*?)\s+from\s+)?['"](\.[^'"]+)['"]/gm)) {
    const target = path.posix.join(path.posix.dirname(file), address);
    if (!known.has(target)) { problems.push(`${file} imports ${address}, which does not exist`); continue; }
    needs.get(file).add(target);
    const wanted = /\{([^}]*)\}/.exec(names || '')?.[1].split(',').map(name => name.trim().split(/\s+as\s+/)[0]).filter(Boolean) || [], offered = exportsOf(target);
    for (const name of wanted) if (!offered.has(name)) problems.push(`${file} imports ${name}, which ${target} does not export`);
  }
  for (const [, address] of source.get(file).matchAll(/\bimport\(['"](\.[^'"]+)['"]\)/g)) { const target = path.posix.join(path.posix.dirname(file), address); later.get(file).add(target); if (!known.has(target)) problems.push(`${file} loads ${address}, which does not exist`); }
}

const NEVER = [[/\.(inner|outer)HTML\s*\+?=(?!=)|insertAdjacentHTML|document\.write\(/, 'writes HTML from text'], [/\beval\(|new Function\(/, 'runs text as code'], [/log-?out/i, "mentions Claude's logout"], [/console\.log\(/, 'writes to the console']];
for (const file of files.filter(item => item.startsWith('extension/') && item.endsWith('.js'))) for (const [pattern, what] of NEVER) if (pattern.test(code(file))) problems.push(`${file} ${what}`);
for (const file of files.filter(item => item.startsWith('extension/') && item.endsWith('.html'))) {
  const page = source.get(file);
  if (/<script(?![^>]*\bsrc=)/.test(page) || /\son\w+=/.test(page)) problems.push(`${file} has a script inside the page`);
  for (const [, address] of page.matchAll(/\b(?:src|href)="([^"#:]+)"/g)) if (!known.has(`extension/${address}`)) problems.push(`${file} links to ${address}, which does not exist`);
  // A module that is not named in the page is only found after the one before it has arrived, which delays the first picture.
  const named = new Set([...page.matchAll(/rel="modulepreload" href="([^"]+)"/g)].map(match => `extension/${match[1]}`)), main = `extension/${/<script type="module" src="([^"]+)"/.exec(page)?.[1]}`;
  if (!named.size) continue;
  for (const item of [main, ...named]) for (const next of needs.get(item) || []) if (next !== main && !named.has(next)) problems.push(`${file} does not preload ${next}, which ${item} needs`);
  const reached = new Set([main]);
  for (const item of reached) for (const next of [...needs.get(item) || [], ...later.get(item) || []]) reached.add(next);
  for (const item of named) if (!reached.has(item)) problems.push(`${file} preloads ${item}, which it never uses`);
}
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(`${scripts.length} scripts parse, every import leads somewhere, and nothing forbidden was found`);
