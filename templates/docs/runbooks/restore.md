# Restore runbook

How to restore state after data loss. Written to be followed under pressure.

## Prerequisites

- Access to the backup store and the production project.
- Confirmation of the point in time to restore to.
- Someone who can take the service out of rotation if needed.

## Steps

1. Identify the target restore point (incident time minus safety margin).
2. Provision or reset the target (a new database instance is safer than restoring in place).
3. Restore from the snapshot / point-in-time backup:

   ```
   # exact command for this project
   ```

4. Verify the restore: row counts, the newest expected record, a checksum on a known table.
5. Point the application at the restored instance (config or connection secret).
6. Smoke test the critical paths.
7. Record the drill: date, who, what was restored, how long it took, what went wrong.

## Objectives

- **RTO** (time to restore): <target>
- **RPO** (acceptable data loss): <target>

## Drill log

| Date | Restored | Took | Result |
| ---- | -------- | ---- | ------ |
|      |          |      |        |
