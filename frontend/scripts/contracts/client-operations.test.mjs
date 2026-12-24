import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  DEFAULT_REPO_ROOT,
  checkClientOperations,
  clientOperations,
  mappedOperations,
} from './client-operations.mjs';

const CLIENT_FILE = 'frontend/packages/api-client/src/spots.ts';
const CLIENT = `export function createSpotsApi(client: AxiosInstance) {
  return {
    mine: () => client.get<Spot[]>('/parking/my-spots'),
    claim: (id: string) => client.post<Spot>(\`/parking/spots/\${id}/claim\`),
  };
}
`;
const CONTROLLER = `package com.parkio.parking.presentation;

@RestController
@RequestMapping("/api/v1/parking")
public class SpotController {
    @GetMapping("/{spotId}")
    public Spot one(@PathVariable UUID spotId) { return null; }

    @GetMapping("/my-spots")
    public List<Spot> mine() { return List.of(); }

    @PostMapping("/spots/{spotId}/claim")
    public Spot claim(@PathVariable UUID spotId) { return null; }
}
`;

/** What the comparison says about this client and this controller. */
async function compare({ client = CLIENT, controller = CONTROLLER }) {
  const repoRoot = await mkdtemp(path.join(tmpdir(), 'parkio-client-operations-'));
  try {
    const files = {
      [CLIENT_FILE]: client,
      'services/parking-service/src/main/java/com/parkio/parking/presentation/SpotController.java': controller,
    };
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(repoRoot, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, content);
    }
    return await checkClientOperations({ repoRoot });
  } finally {
    await rm(repoRoot, { recursive: true, force: true });
  }
}

const calls = (source) => clientOperations(source).map(({ method, path: called }) => `${method} ${called}`);

test('a controller maps every operation of the shared client', async () => {
  const result = await checkClientOperations({ repoRoot: DEFAULT_REPO_ROOT });

  assert.deepEqual(result.problems, []);
  assert.ok(result.operationCount >= 100, `read only ${result.operationCount} operations`);
});

test('passes when both sides name the same operations', async () => {
  assert.deepEqual(await compare({}), { problems: [], operationCount: 2, mappingCount: 3 });
});

test('fails when a controller renames a path', async () => {
  const { problems } = await compare({ controller: CONTROLLER.replace('/claim"', '/take"') });

  assert.deepEqual(problems, [`${CLIENT_FILE}:4: no controller maps POST /parking/spots/{}/claim`]);
});

test('fails when a controller takes another method, and names it', async () => {
  const { problems } = await compare({ controller: CONTROLLER.replace('@PostMapping', '@PutMapping') });

  assert.deepEqual(problems, [`${CLIENT_FILE}:4: no controller maps POST /parking/spots/{}/claim, only PUT`]);
});

test('does not take a path variable for a fixed name', async () => {
  const { problems } = await compare({ controller: CONTROLLER.replace('"/my-spots"', '"/own-spots"') });

  assert.deepEqual(problems, [`${CLIENT_FILE}:3: no controller maps GET /parking/my-spots`]);
});

test('compares a path that stands outside a call as well', async () => {
  const { problems } = await compare({ client: `${CLIENT}const PUBLIC = ['/parking/my-spots', '/parking/old'];\n` });

  assert.deepEqual(problems, [`${CLIENT_FILE}:7: no controller maps the path /parking/old`]);
});

test('names the file and the line of what it cannot read', async () => {
  await assert.rejects(
    compare({ client: 'export const a = (client) =>\n  client.get(ADDRESS);\n' }),
    /frontend\/packages\/api-client\/src\/spots\.ts: line 2: cannot read the path of this call/,
  );
  await assert.rejects(
    compare({ controller: CONTROLLER.replace('"/my-spots"', 'Paths.MINE') }),
    /SpotController\.java: line 9: a path that is no plain string/,
  );
});

test('reads the calls of the client in every form it uses', () => {
  assert.deepEqual(
    calls(`
      client.get<Page<Row<string>>>('/rows');
      client
        .put<(a: string) => void>(
          "/rows/order", // '/not/a/path'
          body,
        );
      client.delete(\`/rows/\${encodeURIComponent(\`\${kind}-\${id}\`)}/cells/\${cell}\`, { data: { a: 1 } });
      client.get<Row[]>(\`/rows\${toQuery({ from: range.from, to: \`\${range.to}\` })}\`);
      client.patch('/rows?all=true');
      /* client.get('/comment') */
      const text = value.replace(/['"]\\/x/g, '');
      headers.delete('Content-Type');
    `),
    ['GET /rows', 'PUT /rows/order', 'DELETE /rows/{}/cells/{}', 'GET /rows', 'PATCH /rows'],
  );
});

test('reads the paths that go through a function of the same file', () => {
  assert.deepEqual(
    calls(`
      const daily =
        <T>(path: string): Reader<T> =>
        (range?: Range) =>
          client.get<T[]>(path, { params: range });
      async function postWithCookie<T>(path: string, body?: unknown): Promise<T> {
        const attempt = (token: string) => client.post<T>(path, body, { headers: { token } });
        return attempt(await token());
      }
      return { days: daily<Day>('/days'), out: () => postWithCookie<void>('/out') };
    `),
    ['GET /days', 'POST /out'],
  );
});

test('refuses a path it would only half read', () => {
  assert.throws(() => calls('client.get(`/rows/row-${id}`);'), /line 1: cannot read `\/rows\/row-\$\{id\}`/);
  assert.throws(() => calls("\nclient.get('/rows' + suffix);"), /line 2: cannot read a path that is put together/);
  assert.throws(() => calls("client.get(prefix + '/rows');"), /line 1: cannot read the path of this call/);
});

test('reads the mappings of a controller in every form they have', () => {
  assert.deepEqual(
    mappedOperations(`
/** Not a mapping: {@code @GetMapping("/comment")}. */
@Tag(name = "Rows", description = "the class of rows")
@RestController
@RequestMapping(path = "/api/v1/rows", produces = "application/json")
class RowController {
    @GetMapping
    List<Row> all() { return rows; }

    @GetMapping({"/newest", "/newest/"})
    Row newest() { return null; }

    @GetMapping(value = "/{id:[0-9a-f]{8}}/cells/{cell}", produces = {"text/csv", "text/plain"})
    String cell() { return "@PostMapping(\\"/text\\")"; }

    @PostMapping(consumes = MediaType.APPLICATION_JSON_VALUE, produces = MediaType.APPLICATION_JSON_VALUE)
    Row add() { return null; }

    @DeleteMapping("/{id}") void remove() {}
}
`),
    [
      'GET /api/v1/rows',
      'GET /api/v1/rows/newest',
      'GET /api/v1/rows/newest',
      'GET /api/v1/rows/{}/cells/{}',
      'POST /api/v1/rows',
      'DELETE /api/v1/rows/{}',
    ],
  );
  assert.throws(
    () => mappedOperations('class A {\n  @RequestMapping(value = "/a", method = GET) void a() {}\n}'),
    /line 2: a @RequestMapping on a method/,
  );
});
