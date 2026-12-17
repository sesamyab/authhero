import Editor from "@monaco-editor/react";
import { JsonActionsMenu } from "@/components/JsonActionsButton";
import {
  EDITOR_OPTIONS,
  fitEditorHeight,
  useMonacoTheme,
} from "@/hooks/useMonacoTheme";
import { maskSecrets } from "@/utils/maskSecrets";

/** Read-only JSON of `data`, with secret values masked. */
export function JsonOutput({
  data,
  filename = "data",
}: {
  data: unknown;
  /** Name of the downloaded file, without the `.json` extension. */
  filename?: string;
}) {
  const monacoTheme = useMonacoTheme();
  const text = JSON.stringify(maskSecrets(data), null, 2) ?? "";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-end">
        <JsonActionsMenu data={data} filename={filename} />
      </div>
      <div className="overflow-hidden rounded-md border">
        <Editor
          height={fitEditorHeight(text, { min: 120, max: 640 })}
          language="json"
          theme={monacoTheme}
          value={text}
          options={{
            ...EDITOR_OPTIONS,
            readOnly: true,
            domReadOnly: true,
            renderLineHighlight: "none",
          }}
        />
      </div>
    </div>
  );
}
