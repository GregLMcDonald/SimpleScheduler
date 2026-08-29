// Per-user display preferences in localStorage.
//
// Keys are namespaced by the Cognito sub (`horaire.<sub>.<name>`) so that on a
// shared computer one physician's preferences never leak into a colleague's
// session. The sub is a UUID — never an email, never patient data (CONTRACT.md).
// Every access is try/catch-wrapped: private mode degrades to defaults.

function key(sub: string | null, name: string): string {
  return sub ? `horaire.${sub}.${name}` : `horaire.${name}`;
}

/**
 * Reads a preference. `legacyKey` (the old global, non-namespaced key) is
 * consulted once as a fallback for values saved before per-user namespacing;
 * the value is then re-saved under the namespaced key.
 */
export function loadPref(sub: string | null, name: string, legacyKey?: string): string | null {
  try {
    const v = localStorage.getItem(key(sub, name));
    if (v !== null) return v;
    if (legacyKey && sub) {
      const legacy = localStorage.getItem(legacyKey);
      if (legacy !== null) {
        localStorage.setItem(key(sub, name), legacy);
        return legacy;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function savePref(sub: string | null, name: string, value: string): void {
  try {
    localStorage.setItem(key(sub, name), value);
  } catch {
    // localStorage unavailable — preference not persisted
  }
}
