# Reporting a security problem

If you find a way in which this page, or the contracts it talks to, could lose somebody's
funds, sign something other than what is shown, or leak anything about a user, please tell us
privately first:

1. Open the **Security** tab of this repository.
2. Press **Report a vulnerability** and describe what you found.

Only the maintainers can read such a report. Please do not open a public issue for a problem
of this kind, and do not try it out on funds that are not your own.

For everything else (a wallet the page does not find, an unclear text, a question), a public
issue is welcome.

## What to keep in mind

- This page never asks for a recovery phrase and has no place to type one. A page that looks
  like this one and asks for your recovery phrase is a thief's page.
- Before you use a copy of the page from anywhere else, compare its SHA-256 fingerprint with
  the one in `RELEASE.json` (see the README).
