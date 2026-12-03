# A device under the name the person chose

A device on the home's list may carry `ownName`, its own name, while `name` holds the name the person chose for it (`DeviceView.ownName`, `src/shared/devices.ts`; docs/devices.md, "A name the person chooses").
A view whose hello does not list this change is sent the device list without `ownName`, since it reads a device strictly, and shows the chosen name as the device's name.
The request `inf:devices:rename` sets or clears the name chosen for a device on the list, or for the home itself as `"this"`; a home without the change has no such request.
The home's welcome names the home by the name chosen for it, so a computer that runs work, a view and the phone take it at their next welcome with no change of their own.
