/**
 * Mapping between the stored action record and the edit form's values.
 *
 * The API models the trigger an action runs on as a `supported_triggers`
 * array, while the form edits a single `trigger_id`. These two functions are
 * the only place that conversion happens, in both directions, so an existing
 * action loads with its trigger selected instead of an empty one.
 */

import { getTriggerName } from "../hooks/hookConstants";

export type ActionSecret = { name: string; value?: string };
export type ActionTrigger = { id?: string; version?: string };

export type ActionRecord = {
  id?: string | number;
  tenant_id?: string;
  created_at?: string;
  updated_at?: string;
  status?: string;
  deployed_at?: string;
  supported_triggers?: ActionTrigger[];
  secrets?: ActionSecret[];
  trigger_id?: string;
} & Record<string, unknown>;

/** The Auth0-facing trigger ids an action can be bound to. */
export const ACTION_TRIGGER_IDS = [
  "validate-registration-username",
  "post-login",
  "credentials-exchange",
  "pre-user-registration",
  "post-user-registration",
  "pre-user-update",
  "post-user-update",
  "pre-user-deletion",
  "post-user-deletion",
  "pre-screen",
  "custom-email-provider",
  "custom-phone-provider",
  // Not bindable: a token exchange profile references the action by id.
  "custom-token-exchange",
] as const;

type ActionTriggerId = (typeof ACTION_TRIGGER_IDS)[number];

/** When each trigger runs; see apps/docs/features/actions.md. */
const ACTION_TRIGGER_DESCRIPTIONS: Record<ActionTriggerId, string> = {
  "validate-registration-username":
    "Runs when an email is entered for signup, before the user exists, and can refuse it.",
  "post-login":
    "Runs after the user authenticates, before tokens are issued, and on silent authentication.",
  "credentials-exchange":
    "Runs each time tokens are issued, for every grant including refresh, and can add claims.",
  "pre-user-registration": "Runs just before a user is created.",
  "post-user-registration": "Runs after a user has been created.",
  "pre-user-update": "Runs before a user is updated.",
  "post-user-update": "Runs after a user has been updated.",
  "pre-user-deletion": "Runs before a user is deleted.",
  "post-user-deletion": "Runs after a user has been deleted.",
  "pre-screen":
    "Runs before a universal-login screen is shown and when it is submitted.",
  "custom-email-provider":
    "Runs to send an email, instead of the tenant's email provider.",
  "custom-phone-provider":
    "Runs to send a text message, instead of the tenant's SMS provider.",
  "custom-token-exchange":
    "Runs in a token exchange to decide which user the external token belongs to; chosen in a token exchange profile, not as a hook.",
};

export const ACTION_TRIGGER_CHOICES = ACTION_TRIGGER_IDS.map((id) => ({
  id,
  name: getTriggerName(id),
  description: ACTION_TRIGGER_DESCRIPTIONS[id],
}));

/**
 * Record → form values. Derives `trigger_id` from the stored
 * `supported_triggers` and replaces every secret value with `sentinel`, so the
 * form never holds a real secret and unchanged secrets stay recognisable.
 */
export function toActionFormValues(
  data: ActionRecord,
  sentinel: string,
): ActionRecord {
  return {
    ...data,
    trigger_id: data.trigger_id ?? data.supported_triggers?.[0]?.id,
    secrets: data.secrets?.map((s) => ({ name: s.name, value: sentinel })),
  };
}

/**
 * Form values → update payload. Writes the selected `trigger_id` back as
 * `supported_triggers`, keeps secrets the user did not touch valueless (the
 * adapter merges those by name), and drops the server-owned fields.
 */
export function fromActionFormValues(
  data: ActionRecord,
  sentinel: string,
): Record<string, unknown> {
  const {
    id: _id,
    tenant_id: _tenant_id,
    created_at: _created_at,
    updated_at: _updated_at,
    status: _status,
    deployed_at: _deployed_at,
    trigger_id,
    ...rest
  } = data;

  const cleanedSecrets = (rest.secrets ?? [])
    .filter((s): s is ActionSecret => !!s?.name)
    .map((s) =>
      s.value === sentinel
        ? { name: s.name }
        : { name: s.name, value: s.value },
    );

  const existingTriggers = rest.supported_triggers;
  // Reuse the stored entry when the trigger is unchanged so its `version`
  // survives the round-trip. Clearing the select submits an empty value: that
  // is an unbind, so send an empty array rather than silently leaving the old
  // trigger in place. An action that never had a trigger stays untouched.
  const supported_triggers = trigger_id
    ? existingTriggers?.[0]?.id === trigger_id
      ? existingTriggers
      : [{ id: trigger_id }]
    : existingTriggers
      ? []
      : undefined;

  return {
    ...rest,
    ...(supported_triggers ? { supported_triggers } : {}),
    secrets: cleanedSecrets,
  };
}
