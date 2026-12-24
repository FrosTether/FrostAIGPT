// The user portal: account, plan, usage, keys and billing on one page.
// It's at /portal on every Finux address, and at / on the portal's own address.
export const PORTAL_HOSTS = ["menthol.finux.tech"];
/** Pages that load the app itself (the browser picks the view from the path). */
/** The owner's admin panel lives at /sudoaptgetupdate (Jacob, Dec 20); /admin still works. */
export const ADMIN_PATH = "/sudoaptgetupdate";
export const APP_PATHS = ["/", "/index.html", "/portal", "/chat", "/admin", ADMIN_PATH];
export function isPortalHost(host: string): boolean {
  return PORTAL_HOSTS.includes(host.toLowerCase());
}

// Frost.It: the companion app. Same accounts and chats as LibreTY, installed on its own,
// opening straight into a chat with Frost.it, where FrostWAIV picks the AI for each question.
export const FROSTIT_HOSTS = ["cia.finux.tech"];
export function isFrostItHost(host: string): boolean {
  return FROSTIT_HOSTS.includes(host.toLowerCase());
}
/** LibreTY's manifest turned into Frost.It's, so the two install as separate apps. */
export function frostItManifest(base: string): string {
  const m = JSON.parse(base);
  return JSON.stringify({
    ...m, id: "/frostit", name: "Frost.It", short_name: "Frost.It",
    description: "Frost.it, your AI companion from LibreTY. Ask anything, by typing or talking.",
    start_url: "/?source=frostit", categories: ["productivity", "utilities"],
  }, null, 2);
}
