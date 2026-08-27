# SECURITY — posture actuelle, risques, et améliorations par paliers

Dernière mise à jour : 2026-08-27.

## Ce qui est déjà en place (vérifié)

- **HTTPS partout, appliqué** : CloudFront `redirect-to-https` sur le comportement par défaut
  ET sur `/api/*` (vérifié : `http://` → 301 vers `https://`) ; TLS ≥ 1.2 ; API Gateway
  n'accepte que HTTPS par construction ; l'origine API est appelée en https-only.
- **Auth** : Cognito SRP (le mot de passe ne transite jamais en clair, même sous TLS) ;
  inscription fermée (invitation seulement) ; mots de passe ≥ 12 caractères ;
  `prevent_user_existence_errors` (l'API de login ne révèle pas si un courriel existe).
- **Verrouillage anti-force-brute intégré à Cognito** : après ~5 échecs consécutifs, délais
  exponentiels (doublent à chaque échec, plafond ~15 min). Détails importants :
  - Clé = **le compte (username), pas l'IP d'origine**. Une attaque distribuée contre un compte
    est quand même freinée ; en revanche un attaquant qui connaît le courriel d'un médecin peut
    lui infliger ces délais (nuisance de disponibilité, auto-résolue en minutes — pas une brèche).
  - Seuils fixés par AWS : **non configurables, non visibles** au palier standard. Si l'IP
    devait compter un jour : WAF s'attache directement au user pool Cognito (rate-limit par IP,
    ~5 $/mois), ou palier Plus (auth adaptative par IP/appareil — surdimensionné pour 3 comptes).
  - Ces événements sont invisibles par défaut ; les échecs `InitiateAuth` sont dans CloudTrail
    (alarme possible — voir palier 2).
  - Les tentatives de connexion vont DIRECTEMENT à Cognito — pas à notre Lambda — et les appels
    d'authentification ne sont pas facturés à l'appel (tarification par utilisateur actif/mois,
    50 000 gratuits). Forcer le login ne nous coûte rien.
- **API** : chaque requête `/api/*` exige un JWT vérifié (aws-jwt-verify) ; 401 sinon.
  Throttling API Gateway : 10 req/s, rafale 20.
- **Données** : PII chiffrée applicativement (KMS) avant DynamoDB ; PII jamais dans les URLs
  ni les logs ; table chiffrée (CMK) ; PITR activé ; journal d'audit ; purge irréversible.
- **IAM** : rôle Lambda au plus petit privilège (actions DynamoDB énumérées sur la table,
  KMS Encrypt/Decrypt sur la clé, 2 actions Cognito sur le pool).

## Le vrai vecteur de coût : du trafic-poubelle vers /api/*

Une requête non authentifiée sur `/api/*` traverse CloudFront → API Gateway → Lambda (c'est la
Lambda qui rejette le jeton). Un « joker » qui arrose l'API paie donc nos factures :

- Plafond imposé par le throttling : 10 req/s soutenues ≈ 26 M requêtes/mois, pire cas.
  Mécanique : token bucket (rafale 20, recharge 10/s) — **aucune file d'attente**, l'excédent
  reçoit un 429 immédiat d'API Gateway (la Lambda n'est ni exécutée ni facturée). Le seau est
  PARTAGÉ entre tous les clients : pendant une attaque, les utilisateurs légitimes mangent
  aussi des 429 — le throttle protège la facture, pas la disponibilité (c'est le rôle du
  rate-limit par IP du WAF, palier 2).
- Pire cas mensuel ≈ API GW ~26 $ + Lambda ~8 $ + CloudFront ~25 $ ≈ **~60 $/mois**,
  soit ~2 $/jour. Désagréable, pas catastrophique — et visible immédiatement avec une alerte
  de facturation. C'est le plafond, pas l'attente.
- À noter : l'URL directe `execute-api` contourne CloudFront (mais PAS le throttling ni
  l'auth). Voir palier 2.

## Palier 1 — à faire maintenant (gratuit, ~1 h)

1. **Alerte de facturation** (AWS Budgets, p. ex. seuil 10 $/mois, courriel). C'est LA défense
   proportionnée au risque réel ici : le risque est un coût, l'alerte le rend visible. 0 $
   (2 budgets gratuits).
2. **En-têtes de sécurité** : aucun en-tête n'est servi actuellement (vérifié). Attacher la
   politique gérée CloudFront `SecurityHeadersPolicy` (HSTS, X-Content-Type-Options,
   X-Frame-Options, Referrer-Policy) au comportement par défaut. Une ligne de Terraform, 0 $.
3. **Suite d'auto-vérification** : `node scripts/security-check.mjs` (fournie) — redirection
   HTTPS, 401 sans jeton / jeton invalide sur chaque endpoint, absence de CORS permissif,
   présence des en-têtes, non-fuite d'existence des comptes. À relancer après tout changement
   d'infra. 0 $.

## Palier 2 — bientôt (quelques $/mois, ~1–2 h)

4. **Verrouiller l'URL directe `execute-api`** : CloudFront injecte un en-tête secret
   (origin custom header) ; la Lambda rejette toute requête sans lui. Ferme le contournement
   de CloudFront (et donc du futur WAF). 0 $.
5. **AWS WAF sur CloudFront** avec une règle de rate-limit par IP (p. ex. 300 req/5 min) +
   les managed rules de base (AWSManagedRulesCommonRuleSet). Coût : 5 $/mois (web ACL)
   + ~2 $/mois (règles) + 0,60 $/M requêtes ≈ **~7–8 $/mois**. À activer si l'alerte de
   facturation se déclenche un jour, ou préventivement si 8 $/mois est acceptable — il
   transforme le pire cas « 60 $/mois » en bruit de fond.
6. **Rétention/alarme CloudWatch** : alarme sur un taux anormal de 401/500 (SNS → courriel). ~0 $.

## Palier 3 — plus tard / si le contexte le justifie

7. **Cognito Plus tier (protection avancée)** : détection d'identifiants compromis, blocage
   adaptatif. Coûteux en proportion (facturation par MAU au palier Plus) pour 3 utilisateurs —
   probablement excessif ici.
8. **CloudTrail organisé + GuardDuty** (~4–8 $/mois à cette échelle) : détection d'anomalies
   côté compte AWS (exfiltration de clés, appels inhabituels). Pertinent si le compte AWS
   héberge d'autres charges.
9. **Test d'intrusion / revue externe** avant tout élargissement (autres cliniques, plus
   d'utilisateurs, données cliniques).

## Réponses courtes aux questions fréquentes

- *« Le HTTPS est-il forcé ? »* Oui — 301 systématique en HTTP, TLS ≥ 1.2, et l'app n'émet
  que des URLs relatives `/api` (même origine).
- *« Une tentative de login = une exécution Lambda ? »* Non. Le login parle à Cognito
  directement ; notre Lambda n'est sollicitée que par les appels `/api/*`.
- *« Faut-il le WAF tout de suite ? »* Le throttling plafonne déjà le pire cas à ~2 $/jour.
  Budget-alert d'abord (palier 1), WAF ensuite (palier 2) — dans cet ordre.
