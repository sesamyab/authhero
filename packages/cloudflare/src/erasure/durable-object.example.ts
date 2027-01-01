/**
 * REFERENCE ONLY — not part of the published bundle (nothing imports it).
 *
 * The deploy repo owns the Durable Object class, because `cloudflare:workers`
 * only exists in the Workers runtime. One object per tenant, named after the
 * tenant id.
 *
 * wrangler.jsonc:
 * ```jsonc
 * {
 *   "durable_objects": {
 *     "bindings": [{ "name": "ERASURE_BLOCK", "class_name": "ErasureBlock" }]
 *   },
 *   "migrations": [{ "tag": "v1", "new_sqlite_classes": ["ErasureBlock"] }],
 *   // Only this Worker may write to the bucket. Give it a bucket lock rule, so
 *   // nothing can delete or replace an entry.
 *   "r2_buckets": [
 *     { "binding": "ERASURE_JOURNAL", "bucket_name": "erasure-journal" }
 *   ]
 * }
 * ```
 *
 * Worker module:
 * ```ts
 * import { DurableObject } from "cloudflare:workers";
 * import {
 *   ErasureBlockService,
 *   type PermitSubject,
 * } from "@authhero/cloudflare-adapter/erasure";
 *
 * export class ErasureBlock extends DurableObject<Env> {
 *   private readonly service: ErasureBlockService;
 *
 *   constructor(ctx: DurableObjectState, env: Env) {
 *     super(ctx, env);
 *     // Also set when an alarm wakes the object, as long as it is always
 *     // addressed with getByName() or idFromName(). Not with idFromString().
 *     const tenant_id = ctx.id.name;
 *     if (!tenant_id) throw new Error("Address the object by tenant id");
 *     this.service = new ErasureBlockService({
 *       storage: ctx.storage,
 *       bucket: env.ERASURE_JOURNAL,
 *       tenant_id,
 *     });
 *   }
 *
 *   alarm() {
 *     return this.service.alarm();
 *   }
 *
 *   // One RPC method per operation the caller may use, for example:
 *   openPermit(subjects: [PermitSubject, ...PermitSubject[]]) {
 *     return this.service.openPermit(subjects);
 *   }
 *   claimPermit(permit_id: string, claim_id: string) {
 *     return this.service.claimPermit(permit_id, claim_id);
 *   }
 *   closePermit(permit_id: string, claim_id?: string) {
 *     return this.service.closePermit(permit_id, claim_id);
 *   }
 *   // settleClaim() and claims() are for an operator only. Don't offer them to
 *   // the Worker that serves traffic.
 * }
 * ```
 *
 * Never use the object's own point-in-time recovery or `deleteAll()`: the
 * object is what remembers how far the journal goes.
 */
export {};
