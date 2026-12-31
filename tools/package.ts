// Builds both npm packages into release/, installs them in an empty project and tries them there. Nothing is published,
// and npm works offline, so that it does not look the names up.
//   npm run package
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "../mcp/tests/client.ts";
import { GUIDE, QUESTION, rightAnswer } from "../mcp/tests/setup-guide.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const RELEASE = join(ROOT, "release");
const TSC = join(ROOT, "node_modules/typescript/bin/tsc");
const PAGES = ["README.md", "LICENSE", "THIRD-PARTY-NOTICES"];

type Manifest = { version: string; dependencies?: Record<string, string>; [field: string]: unknown };
const manifestOf = (folder: string): Manifest => JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));

function run(folder: string, command: string, ...args: string[]): string {
  return execFileSync(command, args, { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}

/** Packs a folder from a clean build, with only what belongs in the package. */
function pack(folder: string, staging: string, version: string): string {
  const { scripts, devDependencies, ...manifest } = manifestOf(folder);
  if (manifest.version !== version) throw new Error(`${folder} has version ${manifest.version}, not ${version}.`);
  // While working on both, the server uses the library in the folder next to it.
  if (manifest.dependencies?.powerlib !== undefined) manifest.dependencies.powerlib = version;
  mkdirSync(staging);
  writeFileSync(join(staging, "package.json"), `${JSON.stringify(manifest, undefined, 2)}\n`);
  for (const page of PAGES) if (existsSync(join(folder, page))) cpSync(join(folder, page), join(staging, page));
  run(folder, process.execPath, TSC, "-p", "tsconfig.build.json", "--outDir", join(staging, "dist"));
  return join(RELEASE, run(staging, "npm", "pack", "--silent", "--pack-destination", RELEASE).trim());
}

/** Installs the packages where nothing else is, runs two examples of the README, and asks the server two questions. */
async function tryOut(files: readonly string[], project: string): Promise<void> {
  mkdirSync(project);
  writeFileSync(join(project, "package.json"), '{ "private": true, "type": "module" }\n');
  run(project, "npm", "install", "--loglevel=error", "--no-audit", "--no-fund", "--offline", ...files);

  // Every example has to compile. One without an import goes on from the example before it.
  const readme = readFileSync(join(ROOT, "README.md"), "utf8");
  const programs: string[] = [];
  for (const [, code] of readme.matchAll(/```ts\n([^]*?)```/g)) {
    if (code.startsWith("import ")) programs.push(code);
    else programs[programs.length - 1] += code;
  }
  const names = programs.map((_, i) => `example-${i + 1}.ts`);
  programs.forEach((code, i) => writeFileSync(join(project, names[i]), code));
  const compile = (files: string[], ...options: string[]): string =>
    run(project, process.execPath, TSC, "--strict", "--module", "nodenext", "--lib", "es2022,dom", ...options, ...files);
  // The library has to do without the types of Node. Only examples that open a file need them.
  const withFile = names.filter((_, i) => programs[i].includes('from "node:'));
  compile(names.filter((name) => !withFile.includes(name)));
  compile(withFile, "--types", "node", "--typeRoots", join(ROOT, "node_modules/@types"));
  // The first one, and the one with the built-in year.
  cpSync(join(ROOT, "mcp/evals/files/village.json"), join(project, "village.json"));
  const outputs = [...readme.matchAll(/```text\n([^]*?)```/g)].map(([, output]) => output);
  for (const i of [0, programs.findIndex((code) => code.includes('"powerlib/profiles"'))]) {
    const printed = run(project, process.execPath, `example-${i + 1}.js`);
    if (!outputs.some((output) => printed.startsWith(output))) {
      throw new Error(`Example ${i + 1} in the README prints something else:\n${printed}`);
    }
  }

  const client = await Client.start("2025-11-25", join(project, "node_modules/.bin/powerlib-mcp"), []);
  const { text } = await client.call("run_power_flow", QUESTION);
  // With the wider grid of the README's example for short circuits, this grid has the same currents.
  const [, gridId] = /^gridId: (\S+)/.exec(text)!;
  const changes = { externalGrids: [{ name: "Supply", sScMaxMva: 600 }] };
  const { text: currents } = await client.call("run_short_circuit", { gridId, changes });
  await client.stop();
  if (!GUIDE.includes(rightAnswer(text))) throw new Error(`The answer in mcp/README.md is not the one of the server:\n${text}`);
  const [inReadme] = /from [\d.]+ kA at Village to [\d.]+ kA/.exec(readme)!;
  if (!currents.includes(inReadme)) throw new Error(`The currents in the README are not those of the server:\n${currents}`);
}

// npm and the installed server run with the Node that runs this.
process.env.PATH = [dirname(process.execPath), process.env.PATH].join(delimiter);
const { version } = manifestOf(ROOT);
const temporary = mkdtempSync(join(tmpdir(), "powerlib-"));
try {
  mkdirSync(RELEASE, { recursive: true });
  // The server is built against the library in dist/, so that has to be up to date.
  run(ROOT, process.execPath, TSC, "-p", "tsconfig.build.json");
  const files = [
    pack(ROOT, join(temporary, "library"), version),
    pack(join(ROOT, "mcp"), join(temporary, "server"), version),
  ];
  await tryOut(files, join(temporary, "project"));
  for (const file of files) console.log(`release/${basename(file)}: ${Math.round(statSync(file).size / 1000)} kB`);
  console.log("Both work in an empty project.");
} finally {
  rmSync(temporary, { recursive: true });
}
