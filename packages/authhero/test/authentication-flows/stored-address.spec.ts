import { withLooseUserLookups } from "../helpers/loose-user-lookups";
import { storedAddressCases } from "../helpers/stored-address-cases";
import { getTestServer } from "../helpers/test-server";

storedAddressCases(
  "kysely",
  () => getTestServer({ wrapDataAdapter: withLooseUserLookups }),
  { findsLinkedUsers: true },
);

storedAddressCases(
  "drizzle",
  () =>
    getTestServer({
      adapter: "drizzle",
      wrapDataAdapter: withLooseUserLookups,
    }),
  // Its searches leave out linked users.
  { findsLinkedUsers: false },
);
