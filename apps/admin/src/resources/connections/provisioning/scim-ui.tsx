import { useState, type KeyboardEvent } from "react";
import { useNotify } from "ra-core";
import { AlertCircle, Check, Copy, Lock, RefreshCw } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { httpStatusOf } from "@/utils/httpStatus";

/**
 * The SCIM tab sits inside the connection's edit form, so Enter in one of its
 * inputs would submit the connection. Its own fields save with their own
 * buttons instead.
 */
export function preventFormSubmit(event: KeyboardEvent<HTMLElement>) {
  if (event.key === "Enter" && !(event.target instanceof HTMLTextAreaElement)) {
    event.preventDefault();
  }
}

export function formatDateTime(iso: string | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function CopyButton({
  value,
  label = "Copy",
  what = "Value",
}: {
  value: string;
  label?: string;
  what?: string;
}) {
  const notify = useNotify();
  const [copied, setCopied] = useState(false);

  const copy = () => {
    navigator.clipboard
      .writeText(value)
      .then(() => {
        setCopied(true);
        notify(`${what} copied to clipboard`, { type: "success" });
      })
      .catch(() => notify("Failed to copy to clipboard", { type: "warning" }));
  };

  return (
    <Button type="button" variant="outline" size="sm" onClick={copy}>
      {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
      {label}
    </Button>
  );
}

export type ScimFailure = "forbidden" | "unsupported" | "error";

export function scimFailureOf(error: unknown): ScimFailure {
  const status = httpStatusOf(error);
  if (status === 403) return "forbidden";
  if (status === 404 || status === 405 || status === 501) return "unsupported";
  return "error";
}

/** What went wrong loading part of the SCIM tab, in words an admin can act on. */
export function ScimFailureNotice({
  error,
  scope,
  what,
  onRetry,
}: {
  error: unknown;
  /** The management API scope the request needs. */
  scope: string;
  what: string;
  onRetry?: () => void;
}) {
  const failure = scimFailureOf(error);
  if (failure === "forbidden") {
    return (
      <Alert>
        <Lock className="h-4 w-4" />
        <AlertTitle>No access to {what}</AlertTitle>
        <AlertDescription>
          Your account is missing the <code>{scope}</code> permission for this
          tenant. Ask a tenant administrator to grant it.
        </AlertDescription>
      </Alert>
    );
  }
  if (failure === "unsupported") {
    return (
      <Alert>
        <AlertCircle className="h-4 w-4" />
        <AlertTitle>SCIM is not available on this server</AlertTitle>
        <AlertDescription>
          The auth server has no SCIM support. It needs a version with SCIM and
          a database adapter that stores SCIM configurations and tokens.
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert variant="destructive">
      <AlertCircle className="h-4 w-4" />
      <AlertTitle>Could not load {what}</AlertTitle>
      <AlertDescription>
        <p>{error instanceof Error ? error.message : "Unknown error"}</p>
        {onRetry && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={onRetry}
          >
            <RefreshCw className="h-4 w-4" />
            Try again
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}

/** The message for a failed write, with the permission named on a 403. */
export function writeErrorMessage(error: unknown, scope: string): string {
  if (httpStatusOf(error) === 403) {
    return `You are missing the ${scope} permission.`;
  }
  return error instanceof Error && error.message
    ? error.message
    : "The request failed.";
}
