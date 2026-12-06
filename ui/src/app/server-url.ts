export function serverUrl(kind: 'http' | 'socket'): string {
  const configured = document.querySelector<HTMLMetaElement>(`meta[name="piano-${kind}-url"]`)?.content;
  if (configured === 'same-origin') return window.location.origin;
  const url = new URL(window.location.href);
  url.port = kind === 'http' ? '3000' : '1234';
  return configured || url.origin;
}
