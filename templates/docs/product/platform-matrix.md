# Platform matrix

One row per capability, one column per surface. Each cell is `yes`, `no`, `partial` (with the
fallback), or `n/a`. This is the answer to "does the TV app support this?".

Surfaces: web, desktop, Android, iOS, Wear, Google TV, Tizen TV, VS Code, browser extension.

| Capability         | web     | desktop | Android | iOS     | Wear    | TV      | Notes                                |
| ------------------ | ------- | ------- | ------- | ------- | ------- | ------- | ------------------------------------ |
| Sign in            | yes     | yes     | yes     | yes     | partial | partial | TV/Wear use a device-code or QR flow |
| Offline use        | partial | yes     | yes     | yes     | no      | no      | web: service worker cache            |
| File upload        | yes     | yes     | yes     | yes     | no      | no      |                                      |
| Camera             | partial | no      | yes     | yes     | no      | no      | browser camera only                  |
| Push notifications | yes     | yes     | yes     | yes     | yes     | no      |                                      |
| Background sync    | no      | yes     | partial | partial | no      | no      |                                      |
| Pointer input      | yes     | yes     | no      | no      | no      | no      |                                      |
| Touch input        | partial | partial | yes     | yes     | yes     | no      |                                      |
| D-pad / remote     | no      | no      | no      | no      | no      | yes     | focus order is the navigation model  |
| Rotary input       | no      | no      | no      | no      | yes     | no      |                                      |
| Voice input        | partial | partial | yes     | yes     | yes     | partial |                                      |

## Rules

- A `partial` cell names its fallback in the Notes column.
- Shared capabilities live in the shared core; the per-surface shell stays thin.
- A missing capability is a designed state (hide, or disable with a reason), never a crash.
- Update this table in the same change that adds or removes a capability on any surface.
