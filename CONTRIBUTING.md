# Contributing

Use TypeScript, Conventional Commits and a supported Node.js version (CI uses 24). Run `npm ci --ignore-scripts --legacy-peer-deps`, `npm run lint`, `npm test` and `npm run integration`. Integration needs Bash, Docker and OpenSSL 3. It packages the build and installs the tarball in a disposable n8n 3.6.4 environment with a test-only TLS responder. All credentials are synthetic. Optional EIS_LOADER points to a separate read-only consumer checkout containing consume-v2.cjs and manifest.cjs.

Keep the protocol client independent of workflow policy. Use synthetic fixtures only. Coordinate incompatible contract changes with consumers and version them. See docs/contracts. Keep tests independent of real EIS access.

## Release procedure

Run `npm run release:plan` with full history and tags to preview the version. Conventional Commits since the highest reachable stable vX.Y.Z tag determine the bump. The initial baseline is 0.0.0. Breaking changes bump major, features bump minor, fixes bump patch. README changes after the first stable tag trigger at least a patch. CI updates the manifest in its checkout only.

Pull requests and branch pushes run CI. A push to main runs the same checks through Publish. Manual dispatch of Publish is always validation-only. The verify job installs the packed tarball in isolated n8n instances, runs an npm dry run for release candidates and uploads the tarball and generated notes as the npm-package artifact.

### First publication

Keep the GitHub Actions repository variable NPM_PUBLISH_ENABLED set to false until publication is explicitly approved. Confirm package ownership and registry access before reserving or publishing the name. If npm requires an existing package to establish trust, bootstrap a reviewed version below 0.1.0 separately with the owner's authenticated npm session. Do not mark the bootstrap as latest. Never add an npm token to this repository.

Configure the [npm trusted publisher](https://docs.npmjs.com/trusted-publishers/) for n8n-nodes-eis with GitHub owner ekho, repository n8n-nodes-eis, workflow filename publish.yml, no environment and direct publish permission. Schedule the first publish within npm's validation window. The release runs on a GitHub-hosted runner with OIDC and provenance.

### Automated releases

After approval and npm setup, enable NPM_PUBLISH_ENABLED by setting it to true. The next eligible main push creates a GitHub release on the tested commit, downloads the exact checked asset, validates SHA-256, publishes and checks the registry SHA-512 integrity. Enabling the variable alone does not dispatch a run. Disable it again to pause automation. Do not push tags manually.

If npm fails after GitHub release creation, rerun only failed jobs in that original workflow. Existing versions must match the release artifact. Never move a tag or replace a published tarball.
