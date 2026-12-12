import { spawn, execSync } from "child_process";
import { existsSync, readFileSync, rmSync } from "fs";
import { join, dirname } from "path";
import { homedir } from "os";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const localBun = join(homedir(), ".bun", "bin", "bun");

// Load .env manually so we don't rely on Bun auto-loading it across different CWDs
const envFromFile = {};
const envFile = join(__dirname, ".env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    envFromFile[k] = v;
  }
}

const mergedEnv = {
  ...process.env,
  ...envFromFile,
  PATH: `${join(homedir(), ".bun", "bin")}:${process.env.PATH || ""}`,
};

// Ignore REDIS_URL when pointing to localhost unless explicitly forced (Plesk usually doesn't run Redis)
if (
  mergedEnv.REDIS_URL &&
  /^redis:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(mergedEnv.REDIS_URL) &&
  mergedEnv.FORCE_REDIS !== "1"
) {
  delete mergedEnv.REDIS_URL;
}

if (!mergedEnv.DISCORD_TOKEN) {
  console.error(
    "[noscam-bot] ERROR: DISCORD_TOKEN is missing! Create ~/httpdocs/bots/noscam-bot/.env with DISCORD_TOKEN=...",
  );
  // Sleep before exit so PM2 doesn't spin 2000 restarts per minute
  setTimeout(() => process.exit(1), 15000);
} else {
  start();
}

function resolveBun() {
  if (existsSync(localBun)) return localBun;
  try {
    execSync("bun --version", { stdio: "ignore", env: mergedEnv });
    return "bun";
  } catch {}
  console.log("[noscam-bot] Installing Bun into ~/.bun ...");
  execSync("curl -fsSL https://bun.sh/install | bash", {
    stdio: "inherit",
    env: mergedEnv,
  });
  return localBun;
}

function discordTypesReady() {
  const root = join(__dirname, "node_modules", "discord-api-types");
  const pkgPath = join(root, "package.json");
  if (!existsSync(pkgPath)) return false;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    const spec = pkg.exports?.["./v10"];
    const target = typeof spec === "string" ? spec : spec?.import || spec?.default;
    if (typeof target !== "string") return false;
    return existsSync(join(root, target.replace(/^\.\//, "")));
  } catch {
    return false;
  }
}

function start() {
  let bunBin;
  try {
    bunBin = resolveBun();
  } catch (err) {
    console.error("[noscam-bot] Failed to install/find Bun:", err.message);
    setTimeout(() => process.exit(1), 15000);
    return;
  }

  if (!discordTypesReady()) {
    console.log("[noscam-bot] discord-api-types/v10 is missing. Reinstalling...");
    rmSync(join(__dirname, "node_modules"), { recursive: true, force: true });
    try {
      execSync(`"${bunBin}" install`, {
        cwd: __dirname,
        stdio: "inherit",
        env: mergedEnv,
      });
    } catch (err) {
      console.error("[noscam-bot] bun install failed:", err.message);
      setTimeout(() => process.exit(1), 15000);
      return;
    }
  }

  if (!discordTypesReady()) {
    console.error(
      "[noscam-bot] discord-api-types/v10 is still missing after bun install. Upload package.json, bun.lock, and patches/discord-api-types.patch, then restart.",
    );
    setTimeout(() => process.exit(1), 15000);
    return;
  }

  const botFile = join(__dirname, "src", "bot.ts");
  console.log("[noscam-bot] Starting", botFile);
  const child = spawn(bunBin, [botFile], {
    cwd: __dirname,
    stdio: "inherit",
    env: mergedEnv,
  });

  const forward = (sig) => {
    try {
      child.kill(sig);
    } catch {}
  };
  process.on("SIGINT", () => forward("SIGINT"));
  process.on("SIGTERM", () => forward("SIGTERM"));

  child.on("exit", (code) => {
    if (code !== 0) {
      console.error(`[noscam-bot] exited with code ${code}; waiting 10s before restart...`);
      setTimeout(() => process.exit(code ?? 1), 10000);
      return;
    }
    process.exit(0);
  });
}
