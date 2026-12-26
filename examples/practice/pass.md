# Copy a settings file and compare the result

```sh
mkdir demo
echo '{"language":"en"}' > settings.json
```

```sh
cp settings.json demo/settings.json
```

```sh
cmp settings.json demo/settings.json
```
