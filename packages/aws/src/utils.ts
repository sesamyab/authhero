import {
  GetCommand,
  PutCommand,
  DeleteCommand,
  QueryCommand,
  UpdateCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { DynamoDBContext, DynamoDBBaseItem } from "./types";
import { ListParams, splitRangeClauses } from "@authhero/adapter-interfaces";
import { decodeDynamoCursor, encodeDynamoCursor } from "./cursor";

/**
 * Transactional write operation for DynamoDB
 * Allows multiple put/delete operations to be atomic
 */
export async function transactWriteItems(
  ctx: DynamoDBContext,
  items: Array<{
    type: "put" | "delete";
    item?: DynamoDBBaseItem;
    pk?: string;
    sk?: string;
    conditionExpression?: string;
  }>,
): Promise<void> {
  const transactItems = items.map((op) => {
    if (op.type === "put" && op.item) {
      return {
        Put: {
          TableName: ctx.tableName,
          Item: op.item as unknown as Record<string, unknown>,
          ConditionExpression: op.conditionExpression,
        },
      };
    } else if (op.type === "delete" && op.pk && op.sk) {
      return {
        Delete: {
          TableName: ctx.tableName,
          Key: { PK: op.pk, SK: op.sk },
        },
      };
    }
    throw new Error("Invalid transaction operation");
  });

  await ctx.client.send(
    new TransactWriteCommand({
      TransactItems: transactItems,
    }),
  );
}

/**
 * Generic get operation for DynamoDB
 */
export async function getItem<T>(
  ctx: DynamoDBContext,
  pk: string,
  sk: string,
  options: { consistentRead?: boolean } = {},
): Promise<T | null> {
  const result = await ctx.client.send(
    new GetCommand({
      TableName: ctx.tableName,
      Key: { PK: pk, SK: sk },
      ConsistentRead: options.consistentRead,
    }),
  );

  return (result.Item as T) || null;
}

/** A write was refused because its condition did not hold. */
export function isConditionFailure(error: unknown): boolean {
  return (
    error instanceof Error && error.name === "ConditionalCheckFailedException"
  );
}

/**
 * Generic put operation for DynamoDB
 * @param dynamoItem - The DynamoDB item with PK, SK, etc.
 * @param options - Optional settings including condition expression
 */
export async function putItem(
  ctx: DynamoDBContext,
  dynamoItem: DynamoDBBaseItem,
  options?: { conditionExpression?: string },
): Promise<void> {
  await ctx.client.send(
    new PutCommand({
      TableName: ctx.tableName,
      Item: dynamoItem as unknown as Record<string, unknown>,
      ConditionExpression: options?.conditionExpression,
    }),
  );
}

/**
 * Generic delete operation for DynamoDB
 */
export async function deleteItem(
  ctx: DynamoDBContext,
  pk: string,
  sk: string,
): Promise<boolean> {
  await ctx.client.send(
    new DeleteCommand({
      TableName: ctx.tableName,
      Key: { PK: pk, SK: sk },
    }),
  );

  return true;
}

/**
 * Generic query operation for DynamoDB
 */
export async function queryItems<T>(
  ctx: DynamoDBContext,
  pk: string,
  options?: {
    skPrefix?: string;
    skValue?: string;
    indexName?: string;
    limit?: number;
    startKey?: Record<string, unknown>;
    scanIndexForward?: boolean;
    /**
     * Strongly consistent read. Base table only: DynamoDB rejects it on a
     * global secondary index, so it is ignored when `indexName` is set.
     */
    consistentRead?: boolean;
  },
): Promise<{ items: T[]; lastKey?: Record<string, unknown> }> {
  const {
    skPrefix,
    skValue,
    indexName,
    limit,
    startKey,
    scanIndexForward = true,
    consistentRead,
  } = options || {};

  let keyConditionExpression = indexName ? `${indexName}PK = :pk` : "PK = :pk";
  const expressionAttributeValues: Record<string, unknown> = {
    ":pk": pk,
  };

  if (skPrefix) {
    const skAttr = indexName ? `${indexName}SK` : "SK";
    keyConditionExpression += ` AND begins_with(${skAttr}, :skPrefix)`;
    expressionAttributeValues[":skPrefix"] = skPrefix;
  } else if (skValue) {
    const skAttr = indexName ? `${indexName}SK` : "SK";
    keyConditionExpression += ` AND ${skAttr} = :sk`;
    expressionAttributeValues[":sk"] = skValue;
  }

  const result = await ctx.client.send(
    new QueryCommand({
      TableName: ctx.tableName,
      IndexName: indexName,
      KeyConditionExpression: keyConditionExpression,
      ExpressionAttributeValues: expressionAttributeValues,
      Limit: limit,
      ExclusiveStartKey: startKey,
      ScanIndexForward: scanIndexForward,
      ConsistentRead: consistentRead && !indexName ? true : undefined,
    }),
  );

  return {
    items: (result.Items as T[]) || [],
    lastKey: result.LastEvaluatedKey,
  };
}

/**
 * Read every item of a partition (or GSI partition), following
 * LastEvaluatedKey until DynamoDB has returned the whole result set.
 */
export async function queryAllItems<T>(
  ctx: DynamoDBContext,
  pk: string,
  options?: { skPrefix?: string; indexName?: string; consistentRead?: boolean },
): Promise<T[]> {
  const items: T[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const result = await queryItems<T>(ctx, pk, { ...options, startKey });
    items.push(...result.items);
    startKey = result.lastKey;
  } while (startKey);
  return items;
}

/** True when the caller asked for keyset (checkpoint) pagination. */
export function isKeysetRequest(params?: ListParams): boolean {
  return params?.from !== undefined || params?.take !== undefined;
}

/** Sorts after every character that can follow a sort-key prefix. */
const MAX_CHARACTER = "\u{10FFFF}";

/**
 * Orders strings as DynamoDB orders string keys: by UTF-8 bytes, which is the
 * order of the code points. JavaScript's `<` compares UTF-16 units and puts
 * U+E000–U+FFFF after the characters above them.
 */
export function compareKeys(a: string, b: string): number {
  const left = Array.from(a, (character) => character.codePointAt(0) ?? 0);
  const right = Array.from(b, (character) => character.codePointAt(0) ?? 0);
  for (const [index, codePoint] of left.entries()) {
    const other = right[index];
    if (other === undefined) return 1;
    if (codePoint !== other) return codePoint - other;
  }
  return left.length - right.length;
}

/**
 * The part of the sort-key range that `field:>value` / `field:<value` clauses
 * in `q` leave over, for a list whose sort key is `skPrefix` followed by that
 * field. `BETWEEN` is inclusive, so the given values themselves are returned
 * as `excluded`.
 */
function cursorRange(
  q: string | undefined,
  field: string,
  skPrefix: string,
): { low: string; high: string; excluded: Set<string> } | undefined {
  const { ranges } = splitRangeClauses(q ?? "", field);
  if (ranges.length === 0) return undefined;

  let low = skPrefix;
  let high = skPrefix + MAX_CHARACTER;
  const excluded = new Set<string>();
  for (const { operator, value } of ranges) {
    const key = skPrefix + value;
    excluded.add(key);
    if (operator === ">" && compareKeys(key, low) > 0) low = key;
    if (operator === "<" && compareKeys(key, high) < 0) high = key;
  }
  return { low, high, excluded };
}

/**
 * Query with pagination support.
 *
 * Two modes, picked by which parameters the caller supplied:
 *
 * - **Keyset (checkpoint)** — `from`/`take`. `from` is an OPAQUE cursor (see
 *   `encodeDynamoCursor`) wrapping DynamoDB's own `LastEvaluatedKey`, so a page
 *   resumes natively via `ExclusiveStartKey` with no scanning of skipped rows.
 *   Returns `next` when a further page may exist, and no `total` — matching
 *   Auth0's checkpoint responses and the SQL adapters.
 * - **Offset** — `page`/`per_page`. Unchanged, including the read-and-discard
 *   loop DynamoDB forces on us (it has no native offset). The admin UI uses
 *   this, and it is what `include_totals` is for.
 *
 * `cursorField` names the field the sort key consists of after `skPrefix`.
 * Offset mode then honors `sort` on that field and `field:>value` /
 * `field:<value` in `q`, which is what a walk with `fetchAll` needs. Other
 * sorts and filters have no key to run on and are not applied.
 *
 * `keep` leaves items out of an offset page and reads on until the page is
 * full, so that a short page still means the last one. A keyset page may be
 * short; there `next` tells whether more follows. `total` counts every item.
 */
export async function queryWithPagination<T>(
  ctx: DynamoDBContext,
  pk: string,
  params: ListParams = {},
  options?: {
    skPrefix?: string;
    indexName?: string;
    scanIndexForward?: boolean;
    cursorField?: string;
    keep?: (item: T) => Promise<boolean>;
  },
): Promise<{
  items: T[];
  start: number;
  limit: number;
  length: number;
  total?: number;
  /** Opaque cursor for the next page; keyset mode only, absent on the last. */
  next?: string;
}> {
  const { page, per_page, include_totals = false, from, take } = params;
  const { skPrefix, indexName, cursorField, keep } = options || {};
  let scanIndexForward = options?.scanIndexForward ?? true;

  const limit = take || per_page || 50;

  let keyConditionExpression = indexName ? `${indexName}PK = :pk` : "PK = :pk";
  const expressionAttributeValues: Record<string, unknown> = {
    ":pk": pk,
  };

  if (skPrefix) {
    const skAttr = indexName ? `${indexName}SK` : "SK";
    keyConditionExpression += ` AND begins_with(${skAttr}, :skPrefix)`;
    expressionAttributeValues[":skPrefix"] = skPrefix;
  }

  if (isKeysetRequest(params)) {
    // A malformed cursor, or one minted by a different query, decodes to null
    // and starts the walk from the beginning rather than reaching DynamoDB as a
    // key that disagrees with the key conditions — which surfaces as an
    // unhandled ValidationException driven by a query parameter.
    const startKey = from
      ? (decodeDynamoCursor(from, { pk, indexName, skPrefix }) ?? undefined)
      : undefined;

    const result = await ctx.client.send(
      new QueryCommand({
        TableName: ctx.tableName,
        IndexName: indexName,
        KeyConditionExpression: keyConditionExpression,
        ExpressionAttributeValues: expressionAttributeValues,
        Limit: limit,
        ExclusiveStartKey: startKey,
        ScanIndexForward: scanIndexForward,
      }),
    );

    const items = (result.Items as T[]) || [];
    // DynamoDB returns LastEvaluatedKey whenever it stopped early — including
    // when it happened to stop exactly at the end of the data — so `next` can
    // point at an empty final page. That is DynamoDB's documented behaviour and
    // the walk still terminates; the alternative (a lookahead query per page)
    // costs a read to save a caller one.
    const next = result.LastEvaluatedKey
      ? encodeDynamoCursor(result.LastEvaluatedKey)
      : undefined;

    return {
      items,
      start: 0,
      limit,
      length: items.length,
      next,
    };
  }

  const skip = (page || 0) * limit;

  const skAttribute = indexName ? `${indexName}SK` : "SK";
  let excluded: Set<string> | undefined;
  if (cursorField && skPrefix) {
    if (params.sort?.sort_by === cursorField) {
      scanIndexForward = params.sort.sort_order !== "desc";
    }
    const range = cursorRange(params.q, cursorField, skPrefix);
    if (range) {
      // An empty range: BETWEEN rejects bounds in the wrong order.
      if (compareKeys(range.low, range.high) > 0) {
        return {
          items: [],
          start: skip,
          limit,
          length: 0,
          total: include_totals ? 0 : undefined,
        };
      }
      // A key takes one condition, and this one implies the prefix.
      keyConditionExpression = `${indexName ? `${indexName}PK` : "PK"} = :pk AND ${skAttribute} BETWEEN :low AND :high`;
      delete expressionAttributeValues[":skPrefix"];
      expressionAttributeValues[":low"] = range.low;
      expressionAttributeValues[":high"] = range.high;
      excluded = range.excluded;
    }
  }
  const isExcluded = (item: Record<string, unknown>) => {
    const key = item[skAttribute];
    return typeof key === "string" && excluded?.has(key) === true;
  };

  // If we need to skip items, we need to query more and filter
  // This is a limitation of DynamoDB - no native offset support
  let allItems: T[] = [];
  let lastKey: Record<string, unknown> | undefined;
  let totalFetched = 0;

  // Fetch items until we have enough for the requested page
  const targetCount = skip + limit;

  while (totalFetched < targetCount) {
    const result = await ctx.client.send(
      new QueryCommand({
        TableName: ctx.tableName,
        IndexName: indexName,
        KeyConditionExpression: keyConditionExpression,
        ExpressionAttributeValues: expressionAttributeValues,
        Limit: Math.min(targetCount - totalFetched, 1000),
        ExclusiveStartKey: lastKey,
        ScanIndexForward: scanIndexForward,
      }),
    );

    let items = (result.Items ?? []).filter((item) => !isExcluded(item)) as T[];
    if (keep) {
      const kept = await Promise.all(items.map(keep));
      items = items.filter((_, index) => kept[index]);
    }
    allItems = allItems.concat(items);
    totalFetched += items.length;
    lastKey = result.LastEvaluatedKey;

    if (!lastKey) break;
  }

  // Slice to get the requested page
  const pageItems = allItems.slice(skip, skip + limit);

  // Get total count if requested
  let totalCount = allItems.length;
  if (include_totals && lastKey) {
    // Count remaining items
    let countLastKey: Record<string, unknown> | undefined = lastKey;
    while (countLastKey) {
      const countResult = await ctx.client.send(
        new QueryCommand({
          TableName: ctx.tableName,
          IndexName: indexName,
          KeyConditionExpression: keyConditionExpression,
          ExpressionAttributeValues: expressionAttributeValues,
          Select: "COUNT",
          ExclusiveStartKey: countLastKey,
        }),
      );
      totalCount += countResult.Count || 0;
      countLastKey = countResult.LastEvaluatedKey;
    }
  }

  return {
    items: pageItems,
    start: skip,
    limit,
    length: pageItems.length,
    total: include_totals ? totalCount : undefined,
  };
}

/**
 * Generic update operation for DynamoDB
 */
export async function updateItem(
  ctx: DynamoDBContext,
  pk: string,
  sk: string,
  updates: Record<string, unknown>,
  condition?: {
    /** ANDed with the item-exists check, evaluated atomically with the write. */
    expression: string;
    names?: Record<string, string>;
    values?: Record<string, unknown>;
  },
): Promise<boolean> {
  // Filter out undefined values and build update expression
  const filteredUpdates = Object.entries(updates).filter(
    ([, value]) => value !== undefined,
  );

  if (filteredUpdates.length === 0) {
    return true;
  }

  const updateExpression =
    "SET " +
    filteredUpdates
      .map(([_key], index) => `#attr${index} = :val${index}`)
      .join(", ");

  const expressionAttributeNames: Record<string, string> = {};
  const expressionAttributeValues: Record<string, unknown> = {};

  filteredUpdates.forEach(([key, value], index) => {
    expressionAttributeNames[`#attr${index}`] = key;
    expressionAttributeValues[`:val${index}`] = value;
  });

  await ctx.client.send(
    new UpdateCommand({
      TableName: ctx.tableName,
      Key: { PK: pk, SK: sk },
      UpdateExpression: updateExpression,
      ConditionExpression: condition
        ? `attribute_exists(PK) AND (${condition.expression})`
        : "attribute_exists(PK)",
      ExpressionAttributeNames: {
        ...expressionAttributeNames,
        ...condition?.names,
      },
      ExpressionAttributeValues: {
        ...expressionAttributeValues,
        ...condition?.values,
      },
    }),
  );

  return true;
}

/**
 * Remove DynamoDB metadata fields from an item
 */
export function stripDynamoDBFields<T>(
  item: T,
): Omit<
  T,
  "PK" | "SK" | "GSI1PK" | "GSI1SK" | "GSI2PK" | "GSI2SK" | "entityType" | "ttl"
> {
  const { PK, SK, GSI1PK, GSI1SK, GSI2PK, GSI2SK, entityType, ttl, ...rest } =
    item as any;
  return rest as Omit<
    T,
    | "PK"
    | "SK"
    | "GSI1PK"
    | "GSI1SK"
    | "GSI2PK"
    | "GSI2SK"
    | "entityType"
    | "ttl"
  >;
}

/**
 * Remove null/undefined properties from an object
 */
export function removeNullProperties<T>(obj: T): T {
  const result = { ...obj } as any;
  for (const key in result) {
    if (result[key] === null || result[key] === undefined) {
      delete result[key];
    }
  }
  return result as T;
}
