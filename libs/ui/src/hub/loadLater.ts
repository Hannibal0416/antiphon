const loading = new Map<string, Promise<unknown>>();

/**
 * Loads a script of its own the first time that something needs it, as big libraries are not for everyone. It lies next to the hub's
 * script, and puts what it has into `window[name]`. After a failure it can be tried again.
 */
export function loadLater<T>(file: string, name: keyof Window): Promise<T> {
  if (window[name]) return Promise.resolve(window[name] as T);
  const before = loading.get(file) as Promise<T> | undefined;
  if (before) return before;
  const now = new Promise<T>((resolve, reject) => {
    const own = document.querySelector<HTMLScriptElement>('script[data-dist]');
    const script = document.createElement('script');
    script.nonce = own?.nonce ?? '';
    script.src = `${own?.dataset.dist}/${file}.js`;
    script.onload = () => (window[name] ? resolve(window[name] as T) : reject(new Error('its script is empty')));
    script.onerror = () => reject(new Error('its script could not be loaded'));
    document.head.append(script);
  }).catch((err) => {
    loading.delete(file);
    throw err;
  });
  loading.set(file, now);
  return now;
}
