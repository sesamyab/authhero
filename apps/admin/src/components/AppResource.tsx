import { Resource, type ResourceProps } from "ra-core";
import { recordDisplayName } from "@/utils/recordDisplayName";

/**
 * ra-core's Resource, naming its records by recordDisplayName unless it
 * gives its own recordRepresentation, so every page title and breadcrumb
 * follows the same rule. ra-core registers a custom Resource through its
 * static registerResource.
 */
export function AppResource(props: ResourceProps) {
  return <Resource recordRepresentation={recordDisplayName} {...props} />;
}

AppResource.raName = "Resource";
AppResource.registerResource = (props: ResourceProps) =>
  Resource.registerResource({
    recordRepresentation: recordDisplayName,
    ...props,
  });
