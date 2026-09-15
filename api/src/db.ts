import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { LOCAL_DDB_ENDPOINT, LOCAL_DEV } from './local';

export const TABLE = process.env.TABLE_NAME ?? 'simplescheduler';

// LOCAL_DEV: DynamoDB Local with throwaway credentials — no AWS account involved.
const client = LOCAL_DEV
  ? new DynamoDBClient({
      endpoint: LOCAL_DDB_ENDPOINT,
      region: 'local',
      credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
    })
  : new DynamoDBClient({});

export const ddb = DynamoDBDocumentClient.from(client, {
  marshallOptions: { removeUndefinedValues: true },
});
