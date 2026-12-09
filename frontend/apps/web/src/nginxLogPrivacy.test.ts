import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const nginx = readFileSync(resolve(__dirname, '../nginx.conf'), 'utf8').replace(/\r\n/g, '\n');

/**
 * Password reset, e-mail verification and invite links carry a one-time token in the query string,
 * and the pages they open send it again as the referrer of their asset requests. The container log
 * is collected and kept, so the access log may record neither.
 */
describe('nginx access log', () => {
  const accessLog = nginx.match(/^\s*access_log\s+(\S+)\s+(\w+)\s*;/m);
  const formatName = accessLog?.[2] ?? '';
  const format =
    nginx.match(new RegExp(`log_format\\s+${formatName}\\s+([^;]+);`))?.[1] ?? '';

  it('uses a named format declared in the template instead of the stock one', () => {
    expect(accessLog).not.toBeNull();
    expect(formatName).not.toBe('main');
    expect(format).not.toBe('');
  });

  it.each(['$request ', '$request"', '$request_uri', '$args', '$query_string', '$http_referer'])(
    'does not log %s',
    (variable) => {
      expect(format).not.toContain(variable);
    },
  );

  it('logs the path without the query through a map on the original request', () => {
    const map = nginx.match(/map\s+\$request_uri\s+\$(\w+)\s*\{([^}]*)\}/);
    expect(map).not.toBeNull();
    expect(map?.[2]).toContain('[^?]*');
    expect(format).toContain(`$${map?.[1]}`);
  });
});
