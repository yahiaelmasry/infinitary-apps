# The first mate can rename a computer or phone

INF-8443, the plan to let a person rename any computer and have every place show that name; the captain chose "Approve and build" with renaming on the device's row in Settings, Devices, and by asking the first mate. This is its part 1.

What the first mate is now told:

- A new settings act, `device-rename` (area general, tier asked), saves a name the captain chose for a device on the list, or for the first mate's own computer with deviceId `this`. Its line says every place then shows the name while the device's own name still selects it, that name null goes back to its own name, and that a name another device shows or answers to is refused. Its current value is the devices list.
- A `computer_versions` line carries `ownName` beside `name` while the person chose another name for that computer, the first mate's own included, so either word from the captain finds it.
- `update_task runs_on` and `runs_on_ask` take the chosen name or the computer's own (`resolveWorkComputer`), under the rule `work-computer-names.md` already gave them.

Homes: the act's line is its own, read through `app_state`; `ownName` is a field of the context block's `computer_versions` lines, present only on a renamed computer, so the fixed context grows only by the act's id in app_change's list.
`node scripts/served-sentences.ts` lists no removed or altered sentence.
The host adds no verdict: whether to rename and to what stays the captain's word, carried by the first mate under the act's asked tier; the host refuses only a name that would make one word select two devices.
