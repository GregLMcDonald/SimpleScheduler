// Creates the app table (pk/sk + gsi1) in DynamoDB Local, idempotently.
// Used by `make dev-db`; never points at AWS (fixed localhost endpoint + fake creds).
import {
  CreateTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
  ResourceNotFoundException,
} from '@aws-sdk/client-dynamodb';

const endpoint = process.env.LOCAL_DDB_ENDPOINT ?? 'http://localhost:8000';
const table = process.env.TABLE_NAME ?? 'simplescheduler-dev';

const client = new DynamoDBClient({
  endpoint,
  region: 'local',
  credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
});

try {
  await client.send(new DescribeTableCommand({ TableName: table }));
  console.log(`Table ${table} already exists at ${endpoint}`);
} catch (err) {
  if (!(err instanceof ResourceNotFoundException)) throw err;
  await client.send(
    new CreateTableCommand({
      TableName: table,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [
        { AttributeName: 'pk', AttributeType: 'S' },
        { AttributeName: 'sk', AttributeType: 'S' },
        { AttributeName: 'gsi1pk', AttributeType: 'S' },
        { AttributeName: 'gsi1sk', AttributeType: 'S' },
      ],
      KeySchema: [
        { AttributeName: 'pk', KeyType: 'HASH' },
        { AttributeName: 'sk', KeyType: 'RANGE' },
      ],
      GlobalSecondaryIndexes: [
        {
          IndexName: 'gsi1',
          KeySchema: [
            { AttributeName: 'gsi1pk', KeyType: 'HASH' },
            { AttributeName: 'gsi1sk', KeyType: 'RANGE' },
          ],
          Projection: { ProjectionType: 'ALL' },
        },
      ],
    }),
  );
  console.log(`Created table ${table} at ${endpoint}`);
}
