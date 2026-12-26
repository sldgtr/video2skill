# Detect a different language setting

```sh
echo '{"language":"en"}' > expected.json
echo '{"language":"fr"}' > actual.json
```

```sh
cmp expected.json actual.json
```
