import { randomUUID } from 'node:crypto';
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from './db';
import { encryptString } from './crypto';
import type { AuditEntry } from './types';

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
