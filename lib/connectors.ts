// Connectors: remote MCP servers a person adds in Settings (Stripe, GitHub, Linear...).
// The model provider calls the server directly with the person's token, so this
// Worker never fetches the URL itself. Stored in provider_keys as service
// "mcp:<name>", sealed with FINUX_VAULT like API keys; the token never leaves the server.

import type { ProviderId } from "./plans.ts";

export interface Connector { name: string; url: string; token?: string }

export const MAX_CONNECTORS = 5;
export const CONNECTOR_PREFIX = "mcp:";
/** Providers whose APIs call remote MCP servers themselves. */
export const MCP_PROVIDERS: ProviderId[] = ["anthropic", "openai"];

export const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** Lowercase a display name into a safe server label, or null. */
export function connectorName(v: unknown): string | null {
  const n = typeof v === "string" ? v.trim().toLowerCase().replace(/\s+/g, "-") : "";
  return NAME_RE.test(n) ? n : null;
}

/** Only public https URLs; no credentials in the URL, no IP literals or local names. */
export function connectorUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 500) return null;
  let u: URL;
  try { u = new URL(v.trim()); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) return null;
  const host = u.hostname.toLowerCase();
  if (!host.includes(".") || /^[\d.]+$/.test(host) || host.startsWith("[") || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return null;
  return u.toString();
}

/** Well-known remote MCP servers people can add with one tap. */
export const PRESETS: { name: string; label: string; url: string; tokenHelp: string }[] = [
  { name: "stripe", label: "Stripe", url: "https://mcp.stripe.com", tokenHelp: "A Stripe agent API key (Developers > API keys > Agent). Give it only the permissions you want the AIs to have." },
  { name: "github", label: "GitHub", url: "https://api.githubcopilot.com/mcp/", tokenHelp: "A GitHub personal access token from github.com/settings/tokens" },
  { name: "deepwiki", label: "DeepWiki", url: "https://mcp.deepwiki.com/mcp", tokenHelp: "No token needed" },
];
