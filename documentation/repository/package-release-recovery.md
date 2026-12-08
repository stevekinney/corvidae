# Cinder and Armorer release recovery

The npm library release workflow uploads `release-manifest.json` alongside each Cinder and Armorer tarball. It records the source commit, GitHub run and attempt, package version, SHA-512 integrity, and build toolchain. The package job scans the extracted archive. The installed-package job audits production dependencies at the repository's high-severity threshold. The publish job checks the manifest and tarball before trusted publishing. Registry verification checks the published integrity and provenance.

For a reproducibility check, build the same source commit and exact release version twice with `publish: false`. Supply the same Markdown version for Cinder. Compare each tarball's SHA-512 integrity and use the recorded Node, npm, and Bun versions when rebuilding.

To test the two tarballs together in standalone consumers, run this from the repository root with the downloaded artifacts.

```sh
bun scripts/verify-consumable-release-set.ts ./lostgradient-cinder-0.33.0.tgz ./armorer-3.0.0.tgz
```

## Restore a working release

1. Check the exact version on the npm registry and compare its integrity with the release manifest. Save the GitHub run, artifact, registry metadata, and failing consumer check.
2. If the version is absent from npm, correct the problem and rebuild it through the review and release gates. For an already published version, pin affected consumers and their lockfiles to the previous verified versions. Run the installed consumer checks again and redeploy the affected consumers.
3. A package maintainer can point `latest` at the previous verified version and deprecate the affected version with the reason and the working version. Confirm the tags on the registry after the change. [npm dist-tags](https://docs.npmjs.com/cli/v11/commands/npm-dist-tag/) and [npm deprecate](https://docs.npmjs.com/cli/deprecate/)
4. Publish the correction under a new reviewed version. Compare the registry tarball with its release manifest and repeat the fresh-install checks.
