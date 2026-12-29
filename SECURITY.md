# Security policy

Dub Party is a small, self-hosted app. Thank you for helping keep it and the servers that run it safe.

## Supported versions

Security fixes go to the `main` branch and to the next Docker image built from it. If you host an older build, update to the latest `main`.

## Report a vulnerability privately

Please **do not** open a public issue for a security problem.

Use GitHub's private reporting form:

1. Open the [Security tab](https://github.com/ttsimonerd/FOSS-Dub-Party/security).
2. Click **Report a vulnerability**.
3. Describe the problem.

Only the maintainers can see the report. You can add more details and talk with us in the same private thread.

### What to include

- What the problem is and how it affects players or hosts.
- Steps to reproduce it.
- The commit or version you tested, and how you run Dub Party (Docker Compose, `npm start`, Coolify, and so on).
- Any proof, such as screenshots or a small test script.

### What happens next

- We will look at the report as soon as we can. This is a volunteer project, so we cannot promise a fixed time.
- If the report is valid, we fix it on `main` and publish a GitHub security advisory when the fix is out.
- We will name you in the advisory unless you prefer not to be named.

## Scope

Dub Party has no accounts and no database, so the main risks are around uploads, the `clips/` folder, realtime rooms and hosting. Examples of problems we want to hear about:

- Bugs in the server (`server/`), the client (`src/`) or the Docker setup.
- Path traversal, unsafe file uploads or static file serving problems.
- Cross-site scripting, cross-site request forgery or abuse of Socket.IO events.
- A player reading or changing another player's seat, takes or private data.
- Problems in the optional Discord login and `/dub` bot (`server/discord.js`, `server/bot.js`).

Out of scope:

- Anything that needs the server admin's own access (the host owns the server and its data).
- Overloading a self-hosted single-process server on purpose (see the limits in the README).
- Bugs in third-party packages with no way to trigger them in Dub Party — report those upstream.

## Please do not

- Read, change or delete data that is not yours.
- Test a server that you do not own or have permission to test.
- Share the details in public before a fix or advisory is out.
