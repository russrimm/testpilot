import { execFileSync } from "node:child_process";
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function installDependencies(root) {
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error("Run setup with npm run setup so dependencies can be installed.");
  execFileSync(process.execPath, [npm, "ci"], { cwd: root, stdio: "inherit" });
}

export function setup(root, { install = installDependencies, log = console.log } = {}) {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
  if (Object.keys(dependencies).some((name) => !existsSync(join(root, "node_modules", name, "package.json")))) {
    log("[setup] Installing missing dependencies with npm ci.");
    install(root);
  }

  let source = root;
  if (existsSync(join(root, ".git"))) {
    const worktrees = execFileSync("git", ["worktree", "list", "--porcelain", "-z"], { cwd: root, encoding: "utf8" });
    const first = worktrees.split("\0")[0];
    if (!first.startsWith("worktree ")) throw new Error("Could not locate the main Git worktree.");
    source = first.slice("worktree ".length);
  }

  function copyMissing(relative) {
    const target = join(root, relative);
    const origin = join(source, relative);
    if (existsSync(target) || !existsSync(origin)) return;
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(origin, target, constants.COPYFILE_EXCL);
    log(`[setup] Restored ${relative} from the main checkout.`);
  }

  copyMissing(".env");
  copyMissing(".msal-cache.json");
  const azure = join("foundry-harness", ".azure");
  copyMissing(join(azure, "config.json"));
  const configPath = join(root, azure, "config.json");
  let environmentFile;
  if (existsSync(configPath)) {
    const { defaultEnvironment } = JSON.parse(readFileSync(configPath, "utf8"));
    if (typeof defaultEnvironment !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(defaultEnvironment)) {
      throw new Error("The Foundry azd config must name a valid defaultEnvironment.");
    }
    environmentFile = join(azure, defaultEnvironment, ".env");
    copyMissing(environmentFile);
  }
  if (!existsSync(join(root, ".env"))) {
    log("[setup] No local .env found. Copilot Studio requires configuration; see .env.example.");
  }
  if (!environmentFile || !existsSync(join(root, environmentFile))) {
    log("[setup] No local Foundry azd environment found. Set FOUNDRY_PROJECT_ENDPOINT or follow docs/harness.md if using Foundry.");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  setup(fileURLToPath(new URL("..", import.meta.url)));
}
