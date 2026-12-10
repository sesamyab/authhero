import { useParams } from "react-router-dom";
import { GroupListTab } from "../../groups";

export function GroupsTab() {
  const { id: roleId } = useParams();
  return (
    <GroupListTab
      path={roleId ? `roles/${encodeURIComponent(roleId)}/groups` : undefined}
      description="Groups this role is assigned to at tenant level. Their members receive the role in every token. Organization-scoped assignments are listed on each group's Roles tab."
      emptyMessage="This role is not assigned to any group"
    />
  );
}
