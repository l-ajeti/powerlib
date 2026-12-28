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

Do this in one go. As soon as a page tells people to install a name that nobody owns on npm, somebody else could take it.

1. **Check the names** with `npm view powerlib` and `npm view powerlib-mcp`. An error 404 means that nobody has the name. npm also refuses a name that differs from an existing one only by dots, dashes or underscores, and only says so when you publish. A name under your own account works in any case, such as `@your-name/powerlib`. Then change it wherever it appears.
2. **Check the name in both `LICENSE` files.** It says "powerlib contributors".
3. **Remove `"private": true`** from both `package.json` files.
4. **Sign in** with `npm login`. That needs an account at npmjs.com.
5. **Shorten both READMEs,** but do not upload them yet. They describe the way from a copy of this repository. With npm, it takes `npm install powerlib`, `npx -y powerlib-mcp`, and `https://cdn.jsdelivr.net/npm/powerlib@0.1/dist/index.js` for web pages. Commit 75eafeb has that wording, with advice for apps that cannot find `npx`.
6. **Publish,** as described below. The packages contain the READMEs.
7. **Upload the READMEs to GitHub.**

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

5. Follow the [setup guide](../mcp/README.md) in an AI app, and try the example in the [README](../README.md#use-it-in-code).
