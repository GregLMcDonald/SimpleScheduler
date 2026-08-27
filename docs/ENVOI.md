# Envoi de l'horaire par courriel / fax (à revisiter)

Statut : **proposition, non planifié**. Contexte : la secrétaire faxe actuellement l'horaire des
deux prochaines semaines au coordonnateur du bloc opératoire (typiquement le vendredi). On
voudrait un bouton « Envoyer » sur la page Impression, destinations configurées dans Réglages.

## Le problème central : le rendu

Aujourd'hui c'est le NAVIGATEUR qui rend le document (page Impression + CSS print). Un envoi
serveur exige que le backend produise lui-même le document.

**Option A — PDF côté serveur (recommandée)** : une Lambda dédiée avec Chromium headless
(`@sparticuz/chromium` + `puppeteer-core`) rend un gabarit HTML (mêmes données, même layout)
en PDF. Lambda ~1,5 Go de mémoire, ~3–5 s par rendu, cold start ~5 s. Le PDF sert à la fois
au courriel (pièce jointe SES) et au fax (les API de fax prennent un PDF).

**Option B — courriel HTML sans PDF** : le backend construit l'horaire en tableaux HTML dans le
corps du courriel (SES). Trivial à faire, aucun Chromium — mais rien de réutilisable pour le
fax, et le coordonnateur ne peut pas classer/imprimer aussi proprement qu'un PDF.

## Fax : AWS n'a PAS de service de fax

(Twilio a aussi abandonné le sien en 2021.) Il faut un fournisseur tiers d'API fax :

| Fournisseur | Notes | Coût approx. |
|---|---|---|
| SRFax | Canadien, orienté santé (PIPEDA) | ~0,07–0,12 $ CA/page + ~10 $/mois |
| Documo (mFax) | Orienté santé (É.-U.) | similaire |
| Telnyx | API générale | ~0,07 $ US/page + numéro |

Tous : POST d'un PDF + numéro de destination. Considération vie privée : un tiers de plus qui
transporte noms + numéros de dossier — à valider avant de s'engager. **À vérifier d'abord** :
le coordonnateur accepterait-il un courriel avec PDF ? Beaucoup de « fax » se remplacent bien.

## Phasage recommandé

1. **Phase 1 — courriel SES + PDF serveur** : bouton « Envoyer par courriel » sur Impression
   (mêmes contrôles de plage), destinataires configurés dans Réglages (restreints au domaine de
   l'hôpital comme garde-fou), chaque envoi audité. Caveat SES : compte neuf = sandbox — soit
   vérifier l'adresse exacte du coordonnateur (suffisant pour 1–2 destinataires fixes), soit
   demander l'accès production (formulaire simple, ~24 h).
2. **Phase 2 — fax via SRFax**, seulement si le fax est vraiment exigé. Le rendu PDF de la
   phase 1 est la partie difficile ; l'ajout du fax est petit.

## Coûts AWS

Usage réel attendu (quelques envois/semaine) : **0 $ — tout tombe dans le niveau gratuit.**
Le niveau gratuit Lambda (400 000 Go-s/mois, permanent) couvrirait ~65 000 rendus PDF/mois.

Par curiosité, si tout était facturé (ca-central-1, ordres de grandeur 2026) :

| Poste | Calcul | Coût unitaire |
|---|---|---|
| Rendu PDF (Lambda) | 1,5 Go × ~4 s = 6 Go-s × ~0,0000133 $/Go-s (arm64) | **~0,00008 $ / PDF** |
| Courriel SES | 0,10 $ / 1 000 messages | ~0,0001 $ / courriel |
| Pièce jointe SES | 0,12 $/Go sortant ; PDF ~1 Mo | ~0,00012 $ / envoi |
| **Total courriel+PDF** | | **~0,0003 $ / envoi** (≈ 3 300 envois pour 1 $) |
| Fax (tiers, hors AWS) | 2 pages × ~0,10 $ + numéro | ~0,20 $ / fax + ~10 $/mois |

Autrement dit : le courriel est gratuit à toutes fins pratiques ; le fax coûte réellement
quelque chose (le fournisseur, pas AWS).
