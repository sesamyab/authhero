import { sql, type Kysely } from "kysely";
import type { Database } from "../../src";
import { retryLockConflicts } from "../../src/helpers/retry-lock-conflicts";

export interface ApprovedSubject {
  subject_id: string;
  auth_generation: number;
  link_revision: number;
}

/**
 * How work that links two subjects has to write: one statement that changes
 * something only if every subject still has the generations it was approved
 * under. AuthHero has no such write yet.
 *
 * It runs on SQLite and MySQL. MySQL can't read the table it updates, except
 * through a derived table. In REPEATABLE READ, its default, that locks the rows
 * it reads, so a raise either waits or comes first. Either of the two can lose a
 * deadlock, having changed nothing, and is then repeated. In READ COMMITTED it
 * doesn't lock them, and this is not safe.
 */
export async function linkSubjects(
  db: Kysely<Database>,
  tenant_id: string,
  traffic_generation: number,
  [one, two]: [ApprovedSubject, ApprovedSubject],
): Promise<boolean> {
  const matches = (subject: ApprovedSubject) => sql`(
    s.subject_id = ${subject.subject_id}
    AND s.auth_generation = ${subject.auth_generation}
    AND s.link_revision = ${subject.link_revision})`;
  const update = sql`
    UPDATE user_subjects SET link_revision = link_revision + 1
    WHERE tenant_id = ${tenant_id}
      AND subject_id IN (${one.subject_id}, ${two.subject_id})
      AND 2 = (SELECT n FROM (
        SELECT count(*) AS n FROM user_subjects AS s
        JOIN tenant_generations AS t ON t.tenant_id = s.tenant_id
        WHERE s.tenant_id = ${tenant_id} AND s.status = 'active'
          AND t.traffic_generation = ${traffic_generation}
          AND (${matches(one)} OR ${matches(two)})
      ) AS live)`;
  const { numAffectedRows } = await retryLockConflicts(() =>
    update.execute(db),
  );
  return Number(numAffectedRows) === 2;
}
