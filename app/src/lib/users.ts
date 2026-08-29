// Actor display: initials when set, email otherwise.

import type { AppUser } from '../types';

/**
 * Email → initials map (empty entries ignored). A re-invited email may collide
 * with soft-deleted tombstones; resolution rule (CONTRACT.md): an ACTIVE user
 * wins, otherwise the tombstone with the newest deletedAt.
 */
export function initialsByEmail(users: AppUser[]): Map<string, string> {
  const map = new Map<string, string>();
  const tombstones = users
    .filter((u) => u.deleted)
    .sort((a, b) => (a.deletedAt ?? '').localeCompare(b.deletedAt ?? ''));
  for (const u of tombstones) {
    if (u.initials) map.set(u.email, u.initials);
  }
  for (const u of users) {
    if (!u.deleted && u.initials) map.set(u.email, u.initials);
  }
  return map;
}

/** Actor's initials when known, their email otherwise. */
export function actorLabel(map: Map<string, string>, email: string): string {
  return map.get(email) ?? email;
}
