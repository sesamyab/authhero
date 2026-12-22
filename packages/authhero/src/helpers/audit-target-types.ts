import { z } from "@hono/zod-openapi";

/** Target entity types whose id identifies an affected user. For these, the
 *  flat log's `user_id` is the target (the user the operation acted on) rather
 *  than the actor — matching Auth0, e.g. "Delete a User" logs the deleted user.
 *  Shared by `helpers/logging.ts` (write path) and
 *  `outbox-destinations/logs.ts` (outbox transform) so the two never drift. */
export const USER_TARGET_TYPES = new Set(["user", "identity"]);

type SubjectEvent = {
  actor: { id?: string; email?: string };
  target?: { type: string; id: string };
  details?: Record<string, unknown>;
};

const impersonatedUserSchema = z.object({
  user: z.object({ user_id: z.string(), email: z.string().optional() }),
});

/** The user an event's actor acts as, from its `details.impersonation`. */
function impersonatedUser(event: SubjectEvent) {
  return impersonatedUserSchema.safeParse(event.details?.impersonation).data
    ?.user;
}

/** The flat log's `user_id` for an audit event: the target for user-scoped
 *  operations, otherwise the actor. The caller of a management operation is
 *  carried separately in `request.auth`. The actor of an impersonated event is
 *  the impersonator, while the event is about the user they act as (or the one
 *  the caller named, which an event without a target type keeps in
 *  `target.id`). */
export function logSubjectUserId(event: SubjectEvent): string {
  if (event.target && USER_TARGET_TYPES.has(event.target.type)) {
    return event.target.id || event.actor.id || "";
  }
  const user = impersonatedUser(event);
  if (user) {
    return (
      (event.target?.type === "unknown" ? event.target.id : "") || user.user_id
    );
  }
  return event.actor.id || "";
}

/** The flat log's `user_name` for an audit event. `actor.email` only names the
 *  actor, so it is used only when the log subject is the actor — a user-scoped
 *  operation by an admin must not pair the target's `user_id` with the admin's
 *  email. */
export function logSubjectUserName(event: SubjectEvent): string | undefined {
  const subjectId = logSubjectUserId(event);
  if (subjectId === (event.actor.id || "")) return event.actor.email;
  const user = impersonatedUser(event);
  return user?.user_id === subjectId ? user.email : undefined;
}
