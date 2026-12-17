# Contributing

Use TypeScript, Conventional Commits and a supported Node.js version (CI uses 24). Run `npm ci --ignore-scripts --legacy-peer-deps`, `npm run lint`, `npm test` and `npm run integration`. Integration needs Bash, Docker and OpenSSL 3. It packages the build and installs the tarball in a disposable n8n 3.6.4 environment with a test-only TLS responder. All credentials are synthetic. Optional EIS_LOADER points to a separate read-only consumer checkout containing consume-v2.cjs and manifest.cjs.

Keep the protocol client independent of workflow policy. Use synthetic fixtures only. Coordinate incompatible contract changes with consumers and version them. See docs/contracts. Keep tests independent of real EIS access.

Run `npm run release:plan` in a Git checkout to preview the SemVer change. CI validates the tarball. The publish workflow is manual and restricted to main in the configured repository. Before enabling publication verify the repo URL, npm ownership, trusted publisher settings and release approval. A local build, a CI run, a published release and live API acceptance are separate checks.
