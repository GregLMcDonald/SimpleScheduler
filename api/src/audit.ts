import { randomUUID } from 'node:crypto';
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from './db';
import { decryptString, encryptString } from './crypto';
import type { AuditEntry } from './types';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AuditItem {
  pk: string;
  sk: string;
  gsi1pk: string;
  gsi1sk: string;
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  entityType: AuditEntry['entityType'];
  entityId: string;
  summary: string;
  encDetail?: string;
}

/** Maps a stored audit item to an API AuditEntry (decrypts encDetail, derives patientId from pk). */
export async function auditItemToEntry(it: AuditItem): Promise<AuditEntry> {
  const entry: AuditEntry = {
    id: it.id,
    timestamp: it.timestamp,
    actor: it.actor,
    action: it.action,
    entityType: it.entityType,
    entityId: it.entityId,
    summary: it.summary,
    detail: it.encDetail ? await decryptString(it.encDetail) : null,
  };
  if (it.entityType === 'patient' || it.entityType === 'slot') {
    const entityKey = it.pk.slice('AUDIT#'.length);
    if (UUID_RE.test(entityKey)) entry.patientId = entityKey;
  }
  return entry;
}

export interface AuditInput {
  actor: string;
  action: string;
  entityType: AuditEntry['entityType'];
  /** Partition grouping: patientId for patient-related actions so purge can sweep pk = AUDIT#<patientId>. */
  entityKey: string;
  entityId: string;
  /** PII-free by construction. */
  summary: string;
  /** Human-readable diff, MAY contain PII — stored KMS-encrypted as encDetail. */
  detail?: string | null;
}

/**
 * Writes one audit entry.
 * `summary` must NEVER contain PII; PII goes only into `detail`, which is
 * KMS-encrypted into the `encDetail` attribute.
 */
export async function writeAudit(input: AuditInput): Promise<void> {
  const timestamp = new Date().toISOString();
  const sk = `${timestamp}#${randomUUID().slice(0, 8)}`;
  const item: Record<string, unknown> = {
    pk: `AUDIT#${input.entityKey}`,
    sk,
    gsi1pk: 'AUDIT',
    gsi1sk: sk,
    id: randomUUID(),
    timestamp,
    actor: input.actor,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    summary: input.summary,
  };
  if (input.detail) {
    item.encDetail = await encryptString(input.detail);
  }
  await ddb.send(new PutCommand({ TableName: TABLE, Item: item }));
}
