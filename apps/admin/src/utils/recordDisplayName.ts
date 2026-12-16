/**
 * The name a record goes by in the admin: its display name when it has
 * one, then its name, and otherwise its ID. The page title and the
 * breadcrumb both use it (through each resource's recordRepresentation),
 * so they always say the same thing.
 */
export function recordDisplayName(value: object | undefined | null): string {
  if (!value) return "";
  const record = value as Record<string, unknown>;
  for (const key of [
    "display_name",
    "name",
    "friendly_name",
    "title",
    "label",
    "id",
  ]) {
    const value = record[key];
    if (typeof value === "string" ? value !== "" : typeof value === "number") {
      return String(value);
    }
  }
  return "";
}

/** A user's name in the admin: their name, then email, username, phone, ID. */
export function userDisplayName(value: object | undefined | null): string {
  if (!value) return "";
  const record = value as Record<string, unknown>;
  for (const key of ["name", "email", "username", "phone_number", "user_id"]) {
    const value = record[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return "";
}
