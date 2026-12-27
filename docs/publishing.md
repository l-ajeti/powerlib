# Publishing

There are two npm packages: `powerlib`, the library, and `powerlib-mcp`, the server for AI apps. Nothing is published yet, and `"private": true` in both `package.json` files makes npm refuse to do it by accident.

## Make the packages

```bash
npm run package
```

This builds both into `release/`, installs them in an empty project, runs the first example of the README there, and asks the server a question. It works offline. For that, `npm ci` must have run once, in the main folder and in `mcp`.

To try the packages in a project of your own, install the files:

```bash
npm install /path/to/powerlib/release/powerlib-0.1.0.tgz
```

## Before the first time

1. **Find a home for the repository,** and add it to both `package.json` files as `repository`, with `"directory": "mcp"` in the one of the server. The npm pages need it for their links.
2. **Check that the names are still free** with `npm view powerlib` and `npm view powerlib-mcp`. An error 404 means that nobody has the name, which was so for both on 27 December 2026. npm also refuses a name that differs from an existing one only by dots, dashes or underscores, and only says so when you publish. That could happen to `powerlib`, because somebody published a `power-lib` in 2018 and removed it the same day. A name under your own account works in any case, such as `@your-name/powerlib`. Then change it wherever it appears.
3. **Check the name in both `LICENSE` files.** It says "powerlib contributors".
4. **Remove `"private": true`** from both `package.json` files, and the notes "Not on npm yet" from both READMEs.
5. **Sign in** with `npm login`. That needs an account at npmjs.com.

## Every time

1. After the first time, give both packages the same new version. For 0.1.1, run `npm version 0.1.1 --no-git-tag-version` in the main folder, and again in `mcp`.
2. Run all tests: `npm test`, and again in `mcp`.
3. Run `npm run package`.
4. Publish the two files, the library first, because the server needs it. For 0.1.0:

   ```bash
   npm publish ./release/powerlib-0.1.0.tgz --access public
   ```

   ```bash
   npm publish ./release/powerlib-mcp-0.1.0.tgz --access public
   ```

5. Follow the [setup guide](../mcp/README.md) in an AI app, and open a web page that imports the library from the CDN as in the [README](../README.md#use-it-in-code).
