# Publishing

There are two npm packages: [powerlib](https://www.npmjs.com/package/powerlib), the library, and [powerlib-mcp](https://www.npmjs.com/package/powerlib-mcp), the server for AI apps. Both always have the same version.

## Make the packages

```bash
npm run package
```

This builds both into `release/`, installs them in an empty project, runs the first example of the README there, and asks the server two questions. It works offline. For that, `npm ci` must have run once, in the main folder and in `mcp`.

To try the packages in a project of your own, install the files:

```bash
npm install /path/to/powerlib/release/powerlib-0.4.0.tgz
```

## Publish a version

A version number can never be used again, not even after deleting that version. So check first.

1. Give both packages the new version. For 0.4.1, run `npm version 0.4.1 --no-git-tag-version` in the main folder, and again in `mcp`. Write into [CHANGELOG.md](../CHANGELOG.md) what is new or different.
2. Run all tests: `npm test`, and again in `mcp`.
3. Run `npm run package`.
4. Sign in with `npm login`. That lasts two hours. The account needs two-factor authentication.
5. Publish the two files, the library first, because the server needs it. npm asks for the second factor each time:

   ```bash
   npm publish ./release/powerlib-0.4.1.tgz --access public
   ```

   ```bash
   npm publish ./release/powerlib-mcp-0.4.1.tgz --access public
   ```

6. Follow the [setup guide](../mcp/README.md) in an AI app, and try the example in the [README](../README.md#use-it-in-code).
7. Upload the changes to GitHub, and mark the version there: `git tag v0.4.1 && git push origin main v0.4.1`.
