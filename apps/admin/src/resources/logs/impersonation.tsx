import { StatusBadge } from "@/components/StatusBadge";

interface LogParty {
  user_id: string;
  email?: string;
}

export interface LogImpersonation {
  /** The signed-in user who acted. */
  impersonator: LogParty;
  /** The user they acted as. */
  user: LogParty;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function toParty(value: unknown): LogParty | undefined {
  if (!isObject(value) || typeof value.user_id !== "string") return undefined;
  return {
    user_id: value.user_id,
    ...(typeof value.email === "string" ? { email: value.email } : {}),
  };
}

/** Who acted as whom, from a log entry's `details.impersonation`. */
export function getLogImpersonation(
  details: unknown,
): LogImpersonation | undefined {
  if (!isObject(details) || !isObject(details.impersonation)) return undefined;
  const impersonator = toParty(details.impersonation.impersonator);
  const user = toParty(details.impersonation.user);
  return impersonator && user ? { impersonator, user } : undefined;
}

/**
 * Marks a log entry written while a user acted as another one. It names the
 * other of the two: the entry itself already names the user it is about.
 */
export function ImpersonationBadge({
  record,
}: {
  record: { user_id?: string; details?: unknown };
}) {
  const impersonation = getLogImpersonation(record.details);
  if (!impersonation) return null;
  const { impersonator, user } = impersonation;
  const text =
    record.user_id === impersonator.user_id
      ? `Impersonating ${user.email ?? user.user_id}`
      : `Impersonated by ${impersonator.email ?? impersonator.user_id}`;
  return (
    <StatusBadge tone="warning" title={text} className="max-w-64">
      <span className="truncate">{text}</span>
    </StatusBadge>
  );
}
