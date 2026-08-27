// Actor display: initials when set, email otherwise.

import type { AppUser } from '../types';

/** Email → initials map (empty entries ignored). */
export function initialsByEmail(users: AppUser[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const u of users) {
    if (u.initials) map.set(u.email, u.initials);
  }
  return map;
}

/** Actor's initials when known, their email otherwise. */
export function actorLabel(map: Map<string, string>, email: string): string {
  return map.get(email) ?? email;
}
