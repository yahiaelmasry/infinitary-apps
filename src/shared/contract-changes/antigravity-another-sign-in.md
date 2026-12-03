`inf:accounts:sign-in` takes an optional second part, `{ another: true }`, which signs the account in with another account of its provider's: for Antigravity, the program's own Google sign-in runs at once instead of using the sign-in the program already holds.
An older home refuses a request with the second part as malformed, and a request without it signs in as before.
