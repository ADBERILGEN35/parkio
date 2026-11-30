import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  DEFAULT_PATHS,
  checkErrorCatalogue,
  collectServiceErrorCodes,
  compareErrorCatalogue,
  emittedLiteralCodes,
  enumConstants,
} from './error-catalogue.mjs';

async function withServices(files, run) {
  const servicesRoot = await mkdtemp(path.join(tmpdir(), 'parkio-error-catalogue-'));
  try {
    for (const [relativePath, source] of Object.entries(files)) {
      const file = path.join(servicesRoot, relativePath);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, source);
    }
    return await run(servicesRoot);
  } finally {
    await rm(servicesRoot, { recursive: true, force: true });
  }
}

const message = { tr: 'Mesaj.', en: 'Message.' };

test('the catalogue maps every code the services and the gateway emit, and no other code', async () => {
  const result = await checkErrorCatalogue(DEFAULT_PATHS);

  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.unused, []);
  assert.deepEqual(result.problems, []);
  // The scan reaches each kind of source: a service enum, a gateway writer, a handler literal, a
  // map-built body, a handler status arm, and exceptions that carry their code.
  for (const code of [
    'USER_NOT_ACTIVE',
    'ACCOUNT_NOT_ACTIVE',
    'VALIDATION_FAILED',
    'CSRF_TOKEN_REQUIRED',
    'GATEWAY_AUTH_REQUIRED',
    'REQUEST_REJECTED',
    'IDEMPOTENCY_KEY_REQUIRED',
    'WAITLIST_FULL_NAME_INVALID',
  ]) {
    assert.ok(result.emitted.has(code), `${code} should be found in services/`);
  }
});

test('fails when a service error enum gains a code that the catalogue does not map', async () => {
  const enumSource = `package com.parkio.demo.domain.exception;

public enum DemoErrorCode {
    SPOT_NOT_FOUND,
    DEMO_NEW_CODE
}
`;
  await withServices(
    { 'demo-service/src/main/java/com/parkio/demo/domain/exception/DemoErrorCode.java': enumSource },
    async (servicesRoot) => {
      const emitted = await collectServiceErrorCodes(servicesRoot);
      const result = compareErrorCatalogue(emitted, { SPOT_NOT_FOUND: message });

      assert.deepEqual(result.missing, [
        { code: 'DEMO_NEW_CODE', sources: ['demo-service:DemoErrorCode.java'] },
      ]);
      assert.deepEqual(result.unused, []);
    },
  );
});

test('fails when a handler starts to emit a literal code that the catalogue does not map', async () => {
  const handler = `class GlobalExceptionHandler {
    ResponseEntity<ApiError> handle() {
        return ResponseEntity.badRequest().body(ApiError.of(
                "DEMO_LITERAL_CODE", "Demo.", clock.instant()));
    }
}
`;
  await withServices(
    { 'demo-service/src/main/java/com/parkio/demo/presentation/GlobalExceptionHandler.java': handler },
    async (servicesRoot) => {
      const result = compareErrorCatalogue(await collectServiceErrorCodes(servicesRoot), {});

      assert.deepEqual(result.missing.map((entry) => entry.code), ['DEMO_LITERAL_CODE']);
    },
  );
});

test('reports an entry for a code that nothing emits, and malformed entries', () => {
  const emitted = new Map([['SPOT_NOT_FOUND', new Set(['parking-service:ParkingErrorCode.java'])]]);
  const result = compareErrorCatalogue(emitted, {
    SPOT_NOT_FOUND: { tr: 'Bulunamadı.', en: '' },
    EMAIL_NOT_VERIFIED: message,
    TOKEN_EXPIRED: { tr: 'Süresi doldu.' },
  });

  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.unused, ['EMAIL_NOT_VERIFIED', 'TOKEN_EXPIRED']);
  assert.deepEqual(result.problems, [
    'SPOT_NOT_FOUND: the "en" message is empty',
    'TOKEN_EXPIRED: an entry must have exactly a "tr" and an "en" message',
  ]);
});

test('reads enum constants with arguments, comments and without a trailing separator', () => {
  const source = `public enum DemoErrorCode {
    /** A comment with a comma, and a "quote". */
    FIRST("Message, with (parentheses)."),
    // SECOND_COMMENTED_OUT,
    SECOND(HttpStatus.CONFLICT, "http://example.test/docs"),
    THIRD;

    private final String message;
}
`;
  assert.deepEqual(enumConstants(source), ['FIRST', 'SECOND', 'THIRD']);
  assert.deepEqual(enumConstants('public enum Last {\n  ONE,\n  TWO\n}\n'), ['ONE', 'TWO']);
});

test('reads annotated enum constants', () => {
  const source = `public enum DemoErrorCode {
    @Deprecated OLD_CODE,
    @Deprecated(since = "2", forRemoval = true)
    OTHER_CODE("Message."),
    @com.example.Documented @JsonProperty("third") THIRD_CODE
}
`;
  assert.deepEqual(enumConstants(source), ['OLD_CODE', 'OTHER_CODE', 'THIRD_CODE']);
});

test('fails, naming the file, on an enum constant it cannot read', async () => {
  assert.throws(
    () => enumConstants('public enum DemoErrorCode {\n    GOOD_CODE,\n    lowerCaseCode\n}\n'),
    /cannot read the enum constant "lowerCaseCode"/,
  );
  await withServices(
    {
      'demo-service/src/main/java/com/parkio/demo/domain/exception/DemoErrorCode.java':
        'public enum DemoErrorCode {\n    GOOD_CODE,\n    Weird Code\n}\n',
    },
    async (servicesRoot) => {
      await assert.rejects(
        collectServiceErrorCodes(servicesRoot),
        /demo-service:DemoErrorCode\.java: cannot read the enum constant "Weird Code"/,
      );
    },
  );
});

test('reads the literal codes that the handlers, filters and writers put in error bodies', () => {
  const source = `
    errorWriter.write(exchange, HttpStatus.FORBIDDEN, "GATEWAY_CODE",
            "Message.");
    return Mono.just(error(exchange, "WAITLIST_DEMO", "Message."));
    throw new IdempotencyException(
            "IDEMPOTENCY_DEMO",
            "Message.");
    throw new WaitlistDemoException("WAITLIST_EXCEPTION_DEMO");
    body.put("code", csrf ? "CSRF_DEMO" : "FORBIDDEN_DEMO");
    body.put("code", "MAP_DEMO");
    new ApiError("RECORD_DEMO", message, traceId, now);
    String status = ready ? "READY_STATE" : "WAITING_STATE";
  `;

  assert.deepEqual(
    [...emittedLiteralCodes(source, 'SomeFilter.java')].sort(),
    [
      'CSRF_DEMO',
      'FORBIDDEN_DEMO',
      'GATEWAY_CODE',
      'IDEMPOTENCY_DEMO',
      'MAP_DEMO',
      'RECORD_DEMO',
      'WAITLIST_DEMO',
      'WAITLIST_EXCEPTION_DEMO',
    ],
  );
  // Status-to-code arms count only inside exception handlers.
  const handler = 'case 400 -> "BAD_REQUEST_DEMO";\n default -> clientError ? "REJECTED_DEMO" : "INTERNAL_DEMO";';
  assert.deepEqual([...emittedLiteralCodes(handler, 'Other.java')], []);
  assert.deepEqual(
    [...emittedLiteralCodes(handler, 'GlobalExceptionHandler.java')].sort(),
    ['BAD_REQUEST_DEMO', 'INTERNAL_DEMO', 'REJECTED_DEMO'],
  );
});
