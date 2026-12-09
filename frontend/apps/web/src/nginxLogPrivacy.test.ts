import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const nginx = readFileSync(resolve(__dirname, '../nginx.conf'), 'utf8').replace(/\r\n/g, '\n');

/** Directives only: comments in the template must not satisfy or fail a check. */
const directives = nginx
  .split('\n')
  .filter((line) => !line.trim().startsWith('#'))
  .join('\n');

/**
 * Password reset, e-mail verification and invite links carry a one-time token in the query string,
 * and the pages they open send it again as the referrer of their asset requests. The container log
 * is collected and kept, so it may record neither. The image smoke test (scripts/smoke-image.mjs)
 * proves the same on the running image with a canary.
 */
describe('nginx log privacy', () => {
  const accessLogs = [...directives.matchAll(/^\s*access_log\s+([^;]+);/gm)].map((match) =>
    match[1].trim().split(/\s+/),
  );
  const formats = new Map(
    [...directives.matchAll(/log_format\s+(\w+)\s+([^;]+);/g)].map((match) => [match[1], match[2]]),
  );

  it('writes every access log in a format declared in the template, never the stock one', () => {
    expect(accessLogs.length).toBeGreaterThan(0);
    for (const [, formatName] of accessLogs) {
      expect(formatName, 'access_log without a format uses the stock "combined" line').toBeDefined();
      expect(formats.has(formatName), `log_format ${formatName} is not declared here`).toBe(true);
    }
  });

  it('keeps the request line, the query string, the referrer and the body out of every format', () => {
    // $request_method and $request_time are fine: the word boundary keeps them out of the match.
    const forbidden =
      /\$\{?(?:request|request_uri|request_body\w*|args|is_args|query_string|http_referer|arg_\w+)\b/;
    expect(formats.size).toBeGreaterThan(0);
    for (const [name, format] of formats) {
      expect(forbidden.exec(format)?.[0], `log_format ${name}`).toBeUndefined();
    }
  });

  it('logs the requested path without the query through a map on the original request', () => {
    const map = /map\s+\$request_uri\s+\$(\w+)\s*\{([^}]*)\}/.exec(directives);
    expect(map).not.toBeNull();
    expect(map?.[2]).toContain('[^?]*');
    for (const [, formatName] of accessLogs) {
      expect(formats.get(formatName)).toContain(`$${map?.[1]}`);
    }
  });

  it('does not report a missing file in the error log, which prints the request line and referrer', () => {
    expect(directives).toMatch(/^\s*log_not_found\s+off;/m);
  });

  it('never resolves a route to a directory, which would end in a 403 and an error log line', () => {
    const fallback = /location\s+\/\s*\{([^}]*)\}/.exec(directives)?.[1] ?? '';
    expect(fallback).toContain('try_files $uri /index.html;');
    // nginx tests for a directory only when a try_files argument before the last one ends in "/".
    const directoryTests = [...directives.matchAll(/try_files\s+([^;]+);/g)].flatMap((match) =>
      match[1]
        .trim()
        .split(/\s+/)
        .slice(0, -1)
        .filter((argument) => argument.endsWith('/')),
    );
    expect(directoryTests).toEqual([]);
  });
});
