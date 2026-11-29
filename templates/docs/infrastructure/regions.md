# Regions and data residency

Where the product runs, and where each class of data lives.

## Runtime

| Component      | Region            | Notes                       |
| -------------- | ----------------- | --------------------------- |
| Application    | e.g. europe-west1 | primary                     |
| Database       | e.g. europe-west1 | primary; PITR enabled       |
| Object storage | e.g. europe-west1 |                             |
| Analytics      | e.g. eu           | EU endpoint, no US transfer |

## Data residency by class

| Data class         | Stored in | Cross-border transfer? | Safeguard             |
| ------------------ | --------- | ---------------------- | --------------------- |
| Account / personal | EU        | no                     | -                     |
| Backups            | EU        | no                     | same-region snapshots |
| Logs               | EU        | no                     |                       |
| Analytics events   | EU        | no                     | pseudonymised         |

## Topology and recovery

- **Topology:** single-region | active-passive | active-active
- **Failover region:** <region or none>
- **RTO / RPO:** <targets>

## Transfers outside the EEA

If any personal data leaves the EEA, name the mechanism (adequacy decision, SCCs) and where the
agreement is recorded. If none leaves, say so explicitly.
