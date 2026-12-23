import { eq, and, count as countFn, asc, desc } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { Form, ListParams } from "@authhero/adapter-interfaces";
import { forms } from "../schema/sqlite";
import { removeNullProperties, parseJsonIfString } from "../helpers/transform";
import { buildLuceneFilter, sanitizeLuceneQuery } from "../helpers/filter";
import {
  isKeysetRequest,
  keysetCondition,
  keysetOrderBy,
  keysetTake,
  sliceWithNext,
} from "../helpers/paginate";
import type { DrizzleDb } from "./types";

const JSON_FIELDS = ["nodes", "start", "ending"] as const;
const SEARCHABLE_COLUMNS = ["name"];
const ALLOWED_Q_FIELDS = ["id", ...SEARCHABLE_COLUMNS];

function sqlToForm(row: typeof forms.$inferSelect) {
  const { tenant_id: _, ...rest } = row;
  const parsed: any = { ...rest };
  for (const field of JSON_FIELDS) {
    parsed[field] = parseJsonIfString(rest[field] as string);
  }
  return removeNullProperties(parsed);
}

export function createFormsAdapter(db: DrizzleDb) {
  return {
    async create(tenant_id: string, params: any): Promise<Form> {
      const now = new Date().toISOString();
      const id = nanoid();

      const values: any = {
        id,
        tenant_id,
        name: params.name,
        messages: params.messages,
        languages: params.languages,
        translations: params.translations,
        style: params.style,
        created_at: now,
        updated_at: now,
      };

      for (const field of JSON_FIELDS) {
        values[field] = JSON.stringify(
          params[field] || (field === "nodes" ? [] : {}),
        );
      }

      await db.insert(forms).values(values);

      return {
        id,
        ...params,
        created_at: now,
        updated_at: now,
      };
    },

    async get(tenant_id: string, form_id: string): Promise<Form | null> {
      const result = await db
        .select()
        .from(forms)
        .where(and(eq(forms.tenant_id, tenant_id), eq(forms.id, form_id)))
        .get();

      if (!result) return null;

      const { tenant_id: _, ...rest } = result;
      const parsed: any = { ...rest };
      for (const field of JSON_FIELDS) {
        parsed[field] = parseJsonIfString(rest[field] as string);
      }
      return removeNullProperties(parsed);
    },

    async update(
      tenant_id: string,
      form_id: string,
      params: Partial<Form>,
    ): Promise<boolean> {
      const updateData: any = {
        updated_at: new Date().toISOString(),
      };

      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) {
          if (JSON_FIELDS.includes(key as any)) {
            updateData[key] = JSON.stringify(value);
          } else {
            updateData[key] = value;
          }
        }
      }

      const results = await db
        .update(forms)
        .set(updateData)
        .where(and(eq(forms.tenant_id, tenant_id), eq(forms.id, form_id)))
        .returning();

      return results.length > 0;
    },

    async list(tenant_id: string, params?: ListParams) {
      const {
        page = 0,
        per_page = 50,
        include_totals = false,
        sort,
        q,
      } = params || {};

      const conditions = [eq(forms.tenant_id, tenant_id)];
      if (q) {
        // Sanitize first so only whitelisted fields reach buildLuceneFilter;
        // otherwise a clause like `q=tenant_id:other` would emit SQL against
        // arbitrary columns and bypass the tenant boundary.
        const sanitized = sanitizeLuceneQuery(q, ALLOWED_Q_FIELDS);
        if (sanitized) {
          const filter = buildLuceneFilter(
            forms,
            sanitized,
            SEARCHABLE_COLUMNS,
          );
          if (filter) conditions.push(filter);
        }
      }
      const whereClause = and(...conditions);

      // Keyset (checkpoint) pagination: from/take. Fixed created_at desc order
      // with an id tiebreaker and no total.
      if (isKeysetRequest(params)) {
        const cols = {
          sortColumn: forms.created_at,
          idColumn: forms.id,
          sortOrder: "desc" as const,
        };
        const take = keysetTake(params);
        const cond = keysetCondition(params, cols);
        const rows = await db
          .select()
          .from(forms)
          .where(cond ? and(whereClause, cond) : whereClause)
          .orderBy(...keysetOrderBy(cols))
          .limit(take + 1);
        const { rows: pageRows, next } = sliceWithNext(
          rows,
          take,
          "created_at",
          "id",
        );
        const keysetForms = pageRows.map(sqlToForm);
        return {
          forms: keysetForms,
          start: 0,
          limit: take,
          length: keysetForms.length,
          next,
        };
      }

      let query = db.select().from(forms).where(whereClause).$dynamic();

      if (sort?.sort_by) {
        const col = (forms as any)[sort.sort_by];
        if (col) {
          query = query.orderBy(
            sort.sort_order === "desc" ? desc(col) : asc(col),
          );
        }
      }

      const results = await query.offset(page * per_page).limit(per_page);
      const mapped = results.map(sqlToForm);

      if (!include_totals) {
        return { forms: mapped };
      }

      const [countResult] = await db
        .select({ count: countFn() })
        .from(forms)
        .where(whereClause);

      return {
        forms: mapped,
        start: page * per_page,
        limit: per_page,
        length: Number(countResult?.count ?? 0),
      };
    },

    async remove(tenant_id: string, form_id: string): Promise<boolean> {
      const results = await db
        .delete(forms)
        .where(and(eq(forms.tenant_id, tenant_id), eq(forms.id, form_id)))
        .returning();

      return results.length > 0;
    },
  };
}
