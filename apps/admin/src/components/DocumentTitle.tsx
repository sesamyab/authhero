import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import {
  useBasename,
  useGetResourceLabel,
  useResourceDefinitions,
} from "ra-core";
import { getAppName } from "@/utils/runtimeConfig";

/** "<section> · <app name>", or the app name alone without a section. */
export function composeDocumentTitle(
  section: string | null | undefined,
  appName: string,
): string {
  return section ? `${section} · ${appName}` : appName;
}

/**
 * Names the browser tab after the sidebar section the page belongs to, so
 * tabs, history and bookmarks say which part of the admin they are: the
 * resource's sidebar label on its list, create, edit and show pages, and
 * "Dashboard" at the root. Rendered once, in the layout.
 */
export function RouteTitle() {
  const { pathname } = useLocation();
  const basename = useBasename();
  const definitions = useResourceDefinitions();
  const getResourceLabel = useGetResourceLabel();

  const path = pathname.startsWith(basename)
    ? pathname.slice(basename.length)
    : pathname;
  const [resource] = path.split("/").filter(Boolean);
  const section = !resource
    ? "Dashboard"
    : definitions[resource]
      ? getResourceLabel(resource, 2)
      : null;

  useEffect(() => {
    document.title = composeDocumentTitle(section, getAppName());
  }, [section]);

  useEffect(
    () => () => {
      document.title = getAppName();
    },
    [],
  );

  return null;
}
