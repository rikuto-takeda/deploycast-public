# DeployCast

DeployCast records AI-assisted development activity, including prompt counts and token usage, to help teams understand and estimate development effort.

This repository is a source snapshot of the [DeployCast project](https://deploycast.jp). It contains the CLI, shared measurement logic, server code, migrations and tests. It does not contain the production configuration, research records, credentials or the original repository history.

- [CLI and usage](packages/cli/README.md)
- [Shared measurement code](packages/shared/src)
- [Server and web app](apps/api/src)

## Local checks

The workspace requires Node.js 24 or newer and the pnpm version specified in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm --filter deploycast test
pnpm --filter @deploycast/shared test
```

Server integration tests need a separate local Cloudflare Workers configuration. This snapshot does not deploy to or grant access to the production service. Running the installed DeployCast CLI with a connected account can send usage metrics as described in its README.

## License

No open-source license has been granted for this snapshot.
