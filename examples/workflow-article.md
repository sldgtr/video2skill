# Review a Node.js change before merging

The parser runs in two places, the browser preview and the local command line.

A small change to whitespace handling can affect both views. A missing space inside a sample command can even change its meaning.

The examples below use the same file in both environments.

## Before you start

You need Node.js 20 or newer and a trusted checkout of this repository.

1. Open a terminal at the repository root.

```sh
node --version
```

2. Check the article parser without running it.

```sh
node --check src/article.mjs
```

> Warning: Stop if the syntax check fails. Fix the reported line before continuing.

3. Run the article tests in the trusted checkout.

```sh
node --test test/article.test.mjs
```

## Verification

Verify that the report lists at least one passing test and zero failures.
If any test fails, record its name and keep the change out of the merge.
