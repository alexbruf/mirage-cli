import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** PostHog's MCP endpoint, which is also the OAuth protected resource. */
export const DEFAULT_MCP_URL = "https://mcp.posthog.com/mcp";

const CONFIG_DIR = join(homedir(), ".config", "posthog-cli");
/** Read on every call, so `POSTHOG_CLI_CONFIG` set after import still applies. */
export const configPath = (): string => process.env.POSTHOG_CLI_CONFIG ?? join(CONFIG_DIR, "config.json");

/**
 * A dynamically registered OAuth client. Kept so `posthog login` does not
 * register a new client on every sign-in; reused while the issuer and redirect
 * URI still match.
 */
export interface Registration {
  issuer: string;
  clientId: string;
  redirectUri: string;
}

export interface OAuthState {
  /** The authorization server that issued the tokens. */
  issuer: string;
  tokenEndpoint: string;
  clientId: string;
  accessToken: string;
  refreshToken: string;
  /** Epoch ms. The access token is refreshed a minute before this. */
  expiresAt: number;
}

export interface CLIConfig {
  registration?: Registration;
  oauth?: OAuthState;
}

export function readConfig(): CLIConfig {
  try {
    const path = configPath();
    if (!existsSync(path)) return {};
    return JSON.parse(readFileSync(path, "utf8")) as CLIConfig;
  } catch {
    return {};
  }
}

export function writeConfig(next: CLIConfig): void {
  const path = configPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(next, null, 2), { mode: 0o600 });
}

export const resolveMcpUrl = () => DEFAULT_MCP_URL;
