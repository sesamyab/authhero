import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getErrorMessage } from "@/utils/errorMessage";
import { cn } from "@/lib/utils";
import { Notice } from "@/components/Notice";

export interface ErrorStateProps {
  title?: string;
  /** The failure; its server message is shown when it has one. */
  error?: unknown;
  /** Shown when the error carries no message. */
  fallback?: string;
  onRetry?: () => void;
  retrying?: boolean;
  className?: string;
}

/**
 * A failed load, said as such: distinct from an empty list, with the
 * server's reason and a way to try again.
 */
export function ErrorState({
  title = "Something went wrong",
  error,
  fallback = "The data could not be loaded.",
  onRetry,
  retrying,
  className,
}: ErrorStateProps) {
  return (
    <Notice
      tone="danger"
      title={title}
      className={cn("my-2", className)}
      action={
        onRetry ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRetry}
            disabled={retrying}
          >
            <RotateCw
              className={cn("h-4 w-4", retrying && "animate-spin")}
              aria-hidden
            />
            Try again
          </Button>
        ) : undefined
      }
    >
      {getErrorMessage(error, fallback)}
    </Notice>
  );
}
