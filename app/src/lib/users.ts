// Affichage des acteurs : initiales quand définies, sinon courriel.

import type { AppUser } from '../types';

/** Carte courriel → initiales (entrées vides ignorées). */
export function initialsByEmail(users: AppUser[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const u of users) {
    if (u.initials) map.set(u.email, u.initials);
  }
  return map;
}

/** Initiales de l'acteur si connues, sinon son courriel. */
export function actorLabel(map: Map<string, string>, email: string): string {
  return map.get(email) ?? email;
}
