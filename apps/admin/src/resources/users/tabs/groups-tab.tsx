import { useParams } from "react-router-dom";
import { GroupListTab } from "../../groups";

export function GroupsTab() {
  const { id: userId } = useParams();
  return (
    <GroupListTab
      path={userId ? `users/${encodeURIComponent(userId)}/groups` : undefined}
      description="Groups the user is a direct member of. Roles assigned to these groups are added to the user's tokens alongside the roles on the Roles tab."
      emptyMessage="The user is not a member of any group"
      showMembershipDate
    />
  );
}
