import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const USAGE = `Usage: node scripts/update-reference.ts [--app <checkout>] [--commit <ref>] [--out <folder>]

Copies the app's docs/reference at a commit into reference/ and writes reference.lock.json.
With --app, reads a local checkout without changing it, at HEAD by default. Without it, reads
osmates/osmates on GitHub with gh, at main by default.`;

const REPOSITORY = "osmates/osmates";
const FILES = ["cli.json", "mcp.json", "api.json"];
// Copied once the app exports it.
const OPTIONAL = ["requirements.json"];

const { values } = parseArgs({
  options: {
    app: { type: "string" },
    commit: { type: "string" },
    out: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});
if (values.help) {
  console.log(USAGE);
  process.exit(0);
}

function fail(message: string): never {
  console.error(`update-reference: ${message}`);
  process.exit(1);
}

function run(command: string, args: string[]): Buffer {
  return execFileSync(command, args, { maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

function stderr(error: unknown): string {
  return String((error as { stderr?: Buffer }).stderr ?? "").trim() || String(error);
}

function missing(error: unknown): boolean {
  return /does not exist|exists on disk, but not in|HTTP 404/.test(stderr(error));
}

interface Source {
  commit: string;
  read(file: string): Buffer | undefined;
}

function local(app: string, ref: string): Source {
  const commit = run("git", ["-C", app, "rev-parse", "--verify", `${ref}^{commit}`]).toString().trim();
  return {
    commit,
    read(file) {
      try {
        return run("git", ["-C", app, "show", `${commit}:docs/reference/${file}`]);
      } catch (error) {
        if (missing(error)) return undefined;
        throw error;
      }
    },
  };
}

function github(ref: string): Source {
  const commit = run("gh", ["api", `repos/${REPOSITORY}/commits/${encodeURIComponent(ref)}`, "--jq", ".sha"])
    .toString()
    .trim();
  return {
    commit,
    read(file) {
      try {
        return run("gh", [
          "api",
          "-H",
          "Accept: application/vnd.github.raw+json",
          `repos/${REPOSITORY}/contents/docs/reference/${file}?ref=${commit}`,
        ]);
      } catch (error) {
        if (missing(error)) return undefined;
        throw error;
      }
    },
  };
}

let source: Source;
const files = new Map<string, Buffer | undefined>();
try {
  source = values.app ? local(path.resolve(values.app), values.commit ?? "HEAD") : github(values.commit ?? "main");
  for (const file of [...FILES, ...OPTIONAL]) files.set(file, source.read(file));
} catch (error) {
  fail(stderr(error));
}
for (const [file, data] of files) {
  if (!data && FILES.includes(file)) fail(`${REPOSITORY}@${source.commit} has no docs/reference/${file}`);
  if (data) JSON.parse(data.toString());
}

const out = values.out ? path.resolve(values.out) : path.join(import.meta.dirname, "..", "reference");
mkdirSync(out, { recursive: true });
for (const [file, data] of files) {
  if (data) writeFileSync(path.join(out, file), data);
  else rmSync(path.join(out, file), { force: true });
}
const lock = { repository: REPOSITORY, commit: source.commit };
writeFileSync(path.join(out, "reference.lock.json"), `${JSON.stringify(lock, null, 2)}\n`);
const shown = path.relative(process.cwd(), out);
console.log(`reference: ${REPOSITORY}@${source.commit} in ${shown.startsWith("..") ? out : shown || "."}`);
