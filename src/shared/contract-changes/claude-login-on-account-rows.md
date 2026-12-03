Adds the optional `claudeLogin` field to an account view: for a Claude subscription on this computer, `own-folder` when the account signs in inside a Claude Code folder of its own, or `terminal` when it still uses the Terminal's Claude login.
A computer that runs work built before its Claude accounts had folders of their own leaves it out when it lists its accounts to its home; a newer one sends it on every Claude subscription row, signed in or not, to a home that lists this change, and a home reads a computer whose Claude rows carry it as one that takes another Claude account.
A view without the change ignores the field and draws the row as before.
An account's standing cut-off (`AccountView.cutOff`) may also carry `credits: true` on a `refused` hold: the provider declined because the sign-in's credit balance is too low, not because it declines the sign-in.
A side without the change drops that field and shows the hold as a plain refusal.
Both fields merged together and no feature waits for either alone, so they share this one name: a hello carries at most 256 names (`changesSchema`, `src/shared/connection.ts`).
