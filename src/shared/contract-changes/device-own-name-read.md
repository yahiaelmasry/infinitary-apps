# This computer's own name and the one chosen for it

The request `inf:devices:own-name` answers the home's own name, as its system gives it, and the name the person chose for it when there is one (`ownComputerNamesSchema`, `src/shared/devices.ts`; docs/devices.md, "A name the person chooses").
Settings -> Devices reads it for This computer's row, which the device list does not hold, to rename it and to name its own name once it is renamed.
A view asking a home without the change gets a refusal, and its This computer row then offers no Rename.
