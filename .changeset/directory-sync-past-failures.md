---
"authhero": patch
---

Directory sync gets past users that fail. A sync saved its position only at the end of a page of the directory, so when a page began with many users that can't be synced (an email address that is taken, say), every run spent its budget on the same ones, and the users behind them were never created, updated or blocked. A run now saves which users of the page are done or have failed, and the next run goes on with the others. The same applies to the list of deleted users.

- A failed user is reported once, is not tried again in the same sync when a page token expires, and is tried again in the next sync.
- A try that fails counts towards `maxWrites`, because it costs as many queries as a write. A directory with many failing users can take more runs than before.
- Every run finishes at least one user, also when reading the directory takes its whole budget, and saves its progress every few seconds, so a run that is killed loses little.
- A group that can't be written, or whose members can't be read, is reported and left as it is, and no longer ends the sync for the groups behind it. A batch of members that can't be added no longer keeps a run from the next batch.

There is no migration: the progress is in the state that was saved already, and a sync that an earlier version has paused continues.
