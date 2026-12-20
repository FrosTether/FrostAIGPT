// The user portal: account, plan, usage, keys and billing on one page.
// It's at /portal on every Liberty address, and at / on the portal's own address.
export const PORTAL_HOSTS = ["menthol.finux.tech"];
/** Pages that load the app itself (the browser picks the view from the path). */
export const APP_PATHS = ["/", "/index.html", "/portal", "/chat", "/admin"];
export function isPortalHost(host: string): boolean {
  return PORTAL_HOSTS.includes(host.toLowerCase());
}
