import type { ReactNode } from "react";
import { useRecordContext } from "ra-core";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type {
  ActionExecutionLogEntry,
  ActionExecutionResult,
  ActionExecutionStatus,
} from "@authhero/adapter-interfaces";

import { getTriggerName } from "../hooks/hookConstants";
import { Show } from "@/components/ResourcePage";
import { DateTime } from "@/components/DateTime";
import { IdValue } from "@/components/IdField";
import { StatusBadge, statusTone } from "@/components/StatusBadge";
import { BadgeField } from "@/components/BadgeField";

interface ExecutionRecord {
  id?: string;
  trigger_id?: string;
  status?: ActionExecutionStatus;
  results?: ActionExecutionResult[];
  created_at?: string;
  updated_at?: string;
  execution_logs?: Array<{
    action_name: string;
    lines: ActionExecutionLogEntry[];
  }>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-1 md:gap-4 py-2 border-b last:border-b-0">
      <div className="text-sm font-medium text-muted-foreground">{label}</div>
      <div className="text-sm break-all">{children}</div>
    </div>
  );
}

function PlainOrDash({ value }: { value?: string | null }) {
  if (!value) return <span className="text-muted-foreground">—</span>;
  return <>{value}</>;
}

function durationMs(started_at: string, ended_at: string): number | null {
  const start = Date.parse(started_at);
  const end = Date.parse(ended_at);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return end - start;
}

function ExecutionDetails() {
  const record = useRecordContext<ExecutionRecord>();
  if (!record) return null;

  const logsByAction = new Map(
    (record.execution_logs ?? []).map((entry) => [
      entry.action_name,
      entry.lines,
    ]),
  );

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Execution</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col">
          <Row label="ID">
            <IdValue value={String(record.id)} />
          </Row>
          <Row label="Trigger">
            <PlainOrDash value={getTriggerName(record.trigger_id)} />
          </Row>
          <Row label="Status">
            {record.status ? (
              <StatusBadge tone={statusTone(record.status)}>
                {record.status}
              </StatusBadge>
            ) : (
              <PlainOrDash />
            )}
          </Row>
          <Row label="Created at">
            <DateTime value={record.created_at} />
          </Row>
          <Row label="Updated at">
            <DateTime value={record.updated_at} />
          </Row>
        </CardContent>
      </Card>

      {(record.results ?? []).map((result, idx) => {
        const duration = durationMs(result.started_at, result.ended_at);
        const lines = logsByAction.get(result.action_name) ?? [];
        return (
          <Card key={`${result.action_name}-${idx}`}>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <span>{result.action_name}</span>
                {result.error ? (
                  <StatusBadge tone="danger">error</StatusBadge>
                ) : (
                  <StatusBadge tone="success">success</StatusBadge>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col">
              <Row label="Started at">
                <DateTime value={result.started_at} />
              </Row>
              <Row label="Ended at">
                <DateTime value={result.ended_at} />
              </Row>
              <Row label="Duration">
                <PlainOrDash
                  value={duration !== null ? `${duration} ms` : undefined}
                />
              </Row>
              {result.error && (
                <>
                  <Row label="Error code">
                    <span className="font-mono text-xs">{result.error.id}</span>
                  </Row>
                  <Row label="Error message">{result.error.msg}</Row>
                </>
              )}
              {lines.length > 0 && (
                <Row label="Console output">
                  <pre className="font-mono text-xs whitespace-pre-wrap bg-muted p-2 rounded">
                    {lines
                      .map((line) => `[${line.level}] ${line.message}`)
                      .join("\n")}
                  </pre>
                </Row>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

export function ActionExecutionShow() {
  return (
    <Show meta={{ badges: <BadgeField source="status" status /> }}>
      <ExecutionDetails />
    </Show>
  );
}
