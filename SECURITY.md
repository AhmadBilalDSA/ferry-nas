# Security

## Report a vulnerability

Please don't open a public issue. Use **Report a vulnerability** on the
repository's Security tab. Include the steps to reproduce it. A bug that could delete
or overwrite the wrong files counts as a vulnerability.

Fixes go to the latest version on `main`.

## Running Ferry safely

Ferry is made for a small team on a private network.

- Don't put it on the open internet. Use a VPN or a reverse proxy with HTTPS and its
  own sign-in. Ferry doesn't limit login attempts, and its cookie is not marked
  `Secure`.
- Every account is equal: anyone signed in can start copies, approve deletions and
  change settings. Share the invite code accordingly.
- `FERRY_AGENT_TOKEN` gives the same power to a program. Leave it unset if unused.
- Keep rclone's `rcd` on `127.0.0.1` with a password. It can reach every remote it
  knows.
- `data/` and the env file hold password hashes and secrets. Keep them out of git.
