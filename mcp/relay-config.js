import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

const configHome = process.env.XDG_CONFIG_HOME || "";
const directory = join(isAbsolute(configHome) ? configHome : join(homedir(), ".config"), "ai-connect");
const file = join(directory, "relay.json");

export function readRelayConfig() {
  try {
    const { url, token } = JSON.parse(readFileSync(file, "utf8"));
    if (typeof url !== "string" || typeof token !== "string") throw new Error("Invalid relay configuration");
    return { url, token };
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw new Error("Could not read the saved AI Connect configuration. Run AI Connect setup again.");
  }
}

export function saveRelayConfig(config) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(join(directory, ".setup-"));
  try {
    const pending = join(staging, "relay.json");
    writeFileSync(pending, JSON.stringify(config) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(pending, file);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
