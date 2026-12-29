// Test fixtures are real workbooks that are not in the repository: they belong to
// his employer, so they stay off GitHub. A test that needs one skips when it is
// absent instead of failing the build.
import fs from "node:fs";

const DIRS = ["/downloads", "/tmp", new URL("../fixtures/", import.meta.url).pathname];

export function fixtureBuffer(name) {
  for (const dir of DIRS) {
    const path = `${dir.replace(/\/$/, "")}/${name}`;
    if (fs.existsSync(path)) return fs.readFileSync(path);
  }
  return null;
}

export function requireFixture(name) {
  const buf = fixtureBuffer(name);
  if (!buf) {
    console.log(`skipped: fixture ${name} is not present (it is not in the repo by design)`);
    process.exit(0);
  }
  return buf;
}
