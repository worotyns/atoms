# Migrations example

Three field renames across four schema versions:

```text
V1 name -> V2 fullName -> V3 displayName -> V4 handle
```

Each version declares:

```ts
static readonly type = 'profile';
static readonly version = 2;
static readonly prev = ProfileV1;

static migrate(value, fromVersion) {
  if (fromVersion < 2) {
    value.fullName = value.name;
    delete value.name;
  }
  return value;
}
```

A V1 document on disk looks like this:

```json
{
  "identity": "…",
  "name": "Ala",
  "email": "ala@example.com",
  "$version": 1
}
```

Reading it with `ProfileV4` runs the chain `V1 -> V2 -> V3 -> V4`. Saving it
again writes:

```json
{
  "identity": "…",
  "handle": "Ala",
  "email": "ala@example.com",
  "$version": 4
}
```

Documents without `$version` (old code, old flat layout `root/<id>`) are
treated as version 1 and go through the same chain.

```sh
deno test -A examples/migrations
```
