import { assert, assertEquals } from 'asserts';
import { createFs } from 'atoms';
import { ProfileV1, ProfileV2, ProfileV3, ProfileV4 } from './profile.ts';

async function readDocument(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await Deno.readTextFile(path));
}

Deno.test('migrations: three field renames, versioned JSON and old formats', async () => {
  const directory = Deno.makeTempDirSync({ prefix: 'atoms-migrations-' });

  try {
    const store = createFs(directory);

    // 1. Write the oldest version. The file must record its schema version.
    const v1 = Object.assign(new ProfileV1(), {
      name: 'Ala',
      email: 'ala@example.com',
    });
    await store.persist(v1);

    const path = `${directory}/profile/${v1.identity}.json`;
    const v1Document = await readDocument(path);

    assertEquals(v1Document.$version, 1);
    assertEquals(v1Document.name, 'Ala');
    assertEquals(v1Document.fullName, undefined);

    // 2. Read it through the newest class: name -> fullName -> displayName -> handle.
    const latest = await store.restore(v1.identity, ProfileV4);

    assertEquals(latest.handle, 'Ala');
    assertEquals(latest.email, 'ala@example.com');
    assert(!('name' in latest));
    assert(!('fullName' in latest));
    assert(!('displayName' in latest));

    // 3. Saving the newest version writes the new field and version 4.
    await store.persist(latest);

    const v4Document = await readDocument(path);
    assertEquals(v4Document.$version, 4);
    assertEquals(v4Document.handle, 'Ala');
    assertEquals(v4Document.email, 'ala@example.com');
    assertEquals(v4Document.name, undefined);
    assertEquals(v4Document.fullName, undefined);
    assertEquals(v4Document.displayName, undefined);
  } finally {
    Deno.removeSync(directory, { recursive: true });
  }
});

Deno.test('migrations: v2 and v3 documents run only the remaining steps', async () => {
  const directory = Deno.makeTempDirSync({ prefix: 'atoms-migrations-' });

  try {
    const store = createFs(directory);

    const v2 = Object.assign(new ProfileV2(), {
      fullName: 'Bob',
      email: 'bob@example.com',
    });
    await store.persist(v2);

    const v3 = Object.assign(new ProfileV3(), {
      displayName: 'Cyd',
      email: 'cyd@example.com',
    });
    await store.persist(v3);

    assertEquals(
      (await readDocument(`${directory}/profile/${v2.identity}.json`))
        .$version,
      2,
    );
    assertEquals(
      (await readDocument(`${directory}/profile/${v3.identity}.json`))
        .$version,
      3,
    );

    assertEquals((await store.restore(v2.identity, ProfileV4)).handle, 'Bob');
    assertEquals((await store.restore(v3.identity, ProfileV4)).handle, 'Cyd');
  } finally {
    Deno.removeSync(directory, { recursive: true });
  }
});

Deno.test('migrations: pre-version documents in typed and legacy layouts', async () => {
  const directory = Deno.makeTempDirSync({ prefix: 'atoms-migrations-' });

  try {
    const store = createFs(directory);
    await Deno.mkdir(`${directory}/profile`, { recursive: true });

    // "Old format" can mean typed path but no $version metadata.
    const typedId = 'old-typed-doc';
    await Deno.writeTextFile(
      `${directory}/profile/${typedId}.json`,
      JSON.stringify({
        identity: typedId,
        name: 'Dee',
        email: 'dee@example.com',
      }),
    );

    const typed = await store.restore(typedId, ProfileV4);
    assertEquals(typed.handle, 'Dee');
    assertEquals(typed.email, 'dee@example.com');

    // The original flat layout (root/<id>, no type directory, no $version).
    const legacyId = 'old-flat-doc';
    await Deno.writeTextFile(
      `${directory}/${legacyId}`,
      JSON.stringify({
        identity: legacyId,
        name: 'Eve',
        email: 'eve@example.com',
      }),
    );

    const legacy = await store.restore(legacyId, ProfileV4);
    assertEquals(legacy.handle, 'Eve');
    assertEquals(legacy.email, 'eve@example.com');
  } finally {
    Deno.removeSync(directory, { recursive: true });
  }
});
