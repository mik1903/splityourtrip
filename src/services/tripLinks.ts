// Expo Router already subscribes to native URLs on startup and while running.
// Match only the path so query text cannot trigger a second shortcut listener.
export function tripLinkPath(url?: string | null): string | undefined {
  if (!url) return;
  const path = url.split(/[?#]/, 1)[0]
    .replace(/^https?:\/\/[^/]+/i, '')
    .replace(/^exp(s)?:\/\/[^/]+\/--\//i, '')
    .replace(/^splityourtrip:\/*/i, '')
    .replace(/^\/+|\/+$/g, '');
  if (/^trip\/[^/]+(?:\/(?:settings|info|add|expense\/[^/]+))?$/.test(path)) return path;
}
